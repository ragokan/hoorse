//! The real system (macOS; the other Unixes build too): processes, files, the account.

use std::collections::BTreeMap;
use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::{ExecOptions, ExecResult};

/// Node's `execFile` default.
const DEFAULT_MAX_BUFFER: usize = 1024 * 1024;
/// How long the output's readers may run after the child is gone: a grandchild that kept its pipes
/// (a login shell's background job) must not hold the answer.
const READER_GRACE: Duration = Duration::from_millis(500);
const POLL: Duration = Duration::from_millis(5);

/// The OS's name of an error (`ENOENT`), as Node's `error.code`.
pub fn code_of(error: &io::Error) -> String {
    let name = match error.raw_os_error() {
        Some(1) => "EPERM",
        Some(2) => "ENOENT",
        Some(5) => "EIO",
        Some(7) => "E2BIG",
        Some(8) => "ENOEXEC",
        Some(9) => "EBADF",
        Some(12) => "ENOMEM",
        Some(13) => "EACCES",
        Some(17) => "EEXIST",
        Some(18) => "EXDEV",
        Some(20) => "ENOTDIR",
        Some(21) => "EISDIR",
        Some(22) => "EINVAL",
        Some(24) => "EMFILE",
        Some(28) => "ENOSPC",
        Some(30) => "EROFS",
        Some(35) => "EAGAIN",
        Some(39) | Some(66) => "ENOTEMPTY",
        Some(62) => "ELOOP",
        Some(63) => "ENAMETOOLONG",
        _ => match error.kind() {
            io::ErrorKind::NotFound => "ENOENT",
            io::ErrorKind::PermissionDenied => "EACCES",
            io::ErrorKind::AlreadyExists => "EEXIST",
            _ => "EIO",
        },
    };
    name.into()
}

fn describe(error: io::Error) -> String {
    format!("{}: {error}", code_of(&error))
}

#[cfg(unix)]
mod ffi {
    use std::ffi::{c_char, c_int, c_void};

    pub const SIGKILL: c_int = 9;
    pub const SIGTERM: c_int = 15;
    pub const X_OK: c_int = 1;
    pub const EPERM: i32 = 1;

    /// macOS's `struct passwd` (pwd.h).
    #[cfg(target_os = "macos")]
    #[repr(C)]
    pub struct Passwd {
        pub pw_name: *mut c_char,
        pub pw_passwd: *mut c_char,
        pub pw_uid: u32,
        pub pw_gid: u32,
        pub pw_change: i64,
        pub pw_class: *mut c_char,
        pub pw_gecos: *mut c_char,
        pub pw_dir: *mut c_char,
        pub pw_shell: *mut c_char,
        pub pw_expire: i64,
    }

    /// `struct timeval`.
    #[cfg(target_os = "macos")]
    #[repr(C)]
    #[derive(Default)]
    pub struct Timeval {
        pub tv_sec: i64,
        pub tv_usec: i32,
    }

    unsafe extern "C" {
        pub fn kill(pid: c_int, sig: c_int) -> c_int;
        pub fn access(path: *const c_char, mode: c_int) -> c_int;
        #[cfg(target_os = "macos")]
        pub fn getuid() -> u32;
        #[cfg(target_os = "macos")]
        pub fn getpwuid(uid: u32) -> *mut Passwd;
        #[cfg(target_os = "macos")]
        pub fn sysctlbyname(
            name: *const c_char,
            oldp: *mut c_void,
            oldlenp: *mut usize,
            newp: *mut c_void,
            newlen: usize,
        ) -> c_int;
    }

    /// `CGEventSourceSecondsSinceLastEventType` (CoreGraphics): seconds since the last input
    /// event of the given type on the given event source state.
    #[cfg(target_os = "macos")]
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        pub fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
    }
}

fn signal_name(signal: i32) -> String {
    match signal {
        1 => "SIGHUP".into(),
        2 => "SIGINT".into(),
        3 => "SIGQUIT".into(),
        6 => "SIGABRT".into(),
        9 => "SIGKILL".into(),
        10 => "SIGBUS".into(),
        11 => "SIGSEGV".into(),
        13 => "SIGPIPE".into(),
        14 => "SIGALRM".into(),
        15 => "SIGTERM".into(),
        other => format!("SIG{other}"),
    }
}

