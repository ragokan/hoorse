//! The Mac of headless runs (`nsh test`): the fake `"hoorse-local-daemon"` ([`nsh_core::fake`]). Only
//! the headless driver installs it, before the app starts; from then on no call of this module
//! reaches the system. Files live in memory, and `execFile` answers as the commands would:
//!
//! - `<…>/hoorse daemon start --home H … --json` starts a pretend daemon (pid 4242, then 4243, …)
//!   and writes its lock to `H/hoorse.pid`, or answers `already_running` for one that runs there.
//! - `<…>/hoorse daemon stop --home H --expected-pid P --expected-started-at S … --json` stops it
//!   only when P and S are the lock's (`stopped`), and answers `not_owned` otherwise.
//! - `launchctl list <label>` prints `"PID" = n;` while `setServicePid` names one.
//! - A shell (`zsh`, `bash`, …) given the login-shell command prints its environment between the
//!   command's markers: the host environment with the login shell's PATH.
//!
//! A test drives it with `app.fake("hoorse-local-daemon", method, args)`:
//!
//! | method | args | does |
//! |---|---|---|
//! | `calls` | | the commands run: `{ file, args, argv0, path, hoorseHome }` (`path`: the child's PATH) |
//! | `clearCalls` | | forgets the commands run so far |
//! | `files` | | the files: `{ "<path>": text }` |
//! | `writeFile` / `removeFile` | `[path, text]` / `[path]` | changes a file |
//! | `runDaemon` | `[{ home, pid?, startedAt?, listen?, serverId? }]` | a daemon another launcher started; its pid |
//! | `exitDaemon` | `[pid]` | the process ends, leaving its lock behind |
//! | `running` | | the pids that run |
//! | `setServicePid` | `[pid \| null]` | what launchd runs for the agent |
//! | `setStartFailure` | `[message \| null]` | `daemon start` fails with it |
//! | `setBinaries` | `[paths \| null]` | the executables there are (null: any `…/.local/bin/hoorse`) |
//! | `setLoginEnv` | `[env]` | what the login shell prints |
//! | `setCliDelay` | `[ms]` | each `hoorse` call takes this long |
//! | `persist` | | the next app started keeps this Mac (files, daemons, settings), as a relaunch would |
//! | `reset` | | a new Mac, as the driver's install gives one |
//!
//! The driver installs the fake for each app it starts once the earlier ones are gone (nsh-core
//! `Fake::install`), but an app a test starts right after disposing another shares the earlier one's
//! Mac without one. So a relaunch keeps the Mac either way with `persist`, tells its own commands
//! apart with `clearCalls`, and a test that relaunched ends with `reset`, so the next test's app
//! starts on a new Mac whichever happens.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use nsh_core::{JsonValue, fake::Fake, prelude::timer};

use crate::{ExecOptions, ExecResult};

/// The name tests call the fake by.
pub const NAME: &str = "hoorse-local-daemon";
/// The pid of the first pretend daemon.
const FIRST_PID: i64 = 4242;
/// The fake Mac has been up for a day.
const UPTIME_S: f64 = 86_400.0;
const HOST_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
const LOGIN_PATH: &str = "/Users/fake/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin";

struct Daemon {
    pid: i64,
    started_at: String,
    listen: String,
    server_id: String,
}

struct Mac {
    files: BTreeMap<String, String>,
    /// The daemon running in each home, by home.
    daemons: BTreeMap<String, Daemon>,
    running: BTreeSet<i64>,
    next_pid: i64,
    calls: Vec<JsonValue>,
    service_pid: Option<i64>,
    start_failure: Option<String>,
    binaries: Option<Vec<String>>,
    host_env: BTreeMap<String, String>,
    login_env: BTreeMap<String, String>,
    cli_delay_ms: u64,
    persist: bool,
}

