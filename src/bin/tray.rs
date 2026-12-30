//! `otoji-tray` — standalone macOS menu bar process.
//!
//! Owns the tray icon and (eventually) auto-spawns `otoji listen` as a
//! child for actual STT, reads `notes.jsonl` for the recent-notes menu.
//! Kept in its own binary so a sensevoice panic in the listen child can't
//! take down the tray, and so the existing `#[tokio::main]` on the main
//! `otoji` binary is left untouched.
//!
//! Milestone 2: menu shows recent notes (display-only) refreshed via a
//! CFRunLoopTimer every few seconds. Click handlers for individual notes
//! and child-process spawning come next.

#[cfg(target_os = "macos")]
static OPTIONS: std::sync::OnceLock<otoji::tray_instance::LaunchOptions> =
    std::sync::OnceLock::new();
#[cfg(target_os = "macos")]
fn options() -> &'static otoji::tray_instance::LaunchOptions {
    OPTIONS.get_or_init(Default::default)
}
#[cfg(target_os = "macos")]
fn test_mode() -> bool {
    options().test_mode
}
#[cfg(target_os = "macos")]
fn capture_guard() -> &'static otoji::tray_instance::CaptureGuard {
    static GUARD: std::sync::OnceLock<otoji::tray_instance::CaptureGuard> =
        std::sync::OnceLock::new();
    GUARD.get_or_init(|| otoji::tray_instance::CaptureGuard::new(test_mode()))
}
#[cfg(target_os = "macos")]
fn tray_socket_path() -> std::path::PathBuf {
    options()
        .socket
        .clone()
        .unwrap_or_else(otoji::tray_ctl::socket_path)
}

#[cfg(target_os = "macos")]
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let opts = match otoji::tray_instance::LaunchOptions::parse(
        &args[1..],
        &otoji::notes::default_data_dir(),
    ) {
        Ok(opts) => opts,
        Err(e) => {
            eprintln!("otoji-tray: {e}");
            std::process::exit(2);
        }
    };
    let sending = args.iter().any(|a| a == "--send");
    if opts.test_mode && !sending {
        let exe = std::env::current_exe().expect("current executable");
        if let Err(e) = opts.validate_executable(&exe) {
            eprintln!("otoji-tray: {e}");
            std::process::exit(2);
        }
    }
    if opts.test_mode {
        let dir = opts.data_dir.as_ref().unwrap();
        if (!sending && std::fs::create_dir_all(dir).is_err())
            || std::fs::canonicalize(dir).ok().as_ref() != Some(dir)
        {
            eprintln!("otoji-tray: test data directory must be canonical, writable and free of symlink aliases");
            std::process::exit(2);
        }
        for production in [otoji::notes::default_data_dir(), otoji::notes::data_dir()] {
            let resolved = std::fs::canonicalize(&production).unwrap_or(production);
            if dir.starts_with(&resolved) || resolved.starts_with(dir) {
                eprintln!("otoji-tray: test data must not alias production data");
                std::process::exit(2);
            }
        }
        if opts
            .socket
            .as_ref()
            .and_then(|p| std::fs::symlink_metadata(p).ok())
            .is_some_and(|m| m.file_type().is_symlink())
        {
            eprintln!("otoji-tray: test endpoint must not be a symlink");
            std::process::exit(2);
        }
    }
    if let Some(dir) = &opts.data_dir {
        std::env::set_var("OTOJI_DATA_DIR", dir);
    }
    OPTIONS.set(opts).expect("launch options set once");
    if args.iter().any(|a| a == "--dump-menu") {
        // Diagnostic: print what the menu *would* contain without
        // touching AppKit. Lets us verify the recent-notes path from
        // CI / the terminal where AX isn't available.
        for (i, n) in otoji::notes::recent(10).iter().enumerate() {
            println!("[{i}] {} | {} | {}", n.kind, n.stem, n.text);
        }
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--send") {
        // Client mode: send one control command to the running tray and exit.
        std::process::exit(send_command(args.get(i + 1).map(String::as_str)));
    }
    // "Quit otoji" means quit until the user opens otoji again: launchd may start
    // the tray at login (or, with an older KeepAlive agent, after any exit), and
    // that start finds the marker and exits cleanly. Opening the app by hand
    // clears it.
    let marker = quit_marker();
    let by_launchd = std::env::var("XPC_SERVICE_NAME").as_deref() == Ok("com.snomiao.otoji");
    if by_launchd && marker.exists() {
        eprintln!(
            "otoji-tray: quit by the user earlier; not starting (open otoji.app to start it again)"
        );
        return;
    }
    if !by_launchd {
        let _ = std::fs::remove_file(&marker);
    }
    tray_macos::run();
}

/// `otoji-tray --send <cmd>`: 0 = delivered, 1 = tray not running, 2 = bad command.
#[cfg(target_os = "macos")]
fn send_command(arg: Option<&str>) -> i32 {
    use otoji::tray_ctl::TrayCmd;
    let names: Vec<&str> = TrayCmd::ALL.iter().map(|c| c.as_str()).collect();
    let Some(cmd) = arg.and_then(TrayCmd::parse) else {
        eprintln!("usage: otoji-tray --send <{}>", names.join("|"));
        return 2;
    };
    match otoji::tray_ctl::send_to(cmd, &tray_socket_path()) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!(
                "otoji-tray: tray not reachable at {} ({e}) — is otoji running?",
                tray_socket_path().display()
            );
            1
        }
    }
}

/// Present while the user has quit the tray (see main).
#[cfg(target_os = "macos")]
fn quit_marker() -> std::path::PathBuf {
    otoji::notes::data_dir().join("tray-quit")
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("otoji-tray currently supports macOS only");
    std::process::exit(1);
}

#[cfg(target_os = "macos")]
#[link(name = "AppKit", kind = "framework")]
#[link(name = "Foundation", kind = "framework")]
#[link(name = "CoreFoundation", kind = "framework")]
#[link(name = "WebKit", kind = "framework")]
#[link(name = "ApplicationServices", kind = "framework")]
#[link(name = "objc")]
extern "C" {}

#[cfg(target_os = "macos")]
mod tray_macos {
    mod streams {
        include!("tray/streams.rs");
    }
    mod cursor {
        include!("tray/cursor.rs");
    }
    mod overlay {
        include!("tray/overlay.rs");
    }
    mod permissions {
        include!("tray/permissions.rs");
    }
    mod graph {
        include!("tray/graph.rs");
    }
    mod wake {
        include!("tray/wake.rs");
    }

    /// Auto-start listening as soon as the microphone is allowed.
    static AUTO_LISTEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static HOTKEY_INSTALLED: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    /// (mic authorized, accessibility granted) at the last menu build.
    static PERM_STATE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(u8::MAX);
    static PERM_POLL: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

    fn perm_state() -> u8 {
        (permissions::mic_status() == permissions::Mic::Authorized) as u8
            | ((permissions::accessibility_granted() as u8) << 1)
    }

    /// Once per second: start listening / install the hotkey the moment the
    /// user grants access, and refresh the menu's permission rows.
    fn poll_permissions() {
        let answered = permissions::mic_answer_pending();
        if !answered && PERM_POLL.fetch_add(1, Ordering::Relaxed) % 10 != 0 {
            return;
        }
        let state = perm_state();
        if PERM_STATE.load(Ordering::Acquire) != state {
            eprintln!(
                "otoji-tray: permissions mic={:?} accessibility={}",
                permissions::mic_status(),
                state & 2 != 0
            );
        }
        let mic_ok = state & 1 != 0;
        if mic_ok
            && AUTO_LISTEN.load(Ordering::Acquire)
            && graph::wants_listen()
            && !listen_is_running()
        {
            AUTO_LISTEN.store(false, Ordering::Release);
            overlay::start_listen();
        }
        if !super::test_mode() && state & 2 != 0 && !HOTKEY_INSTALLED.load(Ordering::Acquire) {
            unsafe { install_hotkeys() };
        }
        let prev = PERM_STATE.swap(state, Ordering::AcqRel);
        if prev != u8::MAX && prev & 2 == 0 && state & 2 != 0 {
            permissions::close_guide();
        }
        if prev != state {
            unsafe { rebuild_menu() };
        }
    }

    unsafe extern "C" fn action_grant_mic(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        AUTO_LISTEN.store(true, Ordering::Release);
        permissions::ensure_mic_interactive();
    }