/// Collects a pipe up to `max` bytes; past it, raises `over` and keeps draining.
fn reader(mut pipe: impl Read + Send + 'static, max: usize, over: Arc<AtomicBool>) -> (Arc<Mutex<Vec<u8>>>, thread::JoinHandle<()>) {
    let kept = Arc::new(Mutex::new(Vec::new()));
    let sink = kept.clone();
    let handle = thread::spawn(move || {
        let mut chunk = [0u8; 16 * 1024];
        loop {
            match pipe.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut kept = sink.lock().unwrap_or_else(|e| e.into_inner());
                    let room = max.saturating_sub(kept.len());
                    kept.extend_from_slice(&chunk[..n.min(room)]);
                    if n > room {
                        over.store(true, Ordering::SeqCst);
                    }
                }
            }
        }
    });
    (kept, handle)
}

fn finish(handle: thread::JoinHandle<()>, until: Instant) {
    while !handle.is_finished() && Instant::now() < until {
        thread::sleep(POLL);
    }
    if handle.is_finished() {
        let _ = handle.join();
    }
}

#[cfg(unix)]
pub fn exec_file(file: &str, args: &[String], options: &ExecOptions) -> ExecResult {
    use std::os::unix::process::{CommandExt, ExitStatusExt};
    use std::process::{Command, Stdio};

    let mut command = Command::new(file);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(env) = &options.env {
        command.env_clear().envs(env);
    }
    if let Some(argv0) = &options.argv0 {
        command.arg0(argv0);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return ExecResult {
                spawn_error: Some(code_of(&error)),
                stderr: error.to_string(),
                ..Default::default()
            };
        }
    };
    let pid = child.id() as i32;
    let max = options.max_buffer.filter(|m| m.is_finite() && *m >= 0.0).map(|m| m as usize).unwrap_or(DEFAULT_MAX_BUFFER);
    let over = Arc::new(AtomicBool::new(false));
    let (stdout, out_reader) = reader(child.stdout.take().expect("piped stdout"), max, over.clone());
    let (stderr, err_reader) = reader(child.stderr.take().expect("piped stderr"), max, over.clone());
    let kill_signal = match options.kill_signal.as_deref() {
        Some("SIGKILL") => ffi::SIGKILL,
        _ => ffi::SIGTERM,
    };
    let deadline = options
        .timeout_ms
        .filter(|t| t.is_finite() && *t > 0.0)
        .map(|t| Instant::now() + Duration::from_millis(t as u64));
    let mut timed_out = false;
    let mut over_limit = false;
    let mut killed = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {}
            Err(_) => break None,
        }
        if !killed {
            if over.load(Ordering::SeqCst) {
                over_limit = true;
            } else if deadline.is_some_and(|d| Instant::now() >= d) {
                timed_out = true;
            }
            if over_limit || timed_out {
                // SAFETY: a signal to our own child, which has not been reaped yet.
                unsafe { ffi::kill(pid, kill_signal) };
                killed = true;
            }
        }
        thread::sleep(POLL);
    };
    let until = Instant::now() + READER_GRACE;
    finish(out_reader, until);
    finish(err_reader, until);
    let text = |bytes: &Arc<Mutex<Vec<u8>>>| String::from_utf8_lossy(&bytes.lock().unwrap_or_else(|e| e.into_inner())).into_owned();
    ExecResult {
        stdout: text(&stdout),
        stderr: text(&stderr),
        exit_code: status.and_then(|s| s.code()),
        signal: status.and_then(|s| s.signal()).map(signal_name),
        timed_out,
        max_buffer_exceeded: over_limit,
        spawn_error: None,
    }
}

#[cfg(not(unix))]
pub fn exec_file(_file: &str, _args: &[String], _options: &ExecOptions) -> ExecResult {
    ExecResult { spawn_error: Some("ENOSYS".into()), ..Default::default() }
}

pub fn host_env() -> BTreeMap<String, String> {
    std::env::vars_os()
        .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
        .collect()
}

#[cfg(target_os = "macos")]
pub fn user_shell() -> Option<String> {
    // SAFETY: getpwuid's record is read at once, before any other call could reuse it.
    unsafe {
        let record = ffi::getpwuid(ffi::getuid());
        if record.is_null() || (*record).pw_shell.is_null() {
            return None;
        }
        let shell = std::ffi::CStr::from_ptr((*record).pw_shell).to_string_lossy().into_owned();
        (!shell.is_empty()).then_some(shell)
    }
}

#[cfg(not(target_os = "macos"))]
pub fn user_shell() -> Option<String> {
    None
}

#[cfg(target_os = "macos")]
pub fn uptime() -> f64 {
    let mut boot = ffi::Timeval::default();
    let mut size = std::mem::size_of::<ffi::Timeval>();
    // SAFETY: kern.boottime is a struct timeval, and `size` says how much room `boot` has.
    let status = unsafe {
        ffi::sysctlbyname(c"kern.boottime".as_ptr(), (&mut boot as *mut ffi::Timeval).cast(), &mut size, std::ptr::null_mut(), 0)
    };
    if status != 0 {
        return 0.0;
    }
    let booted = boot.tv_sec as f64 + boot.tv_usec as f64 / 1e6;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(booted);
    (now - booted).max(0.0)
}