impl Mac {
    fn new() -> Self {
        let host_env: BTreeMap<String, String> = [
            ("HOME", "/Users/fake"),
            ("LOGNAME", "fake"),
            ("PATH", HOST_PATH),
            ("SHELL", "/bin/zsh"),
            ("USER", "fake"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        let mut login_env = host_env.clone();
        login_env.insert("PATH".into(), LOGIN_PATH.into());
        Mac {
            files: BTreeMap::new(),
            daemons: BTreeMap::new(),
            running: BTreeSet::new(),
            next_pid: FIRST_PID,
            calls: Vec::new(),
            service_pid: None,
            start_failure: None,
            binaries: None,
            host_env,
            login_env,
            cli_delay_ms: 0,
            persist: false,
        }
    }

    fn lock_path(home: &str) -> String {
        format!("{}/hoorse.pid", home.trim_end_matches('/'))
    }

    fn write_lock(&mut self, home: &str) {
        let Some(daemon) = self.daemons.get(home) else { return };
        let lock = object([
            ("pid", JsonValue::from(daemon.pid)),
            ("startedAt", JsonValue::from(daemon.started_at.clone())),
            ("hostname", JsonValue::from("fake-mac")),
            ("uid", JsonValue::from(501)),
            ("listen", JsonValue::from(daemon.listen.clone())),
            ("serverId", JsonValue::from(daemon.server_id.clone())),
        ]);
        self.files.insert(Self::lock_path(home), lock.to_string());
    }

    /// The daemon of `home` while its process runs.
    fn live_daemon(&self, home: &str) -> Option<&Daemon> {
        self.daemons.get(home).filter(|d| self.running.contains(&d.pid))
    }

    fn start(&mut self, home: &str, listen: Option<String>, server_id: Option<String>, pid: Option<i64>, started_at: Option<String>) -> i64 {
        let pid = pid.unwrap_or_else(|| {
            let pid = self.next_pid;
            self.next_pid += 1;
            pid
        });
        self.daemons.insert(
            home.to_string(),
            Daemon {
                pid,
                started_at: started_at.unwrap_or_else(iso_now),
                listen: listen.unwrap_or_else(|| "127.0.0.1:3737".into()),
                server_id: server_id.unwrap_or_else(|| "srv_fake_local".into()),
            },
        );
        self.running.insert(pid);
        self.write_lock(home);
        pid
    }
}

/// `None` until the headless driver installs the fake.
static MAC: OnceLock<Mutex<Option<Mac>>> = OnceLock::new();

fn mac() -> MutexGuard<'static, Option<Mac>> {
    MAC.get_or_init(Default::default).lock().unwrap_or_else(|error| error.into_inner())
}

fn with<R>(f: impl FnOnce(&mut Mac) -> R) -> Option<R> {
    mac().as_mut().map(f)
}

pub fn installed() -> bool {
    mac().is_some()
}

fn object<const N: usize>(fields: [(&str, JsonValue); N]) -> JsonValue {
    JsonValue::Object(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// Now as JS's `toISOString()` writes it.
fn iso_now() -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let millis = now.as_millis() as i64;
    let (days, ms) = (millis.div_euclid(86_400_000), millis.rem_euclid(86_400_000));
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

fn base_name(file: &str) -> &str {
    file.rsplit('/').next().unwrap_or(file)
}

fn option<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).map(String::as_str)
}

fn exited(code: i32, stdout: String, stderr: String) -> ExecResult {
    ExecResult { stdout, stderr, exit_code: Some(code), ..Default::default() }
}

fn cli_error(code: &str, message: &str) -> ExecResult {
    let error = object([("error", object([("code", JsonValue::from(code)), ("message", JsonValue::from(message))]))]);
    exited(1, String::new(), format!("{error}\n"))
}

/// The 12 hex digits between quotes the login-shell command uses as its marker.
fn marker_of(command: &str) -> Option<&str> {
    let bytes = command.as_bytes();
    (0..bytes.len().saturating_sub(13)).find_map(|i| {
        let quoted = bytes[i] == b'\'' || bytes[i] == b'"';
        let digits = bytes.get(i + 1..i + 13)?;
        let closed = bytes.get(i + 13).is_some_and(|c| *c == bytes[i]);
        (quoted && closed && digits.iter().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())).then(|| &command[i + 1..i + 13])
    })
}

