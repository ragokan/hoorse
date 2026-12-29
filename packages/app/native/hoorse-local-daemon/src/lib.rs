//! What the Mac app needs of the system to run the local daemon while it is open: NSH's `process`
//! module gives a child only NSH's environment and the `fs/promises` capabilities stop at the app's
//! folders, so these live here.
//!
//! - `execFile`: a command with the environment, argv[0], deadline, kill signal and output limit the
//!   caller names (`hoorse daemon start/stop --json`, `launchctl list`, the login shell), as Node's
//!   `child_process.execFile`.
//! - The process's own environment (`hostEnv`) and the account's shell (`userShell`), which the
//!   login shell's environment is resolved from.
//! - Files: the daemon's lock and config.json in its home, and the app's own owner record and
//!   settings in its data folder (written privately).
//! - `pidRunning` (`kill(pid, 0)`), `uptime` (`os.uptime()`), `isExecutable` (`access(X_OK)`),
//!   `systemIdleMs` (the Mac's HID idle time, for the client-activity heartbeat).
//!
//! The TS side (src/features/system/local-daemon/) holds the logic; this is only the system.
//! Headless runs (`nsh test`) get a fake Mac instead (fake.rs): no headless run starts, stops or reads
//! a real daemon, or runs a real shell. A package has no fake (`cfg(hoorse_fakes)`, ../fakes-build.rs).

use std::collections::BTreeMap;
#[cfg(hoorse_fakes)]
use std::sync::Arc;

use nsh_core::prelude::*;

#[cfg(hoorse_fakes)]
mod fake;
/// What a package links in place of fake.rs: no fake is ever installed.
#[cfg(not(hoorse_fakes))]
mod fake {
    use super::{BTreeMap, ExecOptions, ExecResult};

    pub fn installed() -> bool { false }
    pub async fn exec_file(_: &str, _: &[String], _: &ExecOptions) -> ExecResult { unreachable!("no fake is installed") }
    pub fn host_env() -> Option<BTreeMap<String, String>> { None }
    pub fn user_shell() -> Option<Option<String>> { None }
    pub fn uptime() -> Option<f64> { None }
    pub fn pid_running(_: i32) -> Option<bool> { None }
    pub fn is_executable(_: &str) -> Option<bool> { None }
    pub fn read_text_file(_: &str) -> Option<Result<Option<String>, String>> { None }
    pub fn write_text_file(_: &str, _: &str) -> Option<Result<(), String>> { None }
    pub fn rename(_: &str, _: &str) -> Option<Result<(), String>> { None }
    pub fn remove_file(_: &str) -> Option<Result<(), String>> { None }
    pub fn make_dir(_: &str) -> Option<Result<(), String>> { None }
}
mod system;

#[native_module("hoorse-local-daemon")]
fn native(registry: &mut Registry) {
    registry.module::<HoorseLocalDaemon>();
    #[cfg(hoorse_fakes)]
    registry.fake(fake::NAME, Arc::new(fake::FakeMac));
}

/// How `execFile` runs a command (Node's `execFile` options).
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
#[prop(exact)]
pub struct ExecOptions {
    /// The child's whole environment; none: this process's.
    pub env: Option<BTreeMap<String, String>>,
    /// What the child sees as argv[0] (`-tcsh` for a login tcsh); none: the command.
    pub argv0: Option<String>,
    /// Ends the child with `killSignal` after this many milliseconds; none: no deadline.
    pub timeout_ms: Option<f64>,
    /// `"SIGTERM"` (the default) or `"SIGKILL"`.
    pub kill_signal: Option<String>,
    /// Bytes kept of stdout or of stderr; past it the child is ended with `killSignal` (1 MiB).
    pub max_buffer: Option<f64>,
}

/// How a command ran (what Node's `execFile` callback gets).
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ExecResult {
    /// Its stdout, decoded as UTF-8.
    pub stdout: String,
    /// Its stderr, decoded as UTF-8.
    pub stderr: String,
    /// Its exit status; null when a signal ended it or it never started.
    pub exit_code: Option<i32>,
    /// The signal that ended it (`"SIGTERM"`); null otherwise.
    pub signal: Option<String>,
    /// The deadline ended it.
    pub timed_out: bool,
    /// Its output passed `maxBuffer`, which ended it.
    pub max_buffer_exceeded: bool,
    /// It never started: the OS's code (`"ENOENT"`); null when it started.
    pub spawn_error: Option<String>,
}

/// The system the local daemon needs on the Mac: its processes and files (the CLI, launchd, the login
/// shell, the daemon's lock), or a fake Mac in headless runs.
#[module]
pub struct HoorseLocalDaemon;

