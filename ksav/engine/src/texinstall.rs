//! Ksav's own TeX Live: the "Install LaTeX for Ksav" button (`BACKENDS.md` §8,
//! §9 step 7).
//!
//! Nothing downloads without the button. Pressed, it fetches TeX Live's own
//! installer from CTAN, checks it against the checksum CTAN publishes beside
//! it, and runs it with a profile that installs `scheme-basic` into
//! [`tex::home`], then adds [`tex::TL_PACKAGES`] with that TeX's `tlmgr`. TeX
//! Live checks every package it downloads itself, and their signatures when
//! `gpg` is present. Removing is deleting [`tex::home`].
//!
//! No HTTP crate: `curl` does the fetching. It ships with macOS and Windows 10
//! and later, and nearly every Linux has it; where it is missing, the button
//! says so. The installer is a Perl script, and TeX Live brings its own Perl on
//! Windows; elsewhere the system's is used.
//!
//! The install is a job of its own on a thread, minutes long. The service
//! starts it and answers at once; the client asks for its state as often as it
//! likes, and can cancel it.

use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::tex;

/// Where the installer comes from. `mirror.ctan.org` redirects to a mirror
/// near the writer.
pub const MIRROR: &str = "https://mirror.ctan.org/systems/texlive/tlnet";

/// About what the install takes on disk, said before it starts.
pub const SIZE_MB: u32 = 250;

/// The installer's archive on this system.
#[must_use]
pub fn archive() -> &'static str {
    if cfg!(windows) {
        "install-tl.zip"
    } else {
        "install-tl-unx.tar.gz"
    }
}

/// The profile `install-tl` reads: `scheme-basic` into `home`, no docs or
/// sources, nothing touched outside it (no PATH change, no menu entries).
#[must_use]
pub fn profile(home: &Path) -> String {
    let home = tex::safe_home(home.to_path_buf());
    let dir = home.display();
    format!(
        "selected_scheme scheme-basic\n\
         TEXDIR {dir}\n\
         TEXMFLOCAL {dir}/texmf-local\n\
         TEXMFSYSCONFIG {dir}/texmf-config\n\
         TEXMFSYSVAR {dir}/texmf-var\n\
         TEXMFHOME {dir}/texmf-home\n\
         TEXMFCONFIG {dir}/texmf-config\n\
         TEXMFVAR {dir}/texmf-var\n\
         instopt_adjustpath 0\n\
         instopt_adjustrepo 1\n\
         instopt_letter 0\n\
         instopt_portable 1\n\
         instopt_write18_restricted 1\n\
         tlpdbopt_autobackup 0\n\
         tlpdbopt_desktop_integration 0\n\
         tlpdbopt_file_assocs 0\n\
         tlpdbopt_install_docfiles 0\n\
         tlpdbopt_install_srcfiles 0\n\
         tlpdbopt_w32_multi_user 0\n"
    )
}

/// Where an install is.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase", tag = "state")]
pub enum State {
    Idle,
    Running { step: String, log: Vec<String> },
    Done,
    Failed { error: String, log: Vec<String> },
    Cancelled,
}

struct Job {
    state: State,
    cancel: Arc<AtomicBool>,
}

static JOB: Mutex<Option<Job>> = Mutex::new(None);

/// The install's state now.
#[must_use]
pub fn state() -> State {
    JOB.lock()
        .ok()
        .and_then(|j| j.as_ref().map(|j| j.state.clone()))
        .unwrap_or(State::Idle)
}

/// Start an install on a thread of its own, unless one is running. The
/// answer is the state right after starting.
pub fn start() -> State {
    let Some(home) = tex::home() else {
        return State::Failed {
            error: "no data folder to install into".into(),
            log: vec![],
        };
    };
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let Ok(mut job) = JOB.lock() else {
            return State::Idle;
        };
        if let Some(Job {
            state: State::Running { .. },
            ..
        }) = job.as_ref()
        {
            return state_of(&job);
        }
        *job = Some(Job {
            state: State::Running {
                step: "starting".into(),
                log: vec![],
            },
            cancel: cancel.clone(),
        });
    }
    std::thread::spawn(move || {
        let end = match run(&home, &cancel) {
            Ok(()) => State::Done,
            Err(_) if cancel.load(Ordering::Relaxed) => {
                let _ = std::fs::remove_dir_all(&home);
                State::Cancelled
            }
            Err(error) => State::Failed {
                error,
                log: log_now(),
            },
        };
        if let Ok(mut job) = JOB.lock() {
            if let Some(j) = job.as_mut() {
                j.state = end;
            }
        }
    });
    state()
}