fn run_cli(mac: &mut Mac, args: &[String]) -> ExecResult {
    let words: Vec<&str> = args.iter().take(2).map(String::as_str).collect();
    let Some(home) = option(args, "--home").map(|h| h.trim_end_matches('/').to_string()) else {
        return cli_error("INVALID_OPTIONS", "--home is required here");
    };
    match words.as_slice() {
        ["daemon", "start"] => {
            if let Some(daemon) = mac.live_daemon(&home) {
                let out = object([
                    ("action", JsonValue::from("already_running")),
                    ("home", JsonValue::from(home.clone())),
                    ("pid", JsonValue::from(daemon.pid)),
                    ("listen", JsonValue::from(daemon.listen.clone())),
                    ("logPath", JsonValue::from(format!("{home}/daemon.log"))),
                ]);
                return exited(0, format!("{out}\n"), String::new());
            }
            if let Some(message) = mac.start_failure.clone() {
                return cli_error("DAEMON_START_FAILED", &message);
            }
            let pid = mac.start(&home, None, None, None, None);
            let listen = mac.daemons[&home].listen.clone();
            let out = object([
                ("action", JsonValue::from("started")),
                ("home", JsonValue::from(home.clone())),
                ("pid", JsonValue::from(pid)),
                ("listen", JsonValue::from(listen)),
                ("logPath", JsonValue::from(format!("{home}/daemon.log"))),
            ]);
            exited(0, format!("{out}\n"), String::new())
        }
        ["daemon", "stop"] => {
            let expected_pid = option(args, "--expected-pid").and_then(|p| p.parse::<i64>().ok());
            let expected_started = option(args, "--expected-started-at");
            let Some(daemon) = mac.live_daemon(&home) else {
                let out = object([("action", JsonValue::from("not_running")), ("home", JsonValue::from(home))]);
                return exited(0, format!("{out}\n"), String::new());
            };
            let pid = daemon.pid;
            let guarded = expected_pid.is_some() || expected_started.is_some();
            if guarded && (expected_pid != Some(pid) || expected_started != Some(daemon.started_at.as_str())) {
                let out = object([("action", JsonValue::from("not_owned")), ("home", JsonValue::from(home))]);
                return exited(0, format!("{out}\n"), String::new());
            }
            mac.running.remove(&pid);
            mac.daemons.remove(&home);
            mac.files.remove(&Mac::lock_path(&home));
            let out = object([
                ("action", JsonValue::from("stopped")),
                ("home", JsonValue::from(home)),
                ("pid", JsonValue::from(pid)),
            ]);
            exited(0, format!("{out}\n"), String::new())
        }
        _ => cli_error("UNKNOWN_COMMAND", &format!("the fake hoorse has no `{}`", words.join(" "))),
    }
}

fn answer(mac: &mut Mac, file: &str, args: &[String]) -> ExecResult {
    let name = base_name(file);
    if name == "launchctl" {
        return match (args.first().map(String::as_str), mac.service_pid) {
            (Some("list"), Some(pid)) => exited(
                0,
                format!(
                    "{{\n\t\"Label\" = \"{}\";\n\t\"LastExitStatus\" = 0;\n\t\"PID\" = {pid};\n\t\"Program\" = \"/bin/bash\";\n}};\n",
                    args.get(1).map(String::as_str).unwrap_or("")
                ),
                String::new(),
            ),
            _ => exited(113, String::new(), "Could not find service in domain for port\n".into()),
        };
    }
    if name.starts_with("hoorse") {
        let known = match &mac.binaries {
            Some(paths) => paths.iter().any(|p| p == file),
            None => file.ends_with("/.local/bin/hoorse"),
        };
        if !known {
            return ExecResult { spawn_error: Some("ENOENT".into()), stderr: format!("spawn {file} ENOENT"), ..Default::default() };
        }
        return run_cli(mac, args);
    }
    if ["zsh", "bash", "sh", "dash", "ksh", "fish", "tcsh", "csh", "nu", "xonsh"].contains(&name) {
        let command = args.last().map(String::as_str).unwrap_or("");
        let Some(marker) = marker_of(command) else {
            return exited(0, "no marker\n".into(), String::new());
        };
        let env: Vec<String> = mac.login_env.iter().map(|(k, v)| format!("{k}={v}")).collect();
        return exited(0, format!("{marker}{}\0{marker}", env.join("\0")), String::new());
    }
    ExecResult { spawn_error: Some("ENOENT".into()), stderr: format!("spawn {file} ENOENT"), ..Default::default() }
}

