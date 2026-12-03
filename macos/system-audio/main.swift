// Explicitly launched system-only capture helper. It never requests access,
// changes devices, captures the microphone, or plays audio. stdout is framed
// 16 kHz mono s16le: OSA1 + host-time ns (u64le) + samples (u32le) + PCM.
import Foundation
import ScreenCaptureKit
import AVFoundation
import CoreMedia
import CoreGraphics
import Darwin

private func fail(_ reason: String, _ code: Int32 = 2) -> Never {
    FileHandle.standardError.write(Data(("system-audio: " + reason + "\n").utf8))
    exit(code)
}

@available(macOS 13.0, *)
final class SystemAudio: NSObject, SCStreamOutput, SCStreamDelegate {
    private var stream: SCStream?
    private var publishedReady = false
    private var converter: AVAudioConverter?
    private var inputFormat: AVAudioFormat?
    private let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    private let queue = DispatchQueue(label: "otoji.system-audio")

    func start() async throws {
        guard CGPreflightScreenCaptureAccess() else { fail("OS capture access is not already granted; no request was made", 4) }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let display = content.displays.first else { fail("no capture display is available", 4) }
        let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
        let config = SCStreamConfiguration()
        config.width = 16; config.height = 16
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        // Use the framework's native default rate; convert each audio buffer
        // explicitly to the ASR transport's 16 kHz mono format below.
        config.capturesAudio = true; config.sampleRate = 48_000; config.channelCount = 2
        config.excludesCurrentProcessAudio = true
        if #available(macOS 15.0, *) { config.captureMicrophone = false }
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
        self.stream = stream
        try await stream.startCapture()
        queue.sync {
            emit(Data("OSAR".utf8))
            publishedReady = true
        }
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) { fail("capture stopped", 3) }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of outputType: SCStreamOutputType) {
        guard publishedReady, outputType == .audio, CMSampleBufferDataIsReady(sample), let desc = CMSampleBufferGetFormatDescription(sample) else { return }
        let format = AVAudioFormat(cmAudioFormatDescription: desc)
        let frames = CMSampleBufferGetNumSamples(sample)
        guard frames > 0, frames <= 192_000, let input = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else { fail("invalid audio frame", 3) }
        input.frameLength = AVAudioFrameCount(frames)
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(frames), into: input.mutableAudioBufferList) == noErr else { fail("audio buffer conversion failed", 3) }
        if inputFormat != format {
            converter = AVAudioConverter(from: format, to: target); inputFormat = format
        }
        guard let converter = converter,
              let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(ceil(Double(frames) * 16_000 / format.sampleRate)) + 64) else { fail("audio converter unavailable", 3) }
        var offered = false; var error: NSError?
        let result = converter.convert(to: output, error: &error) { _, status in
            if offered { status.pointee = .noDataNow; return nil }
            offered = true; status.pointee = .haveData; return input
        }
        guard result != .error, error == nil else { fail("audio resampling failed", 3) }
        let count = Int(output.frameLength)
        guard count <= 16_000 else { fail("unbounded output frame", 3) }
        if count == 0 { return }
        let seconds = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample))
        guard seconds.isFinite, seconds >= 0, seconds < Double(UInt64.max) / 1_000_000_000,
              let pcm = output.int16ChannelData?[0] else { fail("invalid audio timestamp/data", 3) }
        var timestamp = UInt64(seconds * 1_000_000_000).littleEndian
        var samples = UInt32(count).littleEndian
        var packet = Data("OSA1".utf8)
        withUnsafeBytes(of: &timestamp) { packet.append(contentsOf: $0) }
        withUnsafeBytes(of: &samples) { packet.append(contentsOf: $0) }
        packet.append(UnsafeBufferPointer(start: UnsafeRawPointer(pcm).assumingMemoryBound(to: UInt8.self), count: count * 2))
        emit(packet)
    }
    private func emit(_ packet: Data) {
        packet.withUnsafeBytes { raw in
            var offset = 0
            while offset < raw.count {
                let written = Darwin.write(STDOUT_FILENO, raw.baseAddress!.advanced(by: offset), raw.count - offset)
                if written < 0 && errno == EINTR { continue }
                guard written > 0 else { fail("output backpressure or closed reader", 3) }
                offset += written
            }
        }
    }
}

@main
struct Main {
    static func main() async {
        let args = CommandLine.arguments
        guard args.count == 3, args[1] == "--parent-pid", let parent = Int32(args[2]), parent > 1, getppid() == parent else { fail("an explicit owning parent is required", 4) }
        // This checks our own parent relationship only. A dead parent never
        // leaves a silent/no-frame helper capturing indefinitely.
        let watchdog = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "otoji.parent-watch"))
        watchdog.schedule(deadline: .now(), repeating: .milliseconds(250))
        watchdog.setEventHandler { if getppid() != parent { exit(0) } }
        watchdog.resume()
        guard #available(macOS 13.0, *) else { fail("macOS 13 or newer is required", 4) }
        let flags = fcntl(STDOUT_FILENO, F_GETFL)
        guard flags >= 0, fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK) == 0 else { fail("cannot configure bounded output", 3) }
        let capture = SystemAudio()
        do { try await capture.start() }
        catch { fail("capture could not start", 4) }
        // Keep the explicitly started stream alive; EOF/termination is owned by
        // its parent. No signal is ever sent to any other process.
        withExtendedLifetime((capture, watchdog)) { dispatchMain() }
    }
}