#[module]
impl HoorseLocalDaemon {
    /// Runs `file` with `args` (no shell) and resolves with how it ran; never rejects.
    pub async fn exec_file(file: String, args: Vec<String>, options: Option<ExecOptions>) -> ExecResult {
        let options = options.unwrap_or_default();
        if fake::installed() {
            return fake::exec_file(&file, &args, &options).await;
        }
        blocking(move || system::exec_file(&file, &args, &options))
            .await
            .unwrap_or_else(|error| ExecResult {
                spawn_error: Some("EIO".into()),
                stderr: format!("the command's thread didn't finish: {error}"),
                ..Default::default()
            })
    }

    /// This process's environment (a Finder-launched app's is launchd's, without the login shell's).
    pub fn host_env() -> BTreeMap<String, String> {
        fake::host_env().unwrap_or_else(system::host_env)
    }

    /// The account's login shell (`os.userInfo().shell`), or null.
    pub fn user_shell() -> Option<String> {
        fake::user_shell().unwrap_or_else(system::user_shell)
    }

    /// Milliseconds since the last system input event (the Mac's HID idle time), or null when
    /// unknown: the client-activity heartbeat's activity signal on the Mac.
    pub fn system_idle_ms() -> Option<f64> {
        if fake::installed() {
            return None;
        }
        system::system_idle_ms()
    }

    /// Seconds since the system booted (`os.uptime()`).
    pub fn uptime() -> f64 {
        fake::uptime().unwrap_or_else(system::uptime)
    }

    /// Whether a process with this pid runs (`kill(pid, 0)` succeeds or is refused with EPERM).
    pub fn pid_running(pid: f64) -> bool {
        if pid.fract() != 0.0 || pid <= 0.0 || pid > i32::MAX as f64 {
            return false;
        }
        fake::pid_running(pid as i32).unwrap_or_else(|| system::pid_running(pid as i32))
    }

    /// The beta CLI next to the app executable, if this is a packaged beta.
    pub fn bundled_beta_cli() -> Option<String> {
        let path = std::env::current_exe().ok()?.with_file_name("hoorse-beta");
        let path = path.to_str()?;
        (!fake::installed() && system::is_executable(path)).then(|| path.to_owned())
    }

    /// Whether `path` is a file this user may execute (`access(path, X_OK)`).
    pub async fn is_executable(path: String) -> bool {
        if let Some(answer) = fake::is_executable(&path) {
            return answer;
        }
        blocking(move || system::is_executable(&path)).await.unwrap_or(false)
    }

    /// The text of the file at `path`, or null when there is none; rejects with `"<CODE>: <message>"`
    /// (`EISDIR`, `EACCES`) otherwise.
    pub async fn read_text_file(path: String) -> Result<Option<String>, String> {
        if let Some(answer) = fake::read_text_file(&path) {
            return answer;
        }
        run(move || system::read_text_file(&path)).await
    }

    /// Writes `text` to `path`, replacing a file there, with the permission bits `mode` (none: the
    /// default); rejects as `readTextFile` does.
    pub async fn write_text_file(path: String, text: String, mode: Option<u32>) -> Result<(), String> {
        if let Some(answer) = fake::write_text_file(&path, &text) {
            return answer;
        }
        run(move || system::write_text_file(&path, &text, mode)).await
    }

    /// Moves the file at `from` to `to`, replacing what is there.
    pub async fn rename(from: String, to: String) -> Result<(), String> {
        if let Some(answer) = fake::rename(&from, &to) {
            return answer;
        }
        run(move || system::rename(&from, &to)).await
    }

    /// Removes the file at `path`; none there is not an error (`rm(path, { force: true })`).
    pub async fn remove_file(path: String) -> Result<(), String> {
        if let Some(answer) = fake::remove_file(&path) {
            return answer;
        }
        run(move || system::remove_file(&path)).await
    }

    /// Creates the folder at `path` and its missing parents (`mkdir(path, { recursive: true })`).
    pub async fn make_dir(path: String) -> Result<(), String> {
        if let Some(answer) = fake::make_dir(&path) {
            return answer;
        }
        run(move || system::make_dir(&path)).await
    }

    /// Whether the system here answers (the Mac), not a fake: false in headless runs.
    pub fn real() -> bool {
        !fake::installed()
    }

    /// The system this module was built for (`"macos"`, …). A headless build on Linux (GitHub's) has the fake
    /// Mac and nothing else, so it answers as the Mac.
    pub fn built_for() -> String {
        if cfg!(all(hoorse_fakes, target_os = "linux")) { "macos" } else { std::env::consts::OS }.into()
    }
}

async fn run<R: Send + 'static>(f: impl FnOnce() -> Result<R, String> + Send + 'static) -> Result<R, String> {
    blocking(f).await.map_err(|error| format!("EIO: the call's thread didn't finish: {error}"))?
}