pub async fn exec_file(file: &str, args: &[String], options: &ExecOptions) -> ExecResult {
    let delay = with(|mac| {
        let env = options.env.as_ref();
        mac.calls.push(object([
            ("file", JsonValue::from(file)),
            ("args", JsonValue::Array(args.iter().cloned().map(JsonValue::from).collect())),
            ("argv0", options.argv0.clone().map(JsonValue::from).unwrap_or(JsonValue::Null)),
            ("path", env.and_then(|e| e.get("PATH")).cloned().map(JsonValue::from).unwrap_or(JsonValue::Null)),
            ("hoorseHome", env.and_then(|e| e.get("HOORSE_HOME")).cloned().map(JsonValue::from).unwrap_or(JsonValue::Null)),
        ]));
        if base_name(file).starts_with("hoorse") { mac.cli_delay_ms } else { 0 }
    })
    .unwrap_or(0);
    if delay > 0 {
        timer(Duration::from_millis(delay)).await;
    }
    with(|mac| answer(mac, file, args)).unwrap_or_default()
}

pub fn host_env() -> Option<BTreeMap<String, String>> {
    with(|mac| mac.host_env.clone())
}

pub fn user_shell() -> Option<Option<String>> {
    with(|_| Some("/bin/zsh".to_string()))
}

pub fn uptime() -> Option<f64> {
    with(|_| UPTIME_S)
}

pub fn pid_running(pid: i32) -> Option<bool> {
    with(|mac| mac.running.contains(&i64::from(pid)))
}

pub fn is_executable(path: &str) -> Option<bool> {
    with(|mac| match &mac.binaries {
        Some(paths) => paths.iter().any(|p| p == path),
        None => path.ends_with("/.local/bin/hoorse"),
    })
}

pub fn read_text_file(path: &str) -> Option<Result<Option<String>, String>> {
    with(|mac| Ok(mac.files.get(path).cloned()))
}

pub fn write_text_file(path: &str, text: &str) -> Option<Result<(), String>> {
    with(|mac| {
        mac.files.insert(path.to_string(), text.to_string());
        Ok(())
    })
}

pub fn rename(from: &str, to: &str) -> Option<Result<(), String>> {
    with(|mac| match mac.files.remove(from) {
        Some(text) => {
            mac.files.insert(to.to_string(), text);
            Ok(())
        }
        None => Err(format!("ENOENT: no such file {from}")),
    })
}

pub fn remove_file(path: &str) -> Option<Result<(), String>> {
    with(|mac| {
        mac.files.remove(path);
        Ok(())
    })
}

pub fn make_dir(_path: &str) -> Option<Result<(), String>> {
    with(|_| Ok(()))
}

fn string_map(value: Option<&JsonValue>) -> Result<BTreeMap<String, String>, String> {
    let Some(JsonValue::Object(fields)) = value else { return Err("an object of strings".into()) };
    fields
        .iter()
        .map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())).ok_or_else(|| format!("{k}: a string")))
        .collect()
}

/// The fake the headless driver installs.
pub struct FakeMac;

impl Fake for FakeMac {
    fn install(&self) {
        let mut mac = mac();
        match mac.as_mut() {
            // A relaunch on the same Mac: what an earlier app left stays, its commands go.
            Some(kept) if kept.persist => {
                kept.persist = false;
                kept.calls.clear();
            }
            _ => *mac = Some(Mac::new()),
        }
    }