    unsafe extern "C" fn action_grant_ax(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        // Bundled PermissionFlow helper: opens the pane and floats a "drag
        // otoji here" card beside System Settings. Falls back to the system
        // prompt + plain deeplink when running outside the .app.
        if permissions::launch_guide("accessibility") {
            return;
        }
        permissions::prompt_accessibility();
        let nsurl = msg1_ptr(
            cls(b"NSURL\0"),
            sel(b"URLWithString:\0"),
            nsstring(
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
            ),
        );
        msg1_ptr(
            msg0(cls(b"NSWorkspace\0"), sel(b"sharedWorkspace\0")),
            sel(b"openURL:\0"),
            nsurl,
        );
    }
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicPtr, Ordering};

    extern "C" {
        fn objc_getClass(name: *const std::ffi::c_char) -> *mut c_void;
        fn objc_getProtocol(name: *const std::ffi::c_char) -> *mut c_void;
        fn sel_registerName(name: *const std::ffi::c_char) -> *mut c_void;
        fn objc_msgSend(receiver: *mut c_void, sel: *mut c_void, ...) -> *mut c_void;
        fn objc_allocateClassPair(
            superclass: *mut c_void,
            name: *const std::ffi::c_char,
            extra_bytes: usize,
        ) -> *mut c_void;
        fn objc_registerClassPair(class: *mut c_void);
        fn class_addMethod(
            class: *mut c_void,
            sel: *mut c_void,
            imp: *const c_void,
            types: *const std::ffi::c_char,
        ) -> bool;
        fn class_addProtocol(class: *mut c_void, protocol: *mut c_void) -> bool;
        fn CFRunLoopRun();
        fn CFRunLoopGetMain() -> *mut c_void;
        fn CFRunLoopAddTimer(rl: *mut c_void, timer: *mut c_void, mode: *mut c_void);
        fn CFRunLoopTimerCreate(
            allocator: *mut c_void,
            fire_date: f64,
            interval: f64,
            flags: u32,
            order: i64,
            callout: extern "C" fn(*mut c_void, *mut c_void),
            context: *mut c_void,
        ) -> *mut c_void;
        fn CFAbsoluteTimeGetCurrent() -> f64;
        static kCFRunLoopCommonModes: *mut c_void;

        // CoreGraphics event tap (global PTT hotkey).
        fn CGEventTapCreate(
            tap: u32,
            place: u32,
            options: u32,
            events_of_interest: u64,
            callback: extern "C" fn(*mut c_void, u32, *mut c_void, *mut c_void) -> *mut c_void,
            user_info: *mut c_void,
        ) -> *mut c_void;
        fn CGEventTapEnable(tap: *mut c_void, enable: bool);
        fn CGEventGetFlags(event: *mut c_void) -> u64;
        fn CGEventGetIntegerValueField(event: *mut c_void, field: u32) -> i64;
        fn CFMachPortCreateRunLoopSource(
            allocator: *mut c_void,
            port: *mut c_void,
            order: i64,
        ) -> *mut c_void;
        fn CFRunLoopAddSource(rl: *mut c_void, source: *mut c_void, mode: *mut c_void);
        fn AXIsProcessTrusted() -> bool;
    }

    // ── NSRect ───────────────────────────────────────────────────────────────
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct NSRect {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
    }

    // ── Settings window globals ──────────────────────────────────────────────
    static SETTINGS_WINDOW: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static SETTINGS_WEBVIEW: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static SETTINGS_CLASS_ONCE: std::sync::Once = std::sync::Once::new();

    // Signal flag set by SIGUSR1 — checked in the timer tick.
    static OPEN_SETTINGS_FLAG: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);

    static SETTINGS_HTML: &str = include_str!("otoji_settings.html");

    // ── Model download state ─────────────────────────────────────────────────
    /// One progress / completion event from a model download worker thread.
    /// Dispatched to the WebView on the main thread by `refresh_tick`.
    #[derive(Debug, Clone)]
    struct DownloadEvt {
        kind: String, // "stt" | "tts"
        variant: String,
        stage: &'static str, // "connecting" | "downloading" | "extracting" | "done" | "error" | "cancelled"
        downloaded: u64,
        total: u64,
        bytes_per_sec: u64,
        error: String,
    }

    fn parse_asset_kind(s: &str) -> otoji::asr::sensevoice_download::AssetKind {
        use otoji::asr::sensevoice_download::AssetKind;
        match s {
            "tts" => AssetKind::TtsKokoro,
            _ => AssetKind::SttSenseVoice,
        }
    }
    fn default_variant_for(kind: otoji::asr::sensevoice_download::AssetKind) -> &'static str {
        use otoji::asr::sensevoice_download::AssetKind;
        match kind {
            AssetKind::SttSenseVoice => otoji::config::DEFAULT_SHERPA_VARIANT,
            AssetKind::TtsKokoro => otoji::config::DEFAULT_KOKORO_VARIANT,
        }
    }
    /// Drained on the main thread by the refresh timer.
    static DOWNLOAD_RX: std::sync::Mutex<Option<std::sync::mpsc::Receiver<DownloadEvt>>> =
        std::sync::Mutex::new(None);
    /// `true` while a download is in flight — prevents concurrent starts.
    static DOWNLOAD_ACTIVE: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    /// Set by `cancel_download` IPC; the worker checks this between chunks.
    static DOWNLOAD_CANCEL: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);

    // ── Settings message handler ─────────────────────────────────────────────

    unsafe fn nsstring_to_string(ns: *mut c_void) -> Option<String> {
        if ns.is_null() {
            return None;
        }
        let f: extern "C" fn(*mut c_void, *mut c_void) -> *const std::ffi::c_char =
            std::mem::transmute(objc_msgSend as *const ());
        let cstr = f(ns, sel(b"UTF8String\0"));
        if cstr.is_null() {
            return None;
        }
        Some(
            std::ffi::CStr::from_ptr(cstr)
                .to_string_lossy()
                .into_owned(),
        )
    }

    unsafe fn eval_settings_js(js: &str) {
        let wv = SETTINGS_WEBVIEW.load(Ordering::Acquire);
        if wv.is_null() {
            return;
        }
        let js_ns = nsstring(js);
        let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(
            wv,
            sel(b"evaluateJavaScript:completionHandler:\0"),
            js_ns,
            std::ptr::null_mut(),
        );
    }

    /// IMP for `userContentController:didReceiveScriptMessage:`.
    unsafe extern "C" fn handle_settings_message(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _controller: *mut c_void,
        message: *mut c_void,
    ) {
        let body = msg0(message, sel(b"body\0"));
        let Some(body_str) = nsstring_to_string(body) else {
            return;
        };
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&body_str) else {
            return;
        };
        let cmd = parsed.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
        match cmd {
            "get_config" => {
                let cfg = otoji::config::load();
                let json = serde_json::to_string(&cfg).unwrap_or_default();
                let escaped = json.replace('\\', "\\\\").replace('\'', "\\'");
                eval_settings_js(&format!("window.handleGetConfig('{}')", escaped));
            }
            "set_config" => {
                if let Some(cfg_val) = parsed.get("cfg") {
                    if let Ok(mut cfg) =
                        serde_json::from_value::<otoji::config::OtojiConfig>(cfg_val.clone())
                    {
                        // Saving the form must preserve the file-only trigger settings.
                        let current = otoji::config::load();
                        cfg.ptt_hotkey = current.ptt_hotkey;
                        cfg.wake_word = current.wake_word;
                        cfg.wake_keyword = current.wake_keyword;
                        cfg.wake_threshold = current.wake_threshold;
                        let old_variant = active_stt_variant();
                        otoji::config::save(&cfg);
                        eval_settings_js("window.handleSetConfig()");
                        // A new STT model only takes effect in a fresh listen.
                        if active_stt_variant() != old_variant {
                            eprintln!("otoji-tray: STT model → {}", active_stt_variant());
                            if overlay::stop_listen() {
                                overlay::start_listen();
                            }
                            rebuild_menu();
                        }
                    }
                }
            }
            "close" => {
                let win = SETTINGS_WINDOW.load(Ordering::Acquire);
                if !win.is_null() {
                    msg1_ptr(win, sel(b"orderOut:\0"), std::ptr::null_mut());
                }
            }
            "check_model_status" => {
                let kind_str = parsed.get("kind").and_then(|v| v.as_str()).unwrap_or("stt");
                let variant = parsed
                    .get("variant")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let kind = parse_asset_kind(kind_str);
                let v_for_cb = if variant.is_empty() {
                    default_variant_for(kind).to_string()
                } else {
                    variant
                };
                let dir = otoji::asr::sensevoice::model_dir_for_variant(&v_for_cb);
                let present = kind.is_present(&dir);
                let size_bytes = if present {
                    otoji::asr::sensevoice_download::variant_disk_size(&v_for_cb)
                } else {
                    0
                };
                let active = DOWNLOAD_ACTIVE.load(std::sync::atomic::Ordering::Acquire);
                let payload = serde_json::json!({
                    "kind": kind_str,
                    "variant": v_for_cb,
                    "present": present,
                    "size_bytes": size_bytes,
                    "downloading": active,
                });
                let json = serde_json::to_string(&payload).unwrap_or_default();
                let escaped = json.replace('\\', "\\\\").replace('\'', "\\'");
                eval_settings_js(&format!("window.handleModelStatus('{}')", escaped));
            }
            "download_model" => {
                let kind_str = parsed
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .unwrap_or("stt")
                    .to_string();
                let kind = parse_asset_kind(&kind_str);
                let variant = parsed
                    .get("variant")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(default_variant_for(kind))
                    .to_string();
                start_model_download(kind, kind_str, variant);
            }
            "cancel_download" => {
                DOWNLOAD_CANCEL.store(true, std::sync::atomic::Ordering::Release);
            }
            _ => {}
        }
    }

    unsafe fn ensure_settings_handler_class() {
        SETTINGS_CLASS_ONCE.call_once(|| {
            let superclass = cls(b"NSObject\0");
            let new_cls = objc_allocateClassPair(
                superclass,
                b"OtojiSettingsHandler\0".as_ptr() as *const _,
                0,
            );
            if new_cls.is_null() {
                return;
            }
            let proto = objc_getProtocol(b"WKScriptMessageHandler\0".as_ptr() as *const _);
            if !proto.is_null() {
                class_addProtocol(new_cls, proto);
            }
            class_addMethod(
                new_cls,
                sel(b"userContentController:didReceiveScriptMessage:\0"),
                handle_settings_message as *const c_void,
                b"v@:@@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"grantMic:\0"),
                action_grant_mic as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"grantAx:\0"),
                action_grant_ax as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"toggleSystem:\0"),
                action_system as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            objc_registerClassPair(new_cls);
        });
    }

    pub(super) unsafe fn open_settings_window() {
        // Reuse existing window if already built.
        let existing = SETTINGS_WINDOW.load(Ordering::Acquire);
        if !existing.is_null() {
            let is_vis: extern "C" fn(*mut c_void, *mut c_void) -> bool =
                std::mem::transmute(objc_msgSend as *const ());
            if is_vis(existing, sel(b"isVisible\0")) {
                // Toggle: close if already visible
                msg1_ptr(existing, sel(b"orderOut:\0"), std::ptr::null_mut());
                return;
            }
            // Bring back and reload config
            msg1_ptr(
                existing,
                sel(b"makeKeyAndOrderFront:\0"),
                std::ptr::null_mut(),
            );
            let nsapp = msg0(cls(b"NSApplication\0"), sel(b"sharedApplication\0"));
            let f: extern "C" fn(*mut c_void, *mut c_void, i64) -> bool =
                std::mem::transmute(objc_msgSend as *const ());
            f(nsapp, sel(b"activateIgnoringOtherApps:\0"), 1);
            let cfg = otoji::config::load();
            let json = serde_json::to_string(&cfg).unwrap_or_default();
            let escaped = json.replace('\\', "\\\\").replace('\'', "\\'");
            eval_settings_js(&format!("window.handleGetConfig('{}')", escaped));
            return;
        }

        // First open: build the window.
        ensure_settings_handler_class();

        // WKWebViewConfiguration
        let wk_cfg_cls = cls(b"WKWebViewConfiguration\0");
        if wk_cfg_cls.is_null() {
            eprintln!("otoji-tray: WKWebViewConfiguration not found");
            return;
        }
        let wk_cfg = msg0(msg0(wk_cfg_cls, sel(b"alloc\0")), sel(b"init\0"));

        // userContentController
        let ucc = msg0(wk_cfg, sel(b"userContentController\0"));

        // handler instance
        let handler_cls = cls(b"OtojiSettingsHandler\0");
        if handler_cls.is_null() {
            return;
        }
        let handler = msg0(msg0(handler_cls, sel(b"alloc\0")), sel(b"init\0"));

        // [ucc addScriptMessageHandler:handler name:@"otoji"]
        let f4: extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f4(
            ucc,
            sel(b"addScriptMessageHandler:name:\0"),
            handler,
            nsstring("otoji"),
        );

        // WKWebView
        let rect = NSRect {
            x: 0.0,
            y: 0.0,
            w: 560.0,
            h: 640.0,
        };
        let wk_view_cls = cls(b"WKWebView\0");
        if wk_view_cls.is_null() {
            eprintln!("otoji-tray: WKWebView not found");
            return;
        }
        let wk_alloc = msg0(wk_view_cls, sel(b"alloc\0"));
        let webview: *mut c_void = {
            let f: extern "C" fn(*mut c_void, *mut c_void, NSRect, *mut c_void) -> *mut c_void =
                std::mem::transmute(objc_msgSend as *const ());
            f(
                wk_alloc,
                sel(b"initWithFrame:configuration:\0"),
                rect,
                wk_cfg,
            )
        };
        if webview.is_null() {
            eprintln!("otoji-tray: WKWebView init failed");
            return;
        }
        SETTINGS_WEBVIEW.store(webview, Ordering::Release);

        // Load HTML
        let f4l: extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f4l(
            webview,
            sel(b"loadHTMLString:baseURL:\0"),
            nsstring(SETTINGS_HTML),
            std::ptr::null_mut(),
        );

        // NSWindow
        let style_mask: u64 = 1 | 2 | 4 | 8; // titled | closable | miniaturizable | resizable
        let backing: u64 = 2; // NSBackingStoreBuffered
        let win_alloc = msg0(cls(b"NSWindow\0"), sel(b"alloc\0"));
        let window: *mut c_void = {
            let f: extern "C" fn(*mut c_void, *mut c_void, NSRect, u64, u64, bool) -> *mut c_void =
                std::mem::transmute(objc_msgSend as *const ());
            f(
                win_alloc,
                sel(b"initWithContentRect:styleMask:backing:defer:\0"),
                rect,
                style_mask,
                backing,
                false,
            )
        };
        if window.is_null() {
            eprintln!("otoji-tray: NSWindow init failed");
            return;
        }

        msg1_ptr(window, sel(b"setTitle:\0"), nsstring("otoji 設定"));
        msg1_ptr(window, sel(b"setContentView:\0"), webview);
        msg0(window, sel(b"center\0"));
        let f_bool: extern "C" fn(*mut c_void, *mut c_void, bool) =
            std::mem::transmute(objc_msgSend as *const ());
        f_bool(window, sel(b"setReleasedWhenClosed:\0"), false);
        msg0(window, sel(b"retain\0"));
        SETTINGS_WINDOW.store(window, Ordering::Release);

        msg1_ptr(
            window,
            sel(b"makeKeyAndOrderFront:\0"),
            std::ptr::null_mut(),
        );
        let nsapp = msg0(cls(b"NSApplication\0"), sel(b"sharedApplication\0"));
        let f_act: extern "C" fn(*mut c_void, *mut c_void, i64) -> bool =
            std::mem::transmute(objc_msgSend as *const ());
        f_act(nsapp, sel(b"activateIgnoringOtherApps:\0"), 1);
    }

    // NSMenu we rebuild on every refresh tick. Stored so the timer can
    // reach it without needing a custom NSObject delegate.
    static STATUS_ITEM: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

    unsafe fn sel(name: &[u8]) -> *mut c_void {
        sel_registerName(name.as_ptr() as *const _)
    }
    unsafe fn cls(name: &[u8]) -> *mut c_void {
        objc_getClass(name.as_ptr() as *const _)
    }
    unsafe fn msg0(obj: *mut c_void, s: *mut c_void) -> *mut c_void {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, s)
    }
    unsafe fn msg1_ptr(obj: *mut c_void, s: *mut c_void, a: *mut c_void) -> *mut c_void {
        let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, s, a)
    }
    unsafe fn nsstring(s: &str) -> *mut c_void {
        let cls_str = cls(b"NSString\0");
        let sel_utf8 = sel(b"stringWithUTF8String:\0");
        let cstr = std::ffi::CString::new(s)
            .unwrap_or_else(|_| std::ffi::CString::new(s.replace('\0', "")).unwrap());
        let f: extern "C" fn(*mut c_void, *mut c_void, *const std::ffi::c_char) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(cls_str, sel_utf8, cstr.as_ptr())
    }

    /// Set the status-bar button image to SF Symbol "mic.fill" as a template
    /// image (system tints it for dark/light mode automatically). Returns
    /// `false` if the symbol can't be loaded — caller should fall back to
    /// a text title.
    unsafe fn set_button_mic_image(button: *mut c_void, active: bool) -> bool {
        let nsimage = cls(b"NSImage\0");
        if nsimage.is_null() {
            return false;
        }
        // mic.fill when listen is running (the system shows the orange dot
        // anyway), mic.slash when stopped — so users can tell at a glance
        // that otoji is *not* recording, distinguishing the tray icon from
        // macOS's privacy indicator.
        let symbol = if active { "mic.fill" } else { "mic.slash" };
        let sel_sym = sel(b"imageWithSystemSymbolName:accessibilityDescription:\0");
        let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        let img = f(nsimage, sel_sym, nsstring(symbol), nsstring("otoji"));
        if img.is_null() {
            return false;
        }
        let sel_tmpl = sel(b"setTemplate:\0");
        let f_set: extern "C" fn(*mut c_void, *mut c_void, bool) =
            std::mem::transmute(objc_msgSend as *const ());
        f_set(img, sel_tmpl, true);
        msg1_ptr(button, sel(b"setImage:\0"), img);
        true
    }

    static ACTION_TARGET: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static ACTION_CLASS_ONCE: std::sync::Once = std::sync::Once::new();

    // Cached mtime (seconds since epoch) of notes.jsonl from the last
    // successful menu rebuild. Used to skip rebuilds when nothing has
    // changed — avoids reshuffling the menu under the user's cursor at
    // every tick boundary.
    static LAST_MTIME: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    fn notes_mtime_secs() -> u64 {
        let path = otoji::notes::notes_path();
        std::fs::metadata(&path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    /// Read [sender representedObject] as a Rust String. Best-effort.
    unsafe fn rep_obj_to_string(sender: *mut c_void) -> Option<String> {
        if sender.is_null() {
            return None;
        }
        let obj = msg0(sender, sel(b"representedObject\0"));
        if obj.is_null() {
            return None;
        }
        let utf8: *const std::ffi::c_char = {
            let f: extern "C" fn(*mut c_void, *mut c_void) -> *const std::ffi::c_char =
                std::mem::transmute(objc_msgSend as *const ());
            f(obj, sel(b"UTF8String\0"))
        };
        if utf8.is_null() {
            return None;
        }
        Some(
            std::ffi::CStr::from_ptr(utf8)
                .to_string_lossy()
                .into_owned(),
        )
    }

    /// Click → write the note's text to the system pasteboard.
    unsafe extern "C" fn action_copy_note(
        _this: *mut c_void,
        _cmd: *mut c_void,
        sender: *mut c_void,
    ) {
        let Some(text) = rep_obj_to_string(sender) else {
            return;
        };
        let pb = msg0(cls(b"NSPasteboard\0"), sel(b"generalPasteboard\0"));
        if pb.is_null() {
            return;
        }
        msg0(pb, sel(b"clearContents\0"));
        // [pb setString:text forType:NSPasteboardTypeString]
        let s = nsstring(&text);
        let ns_type = nsstring("public.utf8-plain-text");
        let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *mut c_void) -> bool =
            std::mem::transmute(objc_msgSend as *const ());
        f(pb, sel(b"setString:forType:\0"), s, ns_type);
    }

    /// Click → `open <data_dir>` in Finder.
    unsafe extern "C" fn action_open_folder(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        let dir = otoji::notes::data_dir();
        let _ = std::process::Command::new("open").arg(&dir).spawn();
    }

    /// Click → reveal the most recent note's .wav in Finder (`open -R`).
    unsafe extern "C" fn action_reveal_latest_wav(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        let recent = otoji::notes::recent(1);
        let Some(n) = recent.first() else { return };
        let wav = otoji::notes::artifact_path(&n.stem, "wav");
        if wav.exists() {
            let _ = std::process::Command::new("open")
                .arg("-R")
                .arg(&wav)
                .spawn();
        } else {
            // Fall back to opening the data folder if no audio sidecar exists
            // (PttFinal segments don't currently capture audio).
            let _ = std::process::Command::new("open")
                .arg(otoji::notes::data_dir())
                .spawn();
        }
    }

    /// Only the child retained by this tray instance counts as running.
    fn listen_is_running() -> bool {
        overlay::is_listening()
    }

    /// Count notes whose stem starts with today's UTC date prefix
    /// (YYYY-MM-DD). Cheap O(N) over the recent window.
    fn today_count() -> usize {
        let today = chrono_today_prefix();
        otoji::notes::recent(1000)
            .iter()
            .filter(|n| n.stem.starts_with(&today) && !n.text.trim().is_empty())
            .count()
    }

    /// Today's prefix as `YYYY-MM-DD` (UTC, matching otoji's stem format).
    fn chrono_today_prefix() -> String {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        // Days since epoch, then convert via civil_from_days.
        let days = (now / 86400) as i64;
        let (y, m, d) = civil_from_days(days);
        format!("{y:04}-{m:02}-{d:02}")
    }

    /// Howard Hinnant's date algorithm: days-since-epoch → (year, month, day).
    fn civil_from_days(z: i64) -> (i32, u32, u32) {
        let z = z + 719468;
        let era = if z >= 0 { z } else { z - 146096 } / 146097;
        let doe = (z - era * 146097) as u64;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let y = yoe as i64 + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = if m <= 2 { y + 1 } else { y };
        (y as i32, m as u32, d as u32)
    }

    /// Click → stop only this tray instance's owned listener.
    unsafe extern "C" fn action_stop_listen(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        cursor::cancel("Dictation cancelled by stop.");
        DICTATION_PRESS.store(false, Ordering::SeqCst);
        super::capture_guard().owner_stop();
        if let Some(n) = graph::pipeline().nodes().find(|n| n.kind == "mic") {
            graph::set_enabled(&n.id.clone(), false);
        }
        apply_pipeline();
        // Stop only the retained child, even if the pipeline was already off.
        overlay::stop_listen();
        eprintln!("otoji-tray: listen stopped from menu");
        rebuild_menu();
    }

    /// Click on a pipeline row → turn that node's line on or off.
    unsafe extern "C" fn action_toggle_node(
        _this: *mut c_void,
        _cmd: *mut c_void,
        sender: *mut c_void,
    ) {
        let tag: extern "C" fn(*mut c_void, *mut c_void) -> i64 =
            std::mem::transmute(objc_msgSend as *const ());
        let i = tag(sender, sel(b"tag\0")) as usize;
        let id = PIPELINE_ITEMS
            .lock()
            .unwrap()
            .get(i)
            .map(|(_, id)| id.clone());
        if let Some(id) = id.filter(|id| !id.is_empty()) {
            graph::toggle(&id);
            apply_pipeline();
            rebuild_menu();
        }
    }

    /// Click → open pipeline.otoji in the default text editor.
    unsafe extern "C" fn action_edit_pipeline(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        graph::reload();
        let _ = std::process::Command::new("open")
            .arg("-t")
            .arg(graph::path())
            .spawn();
    }

    /// LaunchAgent label from scripts/install-launch-agent.sh.
    const LAUNCH_AGENT_LABEL: &str = "com.snomiao.otoji";

    /// Click → Quit. Leaves the quit marker (so launchd's next start, e.g. at
    /// login, exits at once) and unloads the agent for this session.
    unsafe extern "C" fn action_quit(_this: *mut c_void, _cmd: *mut c_void, _sender: *mut c_void) {
        streams::shutdown();
        overlay::stop_listen();
        let _ = std::fs::write(super::quit_marker(), b"quit from the menu\n");
        if !super::test_mode()
            && std::env::var("XPC_SERVICE_NAME").as_deref() == Ok(LAUNCH_AGENT_LABEL)
        {
            eprintln!("otoji-tray: quit — unloading LaunchAgent {LAUNCH_AGENT_LABEL}");
            // bootout SIGTERMs this process; the exit below is the fallback.
            let _ = std::process::Command::new("launchctl")
                .arg("bootout")
                .arg(format!("gui/{}/{LAUNCH_AGENT_LABEL}", libc::getuid()))
                .status();
        }
        std::process::exit(0);
    }

    unsafe extern "C" fn action_system(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        let running = matches!(streams::system_state().as_str(), "Starting" | "Running");
        streams::set_system(!running);
        rebuild_menu();
    }

    /// Click → start a tray-owned `otoji listen --plain` (events feed the
    /// caption overlay) if none is running.
    unsafe extern "C" fn action_start_listen(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        super::capture_guard().owner_start();
        if listen_is_running() {
            return;
        }
        if let Some(n) = graph::pipeline().nodes().find(|n| n.kind == "mic") {
            graph::set_enabled(&n.id.clone(), true);
        }
        if permissions::mic_status() != permissions::Mic::Authorized {
            AUTO_LISTEN.store(true, Ordering::Release);
            permissions::ensure_mic_interactive();
            return;
        }
        apply_pipeline();
        rebuild_menu();
    }

    /// Click → open the most recent note's polished .md (or fall back to
    /// the .srt sidecar, which always exists for finalized notes).
    unsafe extern "C" fn action_open_latest_md(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        let recent = otoji::notes::recent(1);
        let Some(n) = recent.first() else { return };
        let md = otoji::notes::artifact_path(&n.stem, "md");
        let target = if md.exists() {
            md
        } else {
            otoji::notes::artifact_path(&n.stem, "srt")
        };
        if target.exists() {
            let _ = std::process::Command::new("open").arg(&target).spawn();
        }
    }

    /// Click → open the otoji settings window.
    unsafe extern "C" fn action_open_settings(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) {
        open_settings_window();
    }

    unsafe fn ensure_action_class() {
        ACTION_CLASS_ONCE.call_once(|| {
            let superclass = cls(b"NSObject\0");
            let new_cls =
                objc_allocateClassPair(superclass, b"OtojiTrayTarget\0".as_ptr() as *const _, 0);
            if new_cls.is_null() {
                eprintln!("otoji-tray: failed to allocate OtojiTrayTarget");
                return;
            }
            // -(void)copyNote:(id)sender   types: v@:@
            class_addMethod(
                new_cls,
                sel(b"copyNote:\0"),
                action_copy_note as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"openFolder:\0"),
                action_open_folder as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"revealLatestWav:\0"),
                action_reveal_latest_wav as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"openLatestMd:\0"),
                action_open_latest_md as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"toggleNode:\0"),
                action_toggle_node as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"editPipeline:\0"),
                action_edit_pipeline as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"quitOtoji:\0"),
                action_quit as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"stopListen:\0"),
                action_stop_listen as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"startListen:\0"),
                action_start_listen as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            class_addMethod(
                new_cls,
                sel(b"openSettings:\0"),
                action_open_settings as *const c_void,
                b"v@:@\0".as_ptr() as *const _,
            );
            objc_registerClassPair(new_cls);
        });
    }

    unsafe fn action_target() -> *mut c_void {
        let existing = ACTION_TARGET.load(Ordering::Acquire);
        if !existing.is_null() {
            return existing;
        }
        ensure_action_class();
        let target_cls = cls(b"OtojiTrayTarget\0");
        if target_cls.is_null() {
            return std::ptr::null_mut();
        }
        let inst = msg0(msg0(target_cls, sel(b"alloc\0")), sel(b"init\0"));
        msg0(inst, sel(b"retain\0"));
        ACTION_TARGET.store(inst, Ordering::Release);
        inst
    }

    /// Build (or rebuild) the status item's menu in place.
    /// SenseVoice variant `otoji listen` will load: env override, else config,
    /// else the built-in default (same order as SenseVoiceConfig::from_env).
    fn active_stt_variant() -> String {
        std::env::var("OTOJI_SENSEVOICE_VARIANT")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let v = otoji::config::load().sherpa_model_variant;
                if v.is_empty() {
                    otoji::config::DEFAULT_SHERPA_VARIANT.to_string()
                } else {
                    v
                }
            })
    }

    /// The pipeline rows of the current menu (retained by the menu) and the
    /// node id each one toggles ("" = comment row).
    static PIPELINE_ITEMS: std::sync::Mutex<Vec<(usize, String)>> =
        std::sync::Mutex::new(Vec::new());
    static TICKS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

    /// Monospaced menu title so the pipeline's columns line up.
    unsafe fn set_mono_title(item: *mut c_void, text: &str) {
        let font = {
            let f: extern "C" fn(*mut c_void, *mut c_void, f64, f64) -> *mut c_void =
                std::mem::transmute(objc_msgSend as *const ());
            f(
                cls(b"NSFont\0"),
                sel(b"monospacedSystemFontOfSize:weight:\0"),
                12.0,
                0.0,
            )
        };
        let attrs = {
            let f: extern "C" fn(
                *mut c_void,
                *mut c_void,
                *mut c_void,
                *mut c_void,
            ) -> *mut c_void = std::mem::transmute(objc_msgSend as *const ());
            f(
                cls(b"NSDictionary\0"),
                sel(b"dictionaryWithObject:forKey:\0"),
                font,
                nsstring("NSFont"),
            )
        };
        let astr = {
            let f: extern "C" fn(
                *mut c_void,
                *mut c_void,
                *mut c_void,
                *mut c_void,
            ) -> *mut c_void = std::mem::transmute(objc_msgSend as *const ());
            f(
                msg0(cls(b"NSAttributedString\0"), sel(b"alloc\0")),
                sel(b"initWithString:attributes:\0"),
                nsstring(text),
                attrs,
            )
        };
        msg1_ptr(item, sel(b"setAttributedTitle:\0"), astr);
        msg0(astr, sel(b"release\0"));
    }

    /// Make the listen child match the pipeline (mic + stt lines on/off).
    fn apply_pipeline() {
        if !super::capture_guard().permits_capture() {
            return;
        }
        let want = graph::wants_listen();
        let running = overlay::is_listening();
        // VAD settings changed → restart listen so they take effect.
        if want && running && graph::listen_env() != overlay::listen_env() {
            eprintln!("otoji-tray: vad settings changed — restarting listen");
            overlay::stop_listen();
            overlay::start_listen();
            return;
        }
        if want && !running {
            if permissions::mic_status() != permissions::Mic::Authorized {
                AUTO_LISTEN.store(true, Ordering::Release);
                return;
            }
            overlay::start_listen();
        } else if !want && running {
            overlay::stop_listen();

            overlay::notify("otoji off");
        }
    }

    /// Every tick: retitle the pipeline rows in place with live status (the
    /// timer runs in common modes, so this keeps going while the menu is open).
    unsafe fn update_pipeline_rows() {
        let items = PIPELINE_ITEMS.lock().unwrap().clone();
        if items.is_empty() {
            return;
        }
        let rows = graph::rows(permissions::mic_status() == permissions::Mic::Authorized);
        if rows.len() != items.len() {
            rebuild_menu();
            return;
        }
        static LAST: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
        let mut last = LAST.lock().unwrap();
        last.resize(rows.len(), String::new());
        for (i, ((item, _), (text, _))) in items.iter().zip(rows).enumerate() {
            if last[i] != text {
                set_mono_title(*item as *mut c_void, &text);
                last[i] = text;
            }
        }
    }

    unsafe fn rebuild_menu() {
        let item = STATUS_ITEM.load(Ordering::Acquire);
        if item.is_null() {
            return;
        }

        let menu = msg0(msg0(cls(b"NSMenu\0"), sel(b"alloc\0")), sel(b"init\0"));
        let menuitem_cls = cls(b"NSMenuItem\0");
        let init_sel = sel(b"initWithTitle:action:keyEquivalent:\0");
        let init_fn: extern "C" fn(
            *mut c_void,
            *mut c_void,
            *mut c_void,
            *mut c_void,
            *mut c_void,
        ) -> *mut c_void = std::mem::transmute(objc_msgSend as *const ());

        let target = action_target();

        // ── Status + control header ──────────────────────────────
        let running = listen_is_running();
        let status_label = if running {
            format!("🟢 listen: running   •   today: {}", today_count())
        } else {
            format!("⚫ listen: stopped   •   today: {}", today_count())
        };
        let status_item = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring(&status_label),
            std::ptr::null_mut(),
            nsstring(""),
        );
        msg1_ptr(menu, sel(b"addItem:\0"), status_item);

        // Toggle: Start otoji listen / Stop otoji listen.
        let (toggle_label, toggle_sel): (&str, &[u8]) = if running {
            ("⏹  Stop otoji listen", b"stopListen:\0")
        } else {
            ("▶︎  Start otoji listen", b"startListen:\0")
        };
        let toggle_item = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring(toggle_label),
            sel(toggle_sel),
            nsstring(""),
        );
        if !target.is_null() {
            msg1_ptr(toggle_item, sel(b"setTarget:\0"), target);
        }
        msg1_ptr(menu, sel(b"addItem:\0"), toggle_item);

        let system_label = format!("System audio: {} — Start/Stop", streams::system_state());
        let system_item = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring(&system_label),
            sel(b"toggleSystem:\0"),
            nsstring(""),
        );
        if !target.is_null() {
            msg1_ptr(system_item, sel(b"setTarget:\0"), target);
        }
        msg1_ptr(menu, sel(b"addItem:\0"), system_item);

        // The pipeline file, one row per line with a live `# <state> …`
        // status; clicking a node row turns that line on/off.
        if let Some(err) = graph::error() {
            let row = init_fn(
                msg0(menuitem_cls, sel(b"alloc\0")),
                init_sel,
                nsstring(&format!(
                    "⚠️  pipeline.otoji: {} (using the last good version)",
                    truncate(&err, 60)
                )),
                sel(b"editPipeline:\0"),
                nsstring(""),
            );
            if !target.is_null() {
                msg1_ptr(row, sel(b"setTarget:\0"), target);
            }
            msg1_ptr(menu, sel(b"addItem:\0"), row);
        }
        let mut pipeline_items = Vec::new();
        for (text, id) in graph::rows(permissions::mic_status() == permissions::Mic::Authorized) {
            let action = if id.is_some() {
                sel(b"toggleNode:\0")
            } else {
                std::ptr::null_mut()
            };
            let row = init_fn(
                msg0(menuitem_cls, sel(b"alloc\0")),
                init_sel,
                nsstring(""),
                action,
                nsstring(""),
            );
            set_mono_title(row, &text);
            if !target.is_null() && id.is_some() {
                msg1_ptr(row, sel(b"setTarget:\0"), target);
            }
            overlay::msg_i64(row, sel(b"setTag:\0"), pipeline_items.len() as i64);
            msg1_ptr(menu, sel(b"addItem:\0"), row);
            pipeline_items.push((row as usize, id.unwrap_or_default()));
        }
        *PIPELINE_ITEMS.lock().unwrap() = pipeline_items;
        let edit_item = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring("Edit pipeline…"),
            sel(b"editPipeline:\0"),
            nsstring(""),
        );
        if !target.is_null() {
            msg1_ptr(edit_item, sel(b"setTarget:\0"), target);
        }
        msg1_ptr(menu, sel(b"addItem:\0"), edit_item);

        // Missing permissions: one clickable row each, gone once granted.
        let mut perm_rows: Vec<(&str, &[u8])> = Vec::new();
        if permissions::mic_status() != permissions::Mic::Authorized {
            perm_rows.push(("⚠️  Allow microphone access…", b"grantMic:\0"));
        }
        if !permissions::accessibility_granted() {
            perm_rows.push((
                "⚠️  Allow Accessibility for the Fn+/ on/off hotkey…",
                b"grantAx:\0",
            ));
        }
        for (label, action) in perm_rows {
            let row = init_fn(
                msg0(menuitem_cls, sel(b"alloc\0")),
                init_sel,
                nsstring(label),
                sel(action),
                nsstring(""),
            );
            if !target.is_null() {
                msg1_ptr(row, sel(b"setTarget:\0"), target);
            }
            msg1_ptr(menu, sel(b"addItem:\0"), row);
        }

        let sep0 = msg0(menuitem_cls, sel(b"separatorItem\0"));
        msg1_ptr(menu, sel(b"addItem:\0"), sep0);

        // Folder header: clicking opens the data folder in Finder.
        let dir = otoji::notes::data_dir();
        let header = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring(&format!("📁 {}", truncate(&dir.to_string_lossy(), 60))),
            sel(b"openFolder:\0"),
            nsstring(""),
        );
        if !target.is_null() {
            msg1_ptr(header, sel(b"setTarget:\0"), target);
        }
        msg1_ptr(menu, sel(b"addItem:\0"), header);

        let sep1 = msg0(menuitem_cls, sel(b"separatorItem\0"));
        msg1_ptr(menu, sel(b"addItem:\0"), sep1);

        // Recent notes — clicking copies the full text to the pasteboard.
        // Filter out empty-text entries (brief PTT taps, VAD false starts).
        let recent: Vec<_> = otoji::notes::recent(20)
            .into_iter()
            .filter(|n| !n.text.trim().is_empty())
            .take(10)
            .collect();

        // Reflect the count in the menu-bar button title so the user can
        // tell at a glance whether the listen child is producing notes.
        let button = msg0(item, sel(b"button\0"));
        if !button.is_null() {
            // Icon-only: SF Symbol "mic.fill" as template image. Count is
            // not shown — it was capped at 10 (menu length) and conveyed
            // nothing useful past first use. Falls back to "音" if SF
            // Symbols are unavailable (pre-Big Sur).
            if !set_button_mic_image(button, running) {
                msg1_ptr(button, sel(b"setTitle:\0"), nsstring("音"));
            } else {
                msg1_ptr(button, sel(b"setTitle:\0"), nsstring(""));
            }
        }

        if recent.is_empty() {
            let empty = init_fn(
                msg0(menuitem_cls, sel(b"alloc\0")),
                init_sel,
                nsstring("(no notes yet)"),
                std::ptr::null_mut(),
                nsstring(""),
            );
            msg1_ptr(menu, sel(b"addItem:\0"), empty);
        } else {
            for note in &recent {
                let kind_glyph = match note.kind.as_str() {
                    "ptt_final" => "🎤",
                    "final" => "💬",
                    _ => "•",
                };
                let title = format!("{} {}", kind_glyph, truncate(&note.text, 60));
                let it = init_fn(
                    msg0(menuitem_cls, sel(b"alloc\0")),
                    init_sel,
                    nsstring(&title),
                    sel(b"copyNote:\0"),
                    nsstring(""),
                );
                // representedObject carries the FULL note text (not the
                // truncated title) so click → pasteboard gets the original.
                msg1_ptr(it, sel(b"setRepresentedObject:\0"), nsstring(&note.text));
                if !target.is_null() {
                    msg1_ptr(it, sel(b"setTarget:\0"), target);
                }
                msg1_ptr(menu, sel(b"addItem:\0"), it);
            }
        }

        let sep2 = msg0(menuitem_cls, sel(b"separatorItem\0"));
        msg1_ptr(menu, sel(b"addItem:\0"), sep2);

        // Latest-segment shortcuts (no-ops if there are no notes yet —
        // the click handlers just return early).
        let reveal_item = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring("Reveal latest .wav in Finder"),
            sel(b"revealLatestWav:\0"),
            nsstring(""),
        );
        if !target.is_null() {
            msg1_ptr(reveal_item, sel(b"setTarget:\0"), target);
        }
        msg1_ptr(menu, sel(b"addItem:\0"), reveal_item);

        let open_md_item = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring("Open latest polished .md"),
            sel(b"openLatestMd:\0"),
            nsstring(""),
        );
        if !target.is_null() {
            msg1_ptr(open_md_item, sel(b"setTarget:\0"), target);
        }
        msg1_ptr(menu, sel(b"addItem:\0"), open_md_item);

        let sep3 = msg0(menuitem_cls, sel(b"separatorItem\0"));
        msg1_ptr(menu, sel(b"addItem:\0"), sep3);

        // Settings…
        let settings_item = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring("Settings…"),
            sel(b"openSettings:\0"),
            nsstring(","),
        );
        if !target.is_null() {
            msg1_ptr(settings_item, sel(b"setTarget:\0"), target);
        }
        msg1_ptr(menu, sel(b"addItem:\0"), settings_item);

        let sep4 = msg0(menuitem_cls, sel(b"separatorItem\0"));
        msg1_ptr(menu, sel(b"addItem:\0"), sep4);

        // Quit: quitOtoji: (also unloads the LaunchAgent), else terminate: on NSApp.
        let app = msg0(cls(b"NSApplication\0"), sel(b"sharedApplication\0"));
        let (quit_sel, quit_target): (&[u8], _) = if target.is_null() {
            (b"terminate:\0", app)
        } else {
            (b"quitOtoji:\0", target)
        };
        let quit_item = init_fn(
            msg0(menuitem_cls, sel(b"alloc\0")),
            init_sel,
            nsstring("Quit otoji"),
            sel(quit_sel),
            nsstring("q"),
        );
        msg1_ptr(quit_item, sel(b"setTarget:\0"), quit_target);
        msg1_ptr(menu, sel(b"addItem:\0"), quit_item);

        msg1_ptr(item, sel(b"setMenu:\0"), menu);
    }

    /// Truncate a string to `max` chars (not bytes), appending an ellipsis.
    /// Single-line: collapses internal newlines to spaces.
    fn truncate(s: &str, max: usize) -> String {
        let one_line: String = s.replace(['\n', '\r'], " ").trim().to_string();
        let chars: Vec<char> = one_line.chars().collect();
        if chars.len() <= max {
            one_line
        } else {
            let head: String = chars[..max.saturating_sub(1)].iter().collect();
            format!("{head}…")
        }
    }

    extern "C" fn refresh_tick(_timer: *mut c_void, _info: *mut c_void) {
        // SIGUSR1 pending → open settings window
        if OPEN_SETTINGS_FLAG.swap(false, std::sync::atomic::Ordering::SeqCst) {
            unsafe {
                open_settings_window();
            }
        }

        // Drain any pending model-download progress events.
        drain_download_events();

        if TOGGLE_REQUESTED.swap(false, std::sync::atomic::Ordering::SeqCst) {
            toggle_otoji();
        }
        if !super::test_mode() {
            if TICKS.load(Ordering::Relaxed) % 10 == 0 {
                wake::sync(&otoji::config::load());
            }
            wake_tick();
        }
        drain_control();
        cursor::tick();
        if streams::tick() {
            unsafe {
                rebuild_menu();
            }
        }
        overlay::tick();
        overlay::supervise();
        graph::sample_level();
        // Saved edits to pipeline.otoji apply live (checked twice a second).
        if TICKS.fetch_add(1, Ordering::Relaxed) % 5 == 0 && graph::poll_file() {
            apply_pipeline();
            unsafe { rebuild_menu() };
        }
        unsafe { update_pipeline_rows() };
        poll_permissions();

        let mtime = notes_mtime_secs();
        let prev = LAST_MTIME.load(std::sync::atomic::Ordering::Acquire);
        if mtime == prev {
            return;
        }
        LAST_MTIME.store(mtime, std::sync::atomic::Ordering::Release);
        unsafe {
            rebuild_menu();
        }
    }

    /// Pump every queued `DownloadEvt` to the WebView. Runs on the main
    /// thread (inside `refresh_tick`), which is required for WKWebView calls.
    fn drain_download_events() {
        let guard = DOWNLOAD_RX.lock().ok();
        let Some(mut g) = guard else { return };
        let Some(rx) = g.as_ref() else { return };
        loop {
            match rx.try_recv() {
                Ok(evt) => {
                    let payload = serde_json::json!({
                        "kind": evt.kind,
                        "variant": evt.variant,
                        "stage": evt.stage,
                        "downloaded": evt.downloaded,
                        "total": evt.total,
                        "bytes_per_sec": evt.bytes_per_sec,
                        "error": evt.error,
                    });
                    let json = serde_json::to_string(&payload).unwrap_or_default();
                    let escaped = json.replace('\\', "\\\\").replace('\'', "\\'");
                    unsafe {
                        eval_settings_js(&format!("window.handleModelProgress('{}')", escaped));
                    }
                    if matches!(evt.stage, "done" | "error" | "cancelled") {
                        DOWNLOAD_ACTIVE.store(false, std::sync::atomic::Ordering::Release);
                    }
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => break,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    *g = None;
                    DOWNLOAD_ACTIVE.store(false, std::sync::atomic::Ordering::Release);
                    break;
                }
            }
        }
    }

    /// Spawn a worker thread that downloads + extracts the variant and
    /// posts progress events back to the main thread via `DOWNLOAD_RX`.
    fn start_model_download(
        kind: otoji::asr::sensevoice_download::AssetKind,
        kind_str: String,
        variant: String,
    ) {
        if DOWNLOAD_ACTIVE.swap(true, std::sync::atomic::Ordering::AcqRel) {
            // Already running — silently ignore. UI guards against this too.
            return;
        }
        DOWNLOAD_CANCEL.store(false, std::sync::atomic::Ordering::Release);
        let (tx, rx) = std::sync::mpsc::channel::<DownloadEvt>();
        if let Ok(mut g) = DOWNLOAD_RX.lock() {
            *g = Some(rx);
        }

        std::thread::Builder::new()
            .name("otoji-model-dl".into())
            .spawn(move || {
                let rt = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(r) => r,
                    Err(e) => {
                        let _ = tx.send(DownloadEvt {
                            kind: kind_str.clone(),
                            variant: variant.clone(),
                            stage: "error",
                            downloaded: 0,
                            total: 0,
                            bytes_per_sec: 0,
                            error: format!("tokio runtime: {e}"),
                        });
                        return;
                    }
                };
                let v = variant.clone();
                let k = kind_str.clone();
                let tx2 = tx.clone();
                let result = rt.block_on(async {
                    use otoji::asr::sensevoice_download::{download_asset, DownloadStage};
                    download_asset(kind, &v, |p| {
                        if DOWNLOAD_CANCEL.load(std::sync::atomic::Ordering::Acquire) {
                            let _ = tx2.send(DownloadEvt {
                                kind: k.clone(),
                                variant: v.clone(),
                                stage: "cancelled",
                                downloaded: p.downloaded,
                                total: p.total,
                                bytes_per_sec: 0,
                                error: String::new(),
                            });
                            return;
                        }
                        let stage = match p.stage {
                            DownloadStage::Connecting => "connecting",
                            DownloadStage::Downloading => "downloading",
                            DownloadStage::Extracting => "extracting",
                            DownloadStage::Done => "done",
                        };
                        let _ = tx2.send(DownloadEvt {
                            kind: k.clone(),
                            variant: v.clone(),
                            stage,
                            downloaded: p.downloaded,
                            total: p.total,
                            bytes_per_sec: p.bytes_per_sec,
                            error: String::new(),
                        });
                    })
                    .await
                });
                if let Err(e) = result {
                    let _ = tx.send(DownloadEvt {
                        kind: kind_str,
                        variant,
                        stage: "error",
                        downloaded: 0,
                        total: 0,
                        bytes_per_sec: 0,
                        error: format!("{e}"),
                    });
                }
            })
            .ok();
    }

    /// 一回限りのマイグレーション: otoji config が未作成かつ CLX config が存在する場合、
    /// CLX の音声設定フィールドを otoji config の初期値として流用する。
    /// 設定画面を初めて開いたときにデフォルト値が即座に保存されて CLX の設定を
    /// 上書きしてしまう問題を防ぐ。
    fn maybe_migrate_from_clx() {
        let dest = otoji::config::config_path();
        if dest.exists() {
            return; // 既にマイグレーション済み / ユーザーが直接作成済み
        }
        let clx_path = {
            let home = std::env::var("HOME").unwrap_or_default();
            std::path::PathBuf::from(home).join(".config/CapsLockX/config.json")
        };
        if !clx_path.exists() {
            return; // CLX 未設定 — 設定画面を初めて開いたときにデフォルトで作成される
        }
        let Ok(data) = std::fs::read_to_string(&clx_path) else {
            return;
        };
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&data) else {
            return;
        };
        // OtojiConfig のフィールドは CLX FullConfig のサブセット。
        // serde が一致するフィールド名を取り込み、存在しないフィールドはデフォルト値にする。
        match serde_json::from_value::<otoji::config::OtojiConfig>(val) {
            Ok(seeded) => {
                otoji::config::save(&seeded);
                eprintln!("[otoji-tray] CLX config から音声設定をマイグレーションしました");
            }
            Err(e) => {
                eprintln!(
                    "[otoji-tray] CLX config のパース失敗、デフォルト値を使用: {}",
                    e
                );
            }
        }
    }

    // ── Global hotkeys ───────────────────────────────────────────────────────
    //
    // One CGEventTap (needs Accessibility) serves two things:
    // - On/off toggle: Fn+/ or Alt+CapsLock starts/stops otoji (listen + mic).
    //   The `/` keystroke is swallowed so it isn't typed; CapsLock can't be
    //   (but a CapsLock remapped to F18, as CapsLockX does, is).
    // - Optional hold-to-talk (config `ptt_hotkey`, default "off"): holding a
    //   modifier queues PTT controls for this tray-owned child only.
    // The callback only flips atomics; refresh_tick does the actual toggle so
    // the tap never stalls keyboard input.

    /// Whether the hold-to-talk modifier is currently held.
    static PTT_HELD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    /// Hold-to-talk: flag mask to test in the flagsChanged event (0 = off).
    static PTT_FLAG_MASK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    /// Hold-to-talk: virtual keycode the flagsChanged event must carry
    /// (distinguishes left-Ctrl from right-Ctrl, etc.). u64::MAX = any.
    static PTT_KEYCODE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(u64::MAX);
    /// Set by the tap when a toggle combo is pressed; drained by refresh_tick.
    static TOGGLE_REQUESTED: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    /// The tap swallowed a Fn+/ keyDown, so swallow its keyUp too.
    static SLASH_SWALLOWED: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    /// Same for an Alt+F18 (remapped Caps Lock) keyDown.
    static F18_SWALLOWED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static HOTKEY_TAP: std::sync::atomic::AtomicPtr<c_void> =
        std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

    // ── External control (otoji::tray_ctl) ───────────────────────────────────
    //
    // Other apps (e.g. CapsLockX's CLX+V) send one-word datagrams to
    // <data>/tray-ctl.sock. The socket thread only queues; refresh_tick runs
    // the commands on the main thread.

    static CTL_QUEUE: std::sync::Mutex<Vec<(otoji::tray_ctl::TrayCmd, bool)>> =
        std::sync::Mutex::new(Vec::new());
    /// A ptt-start not yet delivered (listen may still be starting).
    static PTT_PENDING: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
    /// A wake-word segment in progress: (woke at, last speech heard).
    static WAKE_HOLD: std::sync::Mutex<Option<(std::time::Instant, std::time::Instant)>> =
        std::sync::Mutex::new(None);

    fn start_control_socket() -> std::io::Result<()> {
        use std::os::unix::net::UnixDatagram;
        let path = super::tray_socket_path();
        std::fs::create_dir_all(otoji::notes::data_dir())?;
        // Never replace another instance's live or ambiguous endpoint.
        let sock = UnixDatagram::bind(&path)?;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        eprintln!("otoji-tray: control socket {}", path.display());
        std::thread::Builder::new()
            .name("tray-ctl".into())
            .spawn(move || {
                let mut buf = [0u8; 256];
                while let Ok(n) = sock.recv(&mut buf) {
                    let msg = String::from_utf8_lossy(&buf[..n]);
                    match otoji::tray_ctl::TrayCmd::parse(&msg) {
                        Some(cmd) => CTL_QUEUE.lock().unwrap().push((cmd, true)),
                        None => eprintln!("otoji-tray: unknown control command {msg:?}"),
                    }
                }
            })?;
        Ok(())
    }

    /// Send only to the socket peer verified against our retained child PID.
    fn send_ptt(line: &str) -> bool {
        overlay::send_control(line)
    }

    fn set_on(on: bool) {
        if on {
            super::capture_guard().owner_start();
        } else {
            cursor::cancel("Dictation cancelled by stop.");
            DICTATION_PRESS.store(false, Ordering::SeqCst);
            PTT_PENDING.lock().unwrap().take();
            super::capture_guard().owner_stop();
            overlay::stop_listen();
        }
        if graph::wants_listen() != on {
            toggle_otoji();
        } else if on {
            apply_pipeline();
        }
    }

    static PTT_CURSOR_ARMED: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    static PTT_EXPLICIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static PTT_SEGMENT_ID: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
    static DICTATION_PRESS: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);

    fn drain_control() {
        use otoji::tray_ctl::TrayCmd;
        let cmds = std::mem::take(&mut *CTL_QUEUE.lock().unwrap());
        for (cmd, explicit) in cmds {
            eprintln!("otoji-tray: control {}", cmd.as_str());
            match cmd {
                TrayCmd::Toggle => {
                    set_on(super::capture_guard().toggle_target(graph::wants_listen()))
                }
                TrayCmd::On => set_on(true),
                TrayCmd::Off => set_on(false),
                TrayCmd::PttStart => {
                    if DICTATION_PRESS.swap(true, Ordering::SeqCst) {
                        continue;
                    }
                    PTT_EXPLICIT.store(explicit, Ordering::SeqCst);
                    PTT_CURSOR_ARMED.store(false, Ordering::SeqCst);
                    if explicit && otoji::config::load().ptt_cursor {
                        let trigger = cursor::begin_and_start(|id| {
                            *PTT_SEGMENT_ID.lock().unwrap() = Some(id.to_owned());
                            set_on(true);
                            Ok(())
                        });
                        match trigger {
                            Ok(trigger) => {
                                PTT_CURSOR_ARMED.store(trigger.cursor_armed, Ordering::SeqCst);
                                if trigger.cursor_armed {
                                    if let Some(id) = overlay::reader_id() {
                                        cursor::bind_reader(id);
                                    }
                                }
                                if let Some(notice) = trigger.cursor_notice {
                                    overlay::notify(&format!(
                                        "Cursor input unavailable; transcription output remains enabled: {notice}"
                                    ));
                                }
                            }
                            Err(e) => {
                                DICTATION_PRESS.store(false, Ordering::SeqCst);
                                overlay::notify(&e);
                                continue;
                            }
                        }
                    } else {
                        *PTT_SEGMENT_ID.lock().unwrap() = None;
                        set_on(true);
                    }
                    *PTT_PENDING.lock().unwrap() = Some(std::time::Instant::now());
                }
                TrayCmd::PttEnd => {
                    if explicit != PTT_EXPLICIT.load(Ordering::SeqCst) {
                        continue;
                    }
                    if !DICTATION_PRESS.swap(false, Ordering::SeqCst) {
                        continue;
                    }
                    let mut before_ready = false;
                    if otoji::tray_ctl::release_pending_ptt(
                        &mut PTT_PENDING.lock().unwrap(),
                        |notice| {
                            eprintln!("otoji-tray: {notice}");
                            before_ready = true;
                            overlay::notify(notice);
                        },
                    ) {
                        let accepted = send_ptt("PTT_END");
                        if PTT_CURSOR_ARMED.load(Ordering::SeqCst) {
                            if accepted {
                                cursor::released();
                            } else {
                                cursor::cancel(
                                    "PTT end delivery unknown; no insertion will be attempted.",
                                );
                            }
                        }
                    }
                    if before_ready {
                        // An absent queue ACK is ambiguous: stop any accepted
                        // start on the verified child, but never retry typing.
                        let _ = send_ptt("PTT_END");
                        if PTT_CURSOR_ARMED.load(Ordering::SeqCst) {
                            cursor::cancel(
                                "PTT cancelled: speech was not captured before readiness.",
                            );
                        }
                    }
                    *WAKE_HOLD.lock().unwrap() = None;
                    if super::test_mode() {
                        overlay::finish_test_segment();
                    }
                }
                TrayCmd::SystemOn => streams::set_system(true),
                TrayCmd::SystemOff => streams::set_system(false),
                TrayCmd::Settings => OPEN_SETTINGS_FLAG.store(true, Ordering::SeqCst),
            }
        }
        let mut pending = PTT_PENDING.lock().unwrap();
        if let Some(since) = *pending {
            let line = PTT_SEGMENT_ID
                .lock()
                .unwrap()
                .as_ref()
                .map(|id| format!("PTT_START {id}"))
                .unwrap_or_else(|| "PTT_START".into());
            if send_ptt(&line) {
                *pending = None;
            } else if since.elapsed() > std::time::Duration::from_secs(20) {
                eprintln!("otoji-tray: ptt-start dropped — listen never became ready");
                *pending = None;
                if PTT_EXPLICIT.load(Ordering::SeqCst) {
                    cursor::cancel(
                        "PTT cancelled: recorder did not become ready; nothing inserted.",
                    );
                }
            }
        }
    }

    /// Wake word heard → start a segment; end it on VAD silence or the cap.
    fn wake_tick() {
        let now = std::time::Instant::now();
        let mut hold = WAKE_HOLD.lock().unwrap();
        if wake::take_wake() {
            if hold.is_none() {
                CTL_QUEUE
                    .lock()
                    .unwrap()
                    .push((otoji::tray_ctl::TrayCmd::PttStart, false));
            }
            *hold = Some((now, now));
            return;
        }
        let Some((woke, mut last_speech)) = *hold else {
            return;
        };
        if graph::vad_speech() {
            last_speech = now;
        }
        let quiet =
            woke.elapsed() > wake::POST_WAKE_GRACE && last_speech.elapsed() > wake::SILENCE_RELEASE;
        if quiet || woke.elapsed() > wake::HOLD_CAP {
            *hold = None;
            drop(hold);
            CTL_QUEUE
                .lock()
                .unwrap()
                .push((otoji::tray_ctl::TrayCmd::PttEnd, false));
        } else {
            *hold = Some((woke, last_speech));
        }
    }

    /// Fn+/ or Alt+CapsLock → flip the pipeline's mic line (otoji on/off).
    fn toggle_otoji() {
        graph::toggle_mic();
        let on = graph::wants_listen();
        if on && permissions::mic_status() != permissions::Mic::Authorized {
            AUTO_LISTEN.store(true, Ordering::Release);
            unsafe { permissions::ensure_mic_interactive() };
            return;
        }
        apply_pipeline();
        eprintln!(
            "otoji-tray: toggled {} by hotkey",
            if on { "on" } else { "off" }
        );
        unsafe { rebuild_menu() };
    }

    extern "C" fn hotkey_tap_callback(
        _proxy: *mut c_void,
        etype: u32,
        event: *mut c_void,
        _user: *mut c_void,
    ) -> *mut c_void {
        use std::sync::atomic::Ordering::{Relaxed, SeqCst};
        const K_CG_EVENT_KEY_DOWN: u32 = 10;
        const K_CG_EVENT_KEY_UP: u32 = 11;
        const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
        const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFFFFFE;
        const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFFFFFF;
        const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;
        const K_CG_KEYBOARD_EVENT_AUTOREPEAT: u32 = 8;
        const FLAG_MASK_ALTERNATE: u64 = 0x80000; // kCGEventFlagMaskAlternate
        const FLAG_MASK_SECONDARY_FN: u64 = 0x800000;
        const KEYCODE_SLASH: u64 = 44;
        const KEYCODE_CAPS_LOCK: u64 = 57;
        // CapsLockX remaps Caps Lock to F18 (hidutil), so Alt+CapsLock arrives as Alt+F18.
        const KEYCODE_F18: u64 = 79;

        if etype == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
            || etype == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
        {
            let tap = HOTKEY_TAP.load(Relaxed);
            if !tap.is_null() {
                unsafe { CGEventTapEnable(tap, true) };
            }
            return event;
        }
        let keycode =
            unsafe { CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE) } as u64;
        let flags = unsafe { CGEventGetFlags(event) };
        match etype {
            K_CG_EVENT_KEY_DOWN
                if keycode == KEYCODE_SLASH && flags & FLAG_MASK_SECONDARY_FN != 0 =>
            {
                let repeat =
                    unsafe { CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_AUTOREPEAT) };
                if repeat == 0 {
                    TOGGLE_REQUESTED.store(true, SeqCst);
                }
                SLASH_SWALLOWED.store(true, SeqCst);
                std::ptr::null_mut()
            }
            K_CG_EVENT_KEY_UP
                if keycode == KEYCODE_SLASH && SLASH_SWALLOWED.swap(false, SeqCst) =>
            {
                std::ptr::null_mut()
            }
            K_CG_EVENT_KEY_DOWN if keycode == KEYCODE_F18 && flags & FLAG_MASK_ALTERNATE != 0 => {
                let repeat =
                    unsafe { CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_AUTOREPEAT) };
                if repeat == 0 {
                    TOGGLE_REQUESTED.store(true, SeqCst);
                }
                F18_SWALLOWED.store(true, SeqCst);
                std::ptr::null_mut()
            }
            K_CG_EVENT_KEY_UP if keycode == KEYCODE_F18 && F18_SWALLOWED.swap(false, SeqCst) => {
                std::ptr::null_mut()
            }
            K_CG_EVENT_FLAGS_CHANGED => {
                // CapsLock sends one flagsChanged per press (its flag toggles).
                if keycode == KEYCODE_CAPS_LOCK && flags & FLAG_MASK_ALTERNATE != 0 {
                    TOGGLE_REQUESTED.store(true, SeqCst);
                }
                let mask = PTT_FLAG_MASK.load(Relaxed);
                let want_key = PTT_KEYCODE.load(Relaxed);
                if mask != 0 && (want_key == u64::MAX || keycode == want_key) {
                    let held = flags & mask != 0;
                    if held != PTT_HELD.swap(held, SeqCst) {
                        CTL_QUEUE.lock().unwrap().push((
                            if held {
                                otoji::tray_ctl::TrayCmd::PttStart
                            } else {
                                otoji::tray_ctl::TrayCmd::PttEnd
                            },
                            true,
                        ));
                    }
                }
                event
            }
            _ => event,
        }
    }

    /// Install the global hotkey tap on the main run loop. No-op until
    /// Accessibility is granted (poll_permissions() retries every second).
    unsafe fn install_hotkeys() {
        const FLAG_MASK_SECONDARY_FN: u64 = 0x800000; // kCGEventFlagMaskSecondaryFn
        const FLAG_MASK_CONTROL: u64 = 0x40000; // kCGEventFlagMaskControl
        const KEYCODE_FN: u64 = 63;
        const KEYCODE_LEFT_CTRL: u64 = 59;

        if !AXIsProcessTrusted() {
            return;
        }
        if HOTKEY_INSTALLED.swap(true, std::sync::atomic::Ordering::AcqRel) {
            return;
        }
        let choice = otoji::config::load().ptt_hotkey;
        let ptt = match choice.as_str() {
            "fn" => Some((FLAG_MASK_SECONDARY_FN, KEYCODE_FN, "Fn/Globe")),
            "left-ctrl" => Some((FLAG_MASK_CONTROL, KEYCODE_LEFT_CTRL, "left-Ctrl")),
            "off" => None,
            other => {
                eprintln!("otoji-tray: unknown ptt_hotkey {other:?} — hold-to-talk disabled");
                None
            }
        };
        if let Some((mask, keycode, _)) = ptt {
            PTT_FLAG_MASK.store(mask, std::sync::atomic::Ordering::Relaxed);
            PTT_KEYCODE.store(keycode, std::sync::atomic::Ordering::Relaxed);
        }

        const K_CG_HID_EVENT_TAP: u32 = 0;
        const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
        const K_CG_EVENT_TAP_OPTION_DEFAULT: u32 = 0; // active: may swallow Fn+/
        let mask: u64 = (1 << 10) | (1 << 11) | (1 << 12); // keyDown | keyUp | flagsChanged
        let tap = CGEventTapCreate(
            K_CG_HID_EVENT_TAP,
            K_CG_HEAD_INSERT_EVENT_TAP,
            K_CG_EVENT_TAP_OPTION_DEFAULT,
            mask,
            hotkey_tap_callback,
            std::ptr::null_mut(),
        );
        if tap.is_null() {
            eprintln!("otoji-tray: CGEventTapCreate failed — global hotkeys disabled");
            HOTKEY_INSTALLED.store(false, std::sync::atomic::Ordering::Release);
            return;
        }
        let source = CFMachPortCreateRunLoopSource(std::ptr::null_mut(), tap, 0);
        if source.is_null() {
            eprintln!("otoji-tray: run loop source for hotkeys failed");
            return;
        }
        HOTKEY_TAP.store(tap, std::sync::atomic::Ordering::Release);
        CFRunLoopAddSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, true);
        eprintln!("otoji-tray: hotkeys active — Fn+/ or Alt+CapsLock toggles otoji on/off");
        if let Some((_, _, label)) = ptt {
            eprintln!("otoji-tray: hold {label} to talk");
        }
    }

    pub fn run() {
        // CLX 設定が存在する場合、音声設定を otoji config に移行する (初回起動時のみ)。
        // Launched as an app (no terminal): send our stderr to <data>/tray.log
        // so permission / listen problems can be diagnosed afterwards.
        if unsafe { libc::isatty(2) } == 0 {
            let path = otoji::notes::data_dir().join("tray.log");
            let _ = std::fs::create_dir_all(otoji::notes::data_dir());
            if let Ok(f) = std::fs::File::create(&path) {
                use std::os::unix::io::IntoRawFd;
                unsafe { libc::dup2(f.into_raw_fd(), 2) };
            }
        }
        if let Err(e) = start_control_socket() {
            eprintln!(
                "otoji-tray: refusing occupied/ambiguous endpoint {}: {e}",
                super::tray_socket_path().display()
            );
            return;
        }
        if !super::test_mode() {
            maybe_migrate_from_clx();
        }
        // LLM keys for polish/translate: launchd gives the tray no shell env,
        // so read <data>/.env (KEY=value lines) when present.
        if !super::test_mode() {
            let _ = dotenvy::from_path(otoji::notes::data_dir().join(".env"));
        }
        graph::reload();

        unsafe {
            // NSApplication + Accessory activation policy (no Dock icon).
            let nsapp_cls = cls(b"NSApplication\0");
            let app = msg0(nsapp_cls, sel(b"sharedApplication\0"));
            let sel_policy = sel(b"setActivationPolicy:\0");
            let f: extern "C" fn(*mut c_void, *mut c_void, i64) -> bool =
                std::mem::transmute(objc_msgSend as *const ());
            f(app, sel_policy, 1); // NSApplicationActivationPolicyAccessory

            // NSStatusBar item with variable length.
            let bar = msg0(cls(b"NSStatusBar\0"), sel(b"systemStatusBar\0"));
            if bar.is_null() {
                eprintln!("otoji-tray: systemStatusBar nil");
                std::process::exit(1);
            }
            let sel_item = sel(b"statusItemWithLength:\0");
            let item: *mut c_void = {
                let f: extern "C" fn(*mut c_void, *mut c_void, f64) -> *mut c_void =
                    std::mem::transmute(objc_msgSend as *const ());
                f(bar, sel_item, -1.0_f64)
            };
            if item.is_null() {
                eprintln!("otoji-tray: statusItem nil");
                std::process::exit(1);
            }
            msg0(item, sel(b"retain\0"));
            STATUS_ITEM.store(item, Ordering::Release);

            // Initial: SF Symbol "mic" template image, falls back to "音".
            let button = msg0(item, sel(b"button\0"));
            if !button.is_null() {
                if !set_button_mic_image(button, listen_is_running()) {
                    msg1_ptr(button, sel(b"setTitle:\0"), nsstring("音"));
                }
            }

            // Initial menu population.
            rebuild_menu();

            // SIGUSR1 → open settings window (sent by CLX when user clicks "Voice Settings…").
            extern "C" fn sigusr1_handler(_: libc::c_int) {
                OPEN_SETTINGS_FLAG.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            libc::signal(
                libc::SIGUSR1,
                sigusr1_handler as *const () as libc::sighandler_t,
            );

            // 200ms tick: drives both menu refresh (gated on notes mtime
            // change, so cheap when idle) and model-download progress drain
            // (must run on the main thread for WKWebView calls).
            let timer = CFRunLoopTimerCreate(
                std::ptr::null_mut(),
                CFAbsoluteTimeGetCurrent() + 0.1,
                0.1,
                0,
                0,
                refresh_tick,
                std::ptr::null_mut(),
            );
            if !timer.is_null() {
                CFRunLoopAddTimer(CFRunLoopGetMain(), timer, kCFRunLoopCommonModes);
            }

            // Global hotkeys: Fn+/ or Alt+CapsLock on/off, optional hold-to-talk.
            if !super::test_mode() {
                install_hotkeys();
            }
            // The explicit control endpoint was bound before any AppKit setup.

            // Caption overlay + tray-owned listen child. Skipped when another
            // `otoji listen` already holds the mic (e.g. one spawned by CLX).
            overlay::init();
            AUTO_LISTEN.store(
                !super::test_mode() && !std::env::args().any(|a| a == "--no-listen"),
                Ordering::Release,
            );
            // Ask for what otoji needs with native UI (system dialogs / an
            // alert that opens the right Settings pane); poll_permissions()
            // starts listening and the hotkey as soon as access is granted.
            if !super::test_mode() {
                permissions::ensure_mic();
                permissions::prompt_accessibility();
            }
            poll_permissions();

            eprintln!(
                "otoji-tray: installed (pid {}, data {})",
                std::process::id(),
                otoji::notes::data_dir().display()
            );
            // [NSApp finishLaunching] + [NSApp run] — required for AppKit to
            // dispatch NSEvents (including status bar menu clicks). CFRunLoopRun()
            // alone only services CF sources and misses the NSEvent machinery.
            msg0(app, sel(b"finishLaunching\0"));
            msg0(app, sel(b"run\0"));
        }
    }
}
