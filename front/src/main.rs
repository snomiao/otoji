//! The npm package's `otoji` command: a small binary in front of the full one.
//!
//! The full `otoji` binary (src/main.rs) links the speech and audio stack.
//! On Linux it needs glibc 2.34, GCC 12's libstdc++, ALSA and OpenSSL 3; on
//! Windows the Visual C++ runtime. Where one of them is missing, the system
//! refuses to start it before its `main` runs. `otoji node` and `otoji gdoc`
//! are the package's JavaScript and need none of that, only node. So the npm
//! package's `otoji` is this binary: std alone, a static musl binary on
//! Linux, the C runtime linked in on Windows (.cargo/config.toml), so it
//! starts wherever node does. It decides who answers as the full binary does
//! (src/npm.rs, the same file), hands the JavaScript's command lines to
//! cli/otoji-node.mjs (src/js_fallback.rs, the same file), and starts the
//! full binary for everything else: on Linux and macOS in this process's
//! place (exec), on Windows as a child it waits for.
//!
//! The full binary ships beside this one in the platform package, as
//! `bin/otoji-full` (`rustify.extra` in cli/package.json). Where it cannot be
//! started, this binary says what is missing. A full binary the dynamic
//! loader refuses after the exec (a missing `libasound.so.2`, an old glibc)
//! is reported by the loader, not here: those commands need it anyway.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

#[path = "../../src/npm.rs"]
mod npm;

// rustify's hand-back helper, the full binary's file: rustfmt and clippy stay
// off it, as there, and so does the lint for the parts only the full binary
// uses.
#[rustfmt::skip]
#[allow(clippy::all, dead_code)]
#[path = "../../src/js_fallback.rs"]
mod js_fallback;

/// The npm package this binary is the command of.
const PACKAGE: &str = "otoji";

/// The full binary's name in the platform package, without `.exe`.
const FULL: &str = "otoji-full";

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    match npm::route(&args, npm::NATIVE_NAMES) {
        npm::Route::JsCommand => js_fallback::run(npm::JS_ENTRY),
        npm::Route::JsBridge if js_fallback::package_root().is_some() => {
            js_fallback::run(npm::JS_ENTRY)
        }
        // The full binary's own commands; and without a package to hand
        // back to, what the full binary says to the rest.
        _ => start_full(args),
    }
}

/// Starts the full binary with `args` and ends with its exit code.
fn start_full(args: Vec<OsString>) -> ! {
    let exe = own_path();
    let root = js_fallback::package_root();
    let key = platform_key();
    let Some(full) = find_full(exe.as_deref(), root.as_deref(), key.as_deref(), |file| {
        file.is_file()
    }) else {
        eprintln!("{}", not_installed(exe.as_deref(), key.as_deref()));
        std::process::exit(127);
    };
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // It sees the name this command was started by, as it did when it
        // was the command itself.
        let arg0 = std::env::args_os()
            .next()
            .unwrap_or_else(|| OsString::from(PACKAGE));
        let error = Command::new(&full).arg0(arg0).args(&args).exec();
        eprintln!("{}", not_started(&full, &error, full.is_file()));
        std::process::exit(if error.kind() == std::io::ErrorKind::NotFound {
            127
        } else {
            126
        });
    }
    #[cfg(not(unix))]
    {
        #[cfg(windows)]
        stay_alive_on_ctrl_c();
        match Command::new(&full).args(&args).status() {
            Ok(status) => {
                let code = status.code().unwrap_or(1);
                // STATUS_DLL_NOT_FOUND: the loader found no DLL it needs.
                if cfg!(windows) && code as u32 == 0xC000_0135 {
                    // The runtime of the full binary's architecture: an
                    // arm64 build needs the ARM64 one.
                    let arch = if cfg!(target_arch = "aarch64") {
                        "arm64"
                    } else {
                        "x64"
                    };
                    eprintln!(
                        "{PACKAGE}: {} did not start: a DLL it needs is missing, most likely the Microsoft Visual C++ \
                         runtime (VCRUNTIME140.dll): https://aka.ms/vs/17/release/vc_redist.{arch}.exe. \
                         `{PACKAGE} node` and `{PACKAGE} gdoc` work without it.",
                        full.display()
                    );
                }
                std::process::exit(code)
            }
            Err(error) => {
                eprintln!("{}", not_started(&full, &error, full.is_file()));
                std::process::exit(if error.kind() == std::io::ErrorKind::NotFound {
                    127
                } else {
                    126
                });
            }
        }
    }
}

/// This executable's path, links followed where the system does not.
fn own_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    // macOS reports the path the command was started through.
    #[cfg(unix)]
    let exe = std::fs::canonicalize(&exe).unwrap_or(exe);
    Some(exe)
}