/// Milliseconds since the last system input event in the combined session, or null where the
/// platform has no such clock: the client-activity heartbeat's activity signal on the Mac.
#[cfg(target_os = "macos")]
pub fn system_idle_ms() -> Option<f64> {
    // kCGEventSourceStateCombinedSessionState (0), kCGAnyInputEventType (u32::MAX).
    // SAFETY: both constants are CoreGraphics' documented values; the call reads no memory.
    let seconds = unsafe { ffi::CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };
    if seconds.is_finite() && seconds >= 0.0 {
        Some(seconds * 1000.0)
    } else {
        None
    }
}

#[cfg(not(target_os = "macos"))]
pub fn system_idle_ms() -> Option<f64> {
    None
}

#[cfg(not(target_os = "macos"))]
pub fn uptime() -> f64 {
    std::fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|text| text.split_whitespace().next()?.parse().ok())
        .unwrap_or(0.0)
}

#[cfg(unix)]
pub fn pid_running(pid: i32) -> bool {
    // SAFETY: signal 0 only checks that the process exists and may be signalled.
    if unsafe { ffi::kill(pid, 0) } == 0 {
        return true;
    }
    io::Error::last_os_error().raw_os_error() == Some(ffi::EPERM)
}

#[cfg(not(unix))]
pub fn pid_running(_pid: i32) -> bool {
    false
}

#[cfg(unix)]
pub fn is_executable(path: &str) -> bool {
    let Ok(path) = std::ffi::CString::new(path) else { return false };
    // SAFETY: a NUL-terminated path.
    unsafe { ffi::access(path.as_ptr(), ffi::X_OK) == 0 }
}

#[cfg(not(unix))]
pub fn is_executable(_path: &str) -> bool {
    false
}

pub fn read_text_file(path: &str) -> Result<Option<String>, String> {
    match std::fs::read(path) {
        Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| "EILSEQ: the file isn't UTF-8".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(describe(error)),
    }
}

pub fn write_text_file(path: &str, text: &str, mode: Option<u32>) -> Result<(), String> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut file = options.open(path).map_err(describe)?;
    file.write_all(text.as_bytes()).map_err(describe)?;
    file.sync_all().map_err(describe)
}

pub fn rename(from: &str, to: &str) -> Result<(), String> {
    std::fs::rename(from, to).map_err(describe)
}

pub fn remove_file(path: &str) -> Result<(), String> {
    let path = Path::new(path);
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(describe(error)),
        Ok(meta) if meta.is_dir() => Err(format!("EISDIR: {} is a directory", path.display())),
        Ok(_) => match std::fs::remove_file(path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other.map_err(describe),
        },
    }
}