fn state_of(job: &Option<Job>) -> State {
    job.as_ref().map_or(State::Idle, |j| j.state.clone())
}

/// Cancel a running install. What it had put down is removed.
pub fn cancel() {
    if let Ok(job) = JOB.lock() {
        if let Some(j) = job.as_ref() {
            j.cancel.store(true, Ordering::Relaxed);
        }
    }
}

/// Remove Ksav's own TeX Live. Refused while an install runs.
pub fn remove() -> Result<(), String> {
    if matches!(state(), State::Running { .. }) {
        return Err("an install is running; cancel it first".into());
    }
    let home = tex::home().ok_or("no data folder")?;
    if home.exists() {
        std::fs::remove_dir_all(&home).map_err(|e| format!("{}: {e}", home.display()))?;
    }
    if let Ok(mut job) = JOB.lock() {
        *job = None;
    }
    Ok(())
}

fn log_now() -> Vec<String> {
    match state() {
        State::Running { log, .. } | State::Failed { log, .. } => log,
        _ => vec![],
    }
}

/// The most log lines kept: the client shows the tail.
const LOG_LINES: usize = 200;

fn step(name: &str) {
    if let Ok(mut job) = JOB.lock() {
        if let Some(Job {
            state: State::Running { step, .. },
            ..
        }) = job.as_mut()
        {
            name.clone_into(step);
        }
    }
}

fn line(text: String) {
    if let Ok(mut job) = JOB.lock() {
        if let Some(Job {
            state: State::Running { log, .. },
            ..
        }) = job.as_mut()
        {
            log.push(text);
            if log.len() > LOG_LINES {
                log.drain(..log.len() - LOG_LINES);
            }
        }
    }
}

fn run(home: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let work = home.with_file_name("tex-installer");
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(|e| format!("{}: {e}", work.display()))?;
    let result = install(home, &work, cancel);
    let _ = std::fs::remove_dir_all(&work);
    result
}

/// The curl argv for one download from the mirror.
///
/// Both the installer and its checksum are fetched through this. `--location`
/// follows `mirror.ctan.org` to a mirror near the writer, and curl's default
/// allows a redirect to plain HTTP; `--proto-redir =https` is what stops an
/// executable download from landing on an unencrypted mirror.
#[must_use]
pub fn curl_args(url: &str, local: &Path) -> Vec<std::ffi::OsString> {
    let mut args: Vec<std::ffi::OsString> = [
        "--fail",
        "--location",
        "--silent",
        "--show-error",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "-o",
    ]
    .into_iter()
    .map(std::ffi::OsString::from)
    .collect();
    args.push(local.as_os_str().to_os_string());
    args.push(url.into());
    args
}