/// The rustify platform key of this build (`linux-x64`, `darwin-arm64`,
/// `win32-x64`, …): its platform package is `otoji-<key>`. Android runs the
/// Linux builds, as the npm packages say (`os: ["linux", "android"]`).
fn platform_key() -> Option<String> {
    key_of(std::env::consts::OS, std::env::consts::ARCH)
}

fn key_of(os: &str, arch: &str) -> Option<String> {
    let os = match os {
        "linux" | "android" => "linux",
        "macos" => "darwin",
        "windows" => "win32",
        _ => return None,
    };
    let arch = match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return None,
    };
    Some(format!("{os}-{arch}"))
}

/// Where the full binary is, the first of:
///
/// - beside this executable (`exe`): this one ran from the platform package's
///   `bin/`, or from a directory that holds both builds (CI's);
/// - in the platform package `otoji-<key>` of the npm package at `root`,
///   found as node finds a dependency: in `node_modules` of `root` and of
///   each directory above it (npm nests it in the package, bun and pnpm put
///   it beside it).
fn find_full(
    exe: Option<&Path>,
    root: Option<&Path>,
    key: Option<&str>,
    is_file: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let name = format!("{FULL}{}", std::env::consts::EXE_SUFFIX);
    if let Some(beside) = exe.and_then(Path::parent).map(|dir| dir.join(&name)) {
        if is_file(&beside) {
            return Some(beside);
        }
    }
    let (root, key) = (root?, key?);
    // Node resolves from the package's real path (pnpm links it from
    // elsewhere).
    let root = real(root);
    let platform = format!("{PACKAGE}-{key}");
    root.ancestors()
        .filter(|dir| dir.file_name().is_none_or(|last| last != "node_modules"))
        .map(|dir| {
            dir.join("node_modules")
                .join(&platform)
                .join("bin")
                .join(&name)
        })
        .find(|file| is_file(file))
}

/// `path` with its links resolved, as a path Windows programs take (without
/// the `\\?\` that `canonicalize` puts in front there); `path` itself where
/// it cannot be resolved.
fn real(path: &Path) -> PathBuf {
    let Ok(resolved) = std::fs::canonicalize(path) else {
        return path.to_path_buf();
    };
    if cfg!(windows) {
        let text = resolved.to_string_lossy();
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(local) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(local);
        }
    }
    resolved
}

/// The line for a full binary that is not there.
fn not_installed(exe: Option<&Path>, key: Option<&str>) -> String {
    let beside = exe
        .and_then(Path::parent)
        .map(|dir| format!(" beside {}", dir.display()))
        .unwrap_or_default();
    let package = key
        .map(|key| format!(" or in the {PACKAGE}-{key} package"))
        .unwrap_or_default();
    format!(
        "{PACKAGE}: the native {PACKAGE} binary is not installed: no {FULL}{}{beside}{package}. \
         Reinstall {PACKAGE} with its optional dependencies (npm i -g {PACKAGE}). \
         `{PACKAGE} node` and `{PACKAGE} gdoc` work without it.",
        std::env::consts::EXE_SUFFIX
    )
}

/// The line for a full binary that is there and could not be started.
fn not_started(full: &Path, error: &std::io::Error, exists: bool) -> String {
    let mut line = format!("{PACKAGE}: cannot start {}: {error}", full.display());
    // A file that is there and "not found": the system has no loader for it,
    // which on Linux means a system without glibc (musl, Android).
    if exists
        && error.kind() == std::io::ErrorKind::NotFound
        && cfg!(any(target_os = "linux", target_os = "android"))
    {
        line.push_str(&format!(
            ". The native {PACKAGE} commands need Linux with glibc 2.34 or later; on musl (Alpine) and Android \
             only `{PACKAGE} node` and `{PACKAGE} gdoc` run"
        ));
    }
    line
}