pub fn make_dir(path: &str) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(describe)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn opts() -> ExecOptions {
        ExecOptions::default()
    }

    #[test]
    fn runs_with_the_given_environment_and_argv0() {
        let env: BTreeMap<String, String> = [("ONLY".to_string(), "this".to_string())].into();
        let printed = exec_file("/usr/bin/env", &[], &ExecOptions { env: Some(env.clone()), ..opts() });
        assert_eq!(printed.stdout, "ONLY=this\n");
        let out = exec_file("/bin/sh", &["-c".into(), "echo \"$0 $ONLY\"; echo err >&2; exit 3".into()], &ExecOptions {
            env: Some(env),
            argv0: Some("-probe".into()),
            ..opts()
        });
        assert_eq!(out.stdout, "-probe this\n");
        assert_eq!(out.stderr, "err\n");
        assert_eq!(out.exit_code, Some(3));
        assert_eq!(out.signal, None);
        assert!(!out.timed_out);
    }

    #[test]
    fn ends_a_child_at_its_deadline_with_the_kill_signal() {
        let started = Instant::now();
        let out = exec_file("/bin/sleep", &["5".into()], &ExecOptions { timeout_ms: Some(100.0), kill_signal: Some("SIGKILL".into()), ..opts() });
        assert!(out.timed_out);
        assert_eq!(out.exit_code, None);
        assert_eq!(out.signal.as_deref(), Some("SIGKILL"));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn stops_a_child_past_its_output_limit() {
        let out = exec_file("/bin/sh", &["-c".into(), "while :; do echo xxxxxxxxxxxxxxxx; done".into()], &ExecOptions { max_buffer: Some(1000.0), ..opts() });
        assert!(out.max_buffer_exceeded);
        assert_eq!(out.stdout.len(), 1000);
        assert_eq!(out.signal.as_deref(), Some("SIGTERM"));
    }

    #[test]
    fn does_not_wait_for_a_grandchild_holding_the_pipes() {
        let started = Instant::now();
        let out = exec_file("/bin/sh", &["-c".into(), "(sleep 3 &) ; echo done".into()], &opts());
        assert_eq!(out.exit_code, Some(0));
        assert!(out.stdout.starts_with("done"));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn reports_the_signal_that_ended_a_child() {
        let out = exec_file("/bin/sh", &["-c".into(), "kill -KILL $$".into()], &opts());
        assert_eq!(out.exit_code, None);
        assert_eq!(out.signal.as_deref(), Some("SIGKILL"));
        assert!(!out.timed_out);
    }

    /// login-shell-env.ts' command under the real zsh, with a HOME of the test's: the login shell's
    /// environment, NUL-separated between the markers, with .zprofile's PATH, and .zshrc's only with `-i`.
    #[test]
    fn the_login_shell_prints_its_environment_between_the_markers() {
        if !std::path::Path::new("/bin/zsh").exists() {
            return;
        }
        let home = std::env::temp_dir().join(format!("hoorse-local-daemon-zsh-{}", std::process::id()));
        std::fs::create_dir_all(home.join("tools")).unwrap();
        std::fs::write(home.join(".zprofile"), "export PATH=\"$HOME/tools:$PATH\"\n").unwrap();
        std::fs::write(home.join(".zshrc"), "export HOORSE_TEST_ZSHRC_LOADED=1\n").unwrap();
        let home_text = home.to_string_lossy().to_string();
        let mark = "0123456789ab";
        let command = format!("printf '%s' '{mark}'; /usr/bin/env -0; printf '%s' '{mark}'");
        let env: BTreeMap<String, String> = [
            ("HOME", home_text.as_str()),
            ("USER", "hoorse-test"),
            ("SHELL", "/bin/zsh"),
            ("PATH", "/usr/bin:/bin:/usr/sbin:/sbin"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        for (args, zshrc) in [(vec!["-i", "-l", "-c"], true), (vec!["-l", "-c"], false)] {
            let mut argv: Vec<String> = args.iter().map(|a| a.to_string()).collect();
            argv.push(command.clone());
            let out = exec_file("/bin/zsh", &argv, &ExecOptions { env: Some(env.clone()), timeout_ms: Some(15_000.0), ..opts() });
            assert_eq!(out.exit_code, Some(0), "{args:?}: {}", out.stderr);
            let start = out.stdout.find(mark).expect("first marker") + mark.len();
            let end = out.stdout.rfind(mark).expect("last marker");
            let entries: BTreeMap<&str, &str> = out.stdout[start..end]
                .split('\0')
                .filter_map(|entry| entry.split_once('='))
                .collect();
            assert!(entries["PATH"].starts_with(&format!("{home_text}/tools:")), "{args:?}: {}", entries["PATH"]);
            assert_eq!(entries.contains_key("HOORSE_TEST_ZSHRC_LOADED"), zshrc, "{args:?}");
        }
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn reports_a_command_that_cannot_start() {
        let out = exec_file("/nonexistent/hoorse", &[], &opts());
        assert_eq!(out.spawn_error.as_deref(), Some("ENOENT"));
    }

    #[test]
    fn files_and_processes() {
        let dir = std::env::temp_dir().join(format!("hoorse-local-daemon-{}", std::process::id()));
        let dir_text = dir.to_string_lossy().to_string();
        make_dir(&format!("{dir_text}/a/b")).unwrap();
        let file = format!("{dir_text}/a/b/owner.json");
        assert_eq!(read_text_file(&file).unwrap(), None);
        write_text_file(&file, "{}", Some(0o600)).unwrap();
        assert_eq!(read_text_file(&file).unwrap().as_deref(), Some("{}"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        rename(&file, &format!("{file}.moved")).unwrap();
        remove_file(&format!("{file}.moved")).unwrap();
        remove_file(&format!("{file}.moved")).unwrap();
        assert!(read_text_file(&format!("{dir_text}/a")).unwrap_err().starts_with("EISDIR"));
        assert!(remove_file(&format!("{dir_text}/a")).unwrap_err().starts_with("EISDIR"));
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(is_executable("/bin/sh"));
        assert!(!is_executable("/etc/hosts"));
        assert!(pid_running(std::process::id() as i32));
        assert!(pid_running(1), "launchd's pid answers EPERM, which still runs");
        assert!(uptime() > 0.0);
        assert!(host_env().contains_key("PATH"));
    }
}
