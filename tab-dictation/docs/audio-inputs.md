# Audio sources

In the mic dashboard, select **1a 麦克风** to use one or more input devices. The default device is exclusive. Click **允许并列出设备** if the browser has hidden device names. This opens a short permission request, immediately stops the track and lists available inputs. Device choices are saved in the current browser. A missing device causes an error instead of recording a different input.

Turn on **1b 共享音频** and click **开始共享**. Select a tab or other supported surface with audio sharing enabled in the browser picker. Turn off **1a** first for computer sound only. Multiple sources are mixed into one mono recording for ASR. Each source gets equal gain. Use headphones to avoid recording the same sound twice. Change source selection between sessions.

Shared audio requires an explicit user gesture each time. The [Display Capture API](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia) requires a video track. Otoji disables the track and never reads or stores video. The selected browser and OS determine whether tab, window or system audio is available. If no audio track is returned the dashboard closes the capture and asks you to choose another source. Ending the share or disconnecting a source stops the group.

Shared sessions use browser or local app ASR, or local recording alone. They never attach the input relay or run voice commands. Notes and enabled local recording still apply. Only share content you have permission to record.

## Capture API

The dashboard bundle exposes `window.OtojiAudioInputs.open`. The same function is exported as `openAudioInputs` from `public/audio-inputs.js` for source builds. Call from a click handler in a secure context.

```js
const context = new AudioContext()
const session = await window.OtojiAudioInputs.open({
  context,
  deviceIds: [], // display only, or pass concrete audioinput device IDs
  display: true,
  onEnd: () => context.close()
})
// Pass session.stream to an audio consumer. It contains audio only.
// Later, when stopped by the application:
session.close()
await context.close()
```

The default is `deviceIds: ['default']` and `display: false`. A caller can also pass an AbortSignal as `signal`. The caller owns the AudioContext. The returned lease owns all input tracks and internal mixing nodes. Close it to release them, even when a single output track is exposed.