/// As in js_fallback.rs: Ctrl+C reaches every process attached to the
/// console. Without a handler this one would end at once and hand the prompt
/// back while the full binary is still shutting down. A handler is not
/// inherited, so the child still gets the key press.
#[cfg(windows)]
fn stay_alive_on_ctrl_c() {
    extern "system" {
        fn SetConsoleCtrlHandler(
            handler: Option<unsafe extern "system" fn(u32) -> i32>,
            add: i32,
        ) -> i32;
    }
    unsafe extern "system" fn handled(_event: u32) -> i32 {
        1
    }
    unsafe {
        SetConsoleCtrlHandler(Some(handled), 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exe_name() -> String {
        format!("{FULL}{}", std::env::consts::EXE_SUFFIX)
    }

    #[test]
    fn platform_keys_are_rustifys() {
        assert_eq!(key_of("linux", "x86_64").as_deref(), Some("linux-x64"));
        assert_eq!(key_of("android", "aarch64").as_deref(), Some("linux-arm64"));
        assert_eq!(key_of("macos", "aarch64").as_deref(), Some("darwin-arm64"));
        assert_eq!(key_of("macos", "x86_64").as_deref(), Some("darwin-x64"));
        assert_eq!(key_of("windows", "x86_64").as_deref(), Some("win32-x64"));
        assert_eq!(key_of("windows", "aarch64").as_deref(), Some("win32-arm64"));
        assert_eq!(key_of("freebsd", "x86_64"), None);
        assert_eq!(key_of("linux", "riscv64"), None);
        assert!(
            platform_key().is_some(),
            "{} {}",
            std::env::consts::OS,
            std::env::consts::ARCH
        );
    }

    #[test]
    fn the_full_binary_beside_this_one_comes_first() {
        let exe = Path::new("/pkg/node_modules/otoji-linux-x64/bin/otoji");
        let beside = Path::new("/pkg/node_modules/otoji-linux-x64/bin").join(exe_name());
        let found = find_full(
            Some(exe),
            Some(Path::new("/nowhere")),
            Some("linux-x64"),
            |file| file == beside,
        );
        assert_eq!(found, Some(beside));
    }

    #[test]
    fn the_platform_package_is_found_as_node_finds_it() {
        let name = exe_name();
        let layouts = [
            // npm (global and local): nested in the package.
            (
                "/usr/lib/node_modules/otoji",
                "/usr/lib/node_modules/otoji/node_modules/otoji-linux-x64/bin",
            ),
            // bun, npm hoisted: beside it.
            (
                "/home/u/.bun/install/global/node_modules/otoji",
                "/home/u/.bun/install/global/node_modules/otoji-linux-x64/bin",
            ),
            // pnpm: beside it in its own virtual store directory.
            (
                "/s/.pnpm/otoji@1.0.0/node_modules/otoji",
                "/s/.pnpm/otoji@1.0.0/node_modules/otoji-linux-x64/bin",
            ),
        ];
        for (root, bin) in layouts {
            let want = Path::new(bin).join(&name);
            // The launcher's directory holds no full binary.
            let exe = Path::new(root).join("rustify").join("otoji");
            let found = find_full(
                Some(&exe),
                Some(Path::new(root)),
                Some("linux-x64"),
                |file| file == want,
            );
            assert_eq!(found.as_deref(), Some(want.as_path()), "{root}");
        }
    }

    #[test]
    fn no_full_binary_is_none() {
        let exe = Path::new("/x/rustify/otoji");
        assert_eq!(
            find_full(Some(exe), Some(Path::new("/x")), Some("linux-x64"), |_| {
                false
            }),
            None
        );
        assert_eq!(
            find_full(Some(exe), None, Some("linux-x64"), |_| false),
            None
        );
        assert_eq!(find_full(None, None, None, |_| false), None);
    }

    #[test]
    fn a_node_modules_directory_is_not_looked_into_twice() {
        let looked = std::cell::RefCell::new(Vec::new());
        find_full(
            None,
            Some(Path::new("/a/node_modules/otoji")),
            Some("linux-x64"),
            |file| {
                looked.borrow_mut().push(file.to_path_buf());
                false
            },
        );
        let looked = looked.into_inner();
        assert!(
            looked
                .iter()
                .all(|file| !file.to_string_lossy().contains("node_modules/node_modules")),
            "{looked:?}"
        );
        assert_eq!(
            looked
                .first()
                .map(|f| f.starts_with("/a/node_modules/otoji/node_modules/otoji-linux-x64")),
            Some(true)
        );
    }

    #[test]
    fn the_messages_name_what_is_missing() {
        let line = not_installed(Some(Path::new("/x/rustify/otoji")), Some("linux-x64"));
        assert!(line.contains("no otoji-full"), "{line}");
        assert!(line.contains("otoji-linux-x64 package"), "{line}");
        assert!(
            line.contains("`otoji node` and `otoji gdoc` work without it"),
            "{line}"
        );
        let error = std::io::Error::from(std::io::ErrorKind::NotFound);
        let line = not_started(Path::new("/x/otoji-full"), &error, true);
        assert!(
            line.starts_with("otoji: cannot start /x/otoji-full"),
            "{line}"
        );
        if cfg!(target_os = "linux") {
            assert!(line.contains("glibc 2.34"), "{line}");
        }
        assert!(!not_started(Path::new("/x/otoji-full"), &error, false).contains("glibc"));
    }
}