fn install(home: &Path, work: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let archive = archive();
    step("downloading the TeX Live installer");
    let url = format!("{MIRROR}/{archive}");
    let local = work.join(archive);
    exec(Command::new("curl").args(curl_args(&url, &local)), cancel)?;
    exec(
        Command::new("curl").args(curl_args(&format!("{url}.sha512"), &work.join("sum"))),
        cancel,
    )?;

    step("checking the installer");
    let sum = std::fs::read_to_string(work.join("sum")).map_err(|e| e.to_string())?;
    let want = sum
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .to_lowercase();
    let bytes = std::fs::read(&local).map_err(|e| e.to_string())?;
    let got = sha512_hex(&bytes);
    if want != got {
        return Err(format!(
            "the installer's checksum is {got}, and CTAN says {want}; nothing was installed"
        ));
    }

    step("unpacking the installer");
    if cfg!(windows) {
        exec(
            Command::new("tar").arg("-xf").arg(&local).current_dir(work),
            cancel,
        )?;
    } else {
        exec(
            Command::new("tar")
                .arg("-xzf")
                .arg(&local)
                .current_dir(work),
            cancel,
        )?;
    }
    let dir = std::fs::read_dir(work)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .find(|p| {
            p.is_dir()
                && p.file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with("install-tl-"))
        })
        .ok_or("the installer archive held no install-tl directory")?;

    step("installing TeX Live (scheme-basic)");
    let profile_path = work.join("ksav.profile");
    std::fs::write(&profile_path, profile(home)).map_err(|e| e.to_string())?;
    let mut installer = if cfg!(windows) {
        let mut c = Command::new(dir.join("install-tl-windows.bat"));
        c.arg("-no-gui");
        c
    } else {
        let mut c = Command::new("perl");
        c.arg(dir.join("install-tl"));
        c
    };
    exec(
        installer
            .arg("-profile")
            .arg(&profile_path)
            .args(["-repository", MIRROR]),
        cancel,
    )?;

    step("installing the packages Ksav uses");
    let lualatex = tex::own_lualatex().ok_or("TeX Live installed no lualatex")?;
    let tlmgr = lualatex.with_file_name(if cfg!(windows) { "tlmgr.bat" } else { "tlmgr" });
    exec(
        Command::new(&tlmgr).arg("install").args(tex::TL_PACKAGES),
        cancel,
    )?;

    step("checking the install");
    let found = tex::detect().ok_or("no lualatex after installing")?;
    if !found.missing.is_empty() {
        return Err(format!(
            "TeX Live installed, but it lacks {}",
            found.missing.join(", ")
        ));
    }
    Ok(())
}

/// Run a command to its end, its output into the log, killing it if the
/// install is cancelled.
fn exec(command: &mut Command, cancel: &AtomicBool) -> Result<(), String> {
    let shown = format!("{command:?}");
    line(format!("$ {shown}"));
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!(
                "{} is not on this machine, and the install needs it",
                command.get_program().to_string_lossy()
            ),
            _ => format!("{shown}: {e}"),
        })?;
    let out = child.stdout.take();
    let err = child.stderr.take();
    let readers = [
        out.map(|o| std::thread::spawn(move || pump(o))),
        err.map(|e| std::thread::spawn(move || pump(e))),
    ];
    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("cancelled".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
            Err(e) => return Err(e.to_string()),
        }
    };
    for r in readers.into_iter().flatten() {
        let _ = r.join();
    }
    if status.success() {
        Ok(())
    } else {
        Err(format!("{shown} stopped ({status})"))
    }
}

fn pump(stream: impl std::io::Read) {
    for l in BufReader::new(stream).lines().map_while(Result::ok) {
        line(l);
    }
}

fn sha512_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha512};
    Sha512::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `{"do": "status" | "install" | "cancel" | "remove"}` → what TeX there is,
/// whose, what it lacks and the command that adds it, and the install's
/// state.
pub fn tex_request(body: &str) -> Result<serde_json::Value, String> {
    let v: serde_json::Value = if body.trim().is_empty() {
        serde_json::json!({})
    } else {
        serde_json::from_str(body).map_err(|e| format!("bad request: {e}"))?
    };
    match v.get("do").and_then(|d| d.as_str()).unwrap_or("status") {
        "status" => {}
        "install" => {
            start();
        }
        "cancel" => cancel(),
        "remove" => remove()?,
        other => return Err(format!("unknown tex action {other:?}")),
    }
    Ok(status())
}

/// The answer every action ends with.
#[must_use]
pub fn status() -> serde_json::Value {
    let found = tex::detect();
    serde_json::json!({
        "found": found.as_ref().map(|i| i.lualatex.display().to_string()),
        "source": found.as_ref().map(|i| format!("{:?}", i.source).to_lowercase()),
        "missing": found.as_ref().map(|i| i.missing.clone()).unwrap_or_default(),
        "fix": found.as_ref().and_then(tex::Install::fix),
        "home": tex::home().map(|h| h.display().to_string()),
        "own": tex::own_lualatex().is_some(),
        "size_mb": SIZE_MB,
        "source_url": MIRROR,
        "install": state(),
    })
}
