//! Which command lines the npm package's JavaScript answers.
//!
//! The npm package `otoji` installs this binary as its `otoji` command,
//! through the rustify pipeline (<https://github.com/snomiao/rustify>). Until
//! then that command was `cli/otoji-node.mjs`. It answers `otoji gdoc …` with
//! the Google Docs bridge, and reads every other command line as
//! `otoji node …`: a room to bridge stdio into, else `$OTOJI_ROOM`, else its
//! usage line. Those command lines still go to it, as they are, before this
//! binary does anything else (load a `.env` file, install signal handlers,
//! start the async runtime): `js_fallback::run` starts the script with the
//! arguments and the environment this process was given.
//!
//! The binary answers a command line itself when its first word is one of
//! its subcommands, an alias of one, `help`, or `-h`, `--help`, `-V` or
//! `--version`. The script read those as a room to bridge into (or, for a
//! flag, printed its usage line): they are what the native binary brings.
//!
//! Without an npm package around it (`cargo install otoji`) the binary
//! answers everything as before, except `otoji node` and `otoji gdoc`, which
//! say that they come with the npm package.

use std::ffi::OsString;

/// The JavaScript of the npm package's `otoji` command, from the package's
/// root (`cli/` in this repository).
pub const JS_ENTRY: &str = "otoji-node.mjs";

/// The commands only the JavaScript has. The binary has no subcommand of
/// these names (a test below holds it to that).
pub const JS_COMMANDS: [&str; 2] = ["node", "gdoc"];

/// The options the binary answers at the top level (clap's).
const NATIVE_FLAGS: [&str; 4] = ["-h", "--help", "-V", "--version"];

/// Who answers a command line.
#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    /// The binary: clap parses the command line.
    Native,
    /// `otoji node …` or `otoji gdoc …`: only the JavaScript has these.
    JsCommand,
    /// Any other command line, which the JavaScript reads as `otoji node`'s:
    /// no arguments, a room, `-d`. Handed back only from an npm install.
    JsBridge,
}

/// Who answers the command line `args` (without the program's name) of a
/// binary whose subcommands are called `native` (names and aliases).
pub fn route(args: &[OsString], native: &[String]) -> Route {
    // No arguments, or a first one that is not UTF-8: the JavaScript's.
    let Some(first) = args.first().and_then(|arg| arg.to_str()) else {
        return Route::JsBridge;
    };
    if JS_COMMANDS.contains(&first) {
        Route::JsCommand
    } else if NATIVE_FLAGS.contains(&first) || native.iter().any(|name| name == first) {
        Route::Native
    } else {
        Route::JsBridge
    }
}

/// The names the command line `command` takes as a subcommand: each
/// subcommand's name and aliases, and `help`.
pub fn native_names(command: &clap::Command) -> Vec<String> {
    let mut names = vec!["help".to_string()];
    for sub in command.get_subcommands() {
        names.push(sub.get_name().to_string());
        names.extend(sub.get_all_aliases().map(str::to_string));
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(args: &[&str]) -> Vec<OsString> {
        args.iter().map(OsString::from).collect()
    }

    fn names() -> Vec<String> {
        ["help", "listen", "l", "ls", "list"]
            .iter()
            .map(|name| name.to_string())
            .collect()
    }

    #[test]
    fn node_and_gdoc_are_the_javascripts() {
        for args in [
            &["node"][..],
            &["node", "my-room", "-d"],
            &["gdoc"],
            &["gdoc", "--port", "8992"],
        ] {
            assert_eq!(route(&words(args), &names()), Route::JsCommand, "{args:?}");
        }
    }

    #[test]
    fn subcommands_aliases_and_top_level_flags_are_native() {
        for args in [
            &["listen"][..],
            &["l", "--plain"],
            &["ls", "-n", "3"],
            &["list"],
            &["help"],
            &["help", "node"],
            &["-h"],
            &["--help"],
            &["-V"],
            &["--version"],
            &["--version", "my-room"],
        ] {
            assert_eq!(route(&words(args), &names()), Route::Native, "{args:?}");
        }
    }

    #[test]
    fn everything_else_is_read_as_a_bridge() {
        for args in [
            &[][..],
            &["my-room"],
            &["otoji.org/blue-otter-7x2k/pipe-ab12"],
            &["-d"],
            &["-d", "node", "my-room"],
            &["--debug", "listen"],
            &["Listen"],
            &["--"],
            &[""],
        ] {
            assert_eq!(route(&words(args), &names()), Route::JsBridge, "{args:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_first_word_that_is_not_utf8_is_read_as_a_bridge() {
        use std::os::unix::ffi::OsStringExt;
        let args = vec![OsString::from_vec(b"list\xff".to_vec())];
        assert_eq!(route(&args, &names()), Route::JsBridge);
    }
}