    fn call(&self, method: &str, args: &[JsonValue]) -> Result<JsonValue, String> {
        let arg = |i: usize| args.get(i);
        let text = |i: usize| arg(i).and_then(JsonValue::as_str).map(str::to_string);
        with(|mac| match method {
            "calls" => Ok(JsonValue::Array(mac.calls.clone())),
            "clearCalls" => {
                mac.calls.clear();
                Ok(JsonValue::Null)
            }
            "files" => Ok(JsonValue::Object(mac.files.iter().map(|(k, v)| (k.clone(), JsonValue::from(v.clone()))).collect())),
            "writeFile" => {
                let (Some(path), Some(content)) = (text(0), text(1)) else { return Err("writeFile takes [path, text]".into()) };
                mac.files.insert(path, content);
                Ok(JsonValue::Null)
            }
            "removeFile" => {
                let Some(path) = text(0) else { return Err("removeFile takes [path]".into()) };
                mac.files.remove(&path);
                Ok(JsonValue::Null)
            }
            "runDaemon" => {
                let Some(JsonValue::Object(o)) = arg(0) else { return Err("runDaemon takes [{ home, pid?, startedAt?, listen?, serverId? }]".into()) };
                let Some(home) = o.get("home").and_then(JsonValue::as_str) else { return Err("runDaemon needs a home".into()) };
                let field = |k: &str| o.get(k).and_then(JsonValue::as_str).map(str::to_string);
                let pid = mac.start(
                    home.trim_end_matches('/'),
                    field("listen"),
                    field("serverId"),
                    o.get("pid").and_then(JsonValue::as_i64),
                    field("startedAt"),
                );
                Ok(JsonValue::from(pid))
            }
            "exitDaemon" => {
                let Some(pid) = arg(0).and_then(JsonValue::as_i64) else { return Err("exitDaemon takes [pid]".into()) };
                mac.running.remove(&pid);
                Ok(JsonValue::Null)
            }
            "running" => Ok(JsonValue::Array(mac.running.iter().map(|p| JsonValue::from(*p)).collect())),
            "setServicePid" => {
                mac.service_pid = arg(0).and_then(JsonValue::as_i64);
                Ok(JsonValue::Null)
            }
            "setStartFailure" => {
                mac.start_failure = text(0);
                Ok(JsonValue::Null)
            }
            "setBinaries" => {
                mac.binaries = match arg(0) {
                    Some(JsonValue::Array(items)) => Some(items.iter().filter_map(JsonValue::as_str).map(str::to_string).collect()),
                    _ => None,
                };
                Ok(JsonValue::Null)
            }
            "setLoginEnv" => {
                mac.login_env = string_map(arg(0))?;
                Ok(JsonValue::Null)
            }
            "setCliDelay" => {
                mac.cli_delay_ms = arg(0).and_then(JsonValue::as_u64).unwrap_or(0);
                Ok(JsonValue::Null)
            }
            "persist" => {
                mac.persist = true;
                Ok(JsonValue::Null)
            }
            "reset" => {
                *mac = Mac::new();
                Ok(JsonValue::Null)
            }
            _ => Err(format!(
                "the fake {NAME} has no method `{method}` (it has calls, clearCalls, files, writeFile, removeFile, runDaemon, exitDaemon, running, setServicePid, setStartFailure, setBinaries, setLoginEnv, setCliDelay, persist, reset)"
            )),
        })
        .unwrap_or_else(|| Err(format!("the fake {NAME} isn't installed")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_marker() {
        assert_eq!(marker_of("printf '%s' '0123456789ab'; '/usr/bin/env' -0; printf '%s' '0123456789ab'"), Some("0123456789ab"));
        assert_eq!(marker_of("no marker here"), None);
    }

    #[test]
    fn writes_iso_times() {
        let now = iso_now();
        assert_eq!(now.len(), 24);
        assert!(now.ends_with('Z'));
    }
}
