//! Ksav's own TeX Live: the "Install LaTeX for Ksav" button (`BACKENDS.md` §8,
//! §9 step 7).
//!
//! Nothing downloads without the button. Pressed, it fetches TeX Live's own
//! installer from the **pinned, frozen** release ([`TL_RELEASE`]), checks it
//! against the sha512 written in this file ([`ARCHIVE_SHA512_UNX`], never one
//! fetched beside the file), and runs it with a profile that installs
//! `scheme-basic` into [`tex::home`], then adds [`tex::TL_PACKAGES`] with that
//! TeX's `tlmgr`. TeX Live checks every package it downloads itself, and their
//! signatures when `gpg` is present. Removing is deleting [`tex::home`].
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

/// The TeX Live release this installs from.
///
/// **Pinned, not rolling.** `mirror.ctan.org/systems/texlive/tlnet` serves
/// whatever TeX Live is current this month, so the same code installed
/// different bytes next month and nothing said so. A released TeX Live's
/// `tlnet-final` directory is frozen and kept: the installer, and the packages
/// `tlmgr` then fetches from it, stay the ones of this release.
///
/// # Bumping the pin, once a year
///
/// Take the newest frozen release from <https://tug.org/historic/> (the
/// historic archive, e.g. `https://ftp.math.utah.edu/pub/tex/historic/`, holds
/// it at `systems/texlive/<year>/tlnet-final`). Set [`TL_RELEASE`] and
/// [`MIRROR`] to it, then fill in both digests below from the `.sha512` files
/// the release publishes beside the two archives (or `sha512sum` on the
/// downloaded archives themselves) — never from a digest this program fetches.
/// Run `cargo test --test main -- texinstall::`.
pub const TL_RELEASE: &str = "2025";

/// Where the installer comes from: that release's frozen directory on the
/// historic archive.
pub const MIRROR: &str =
    "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final";

/// The sha512 of `install-tl-unx.tar.gz` in that frozen release, lowercase hex.
///
/// Taken from the frozen release's own `install-tl-unx.tar.gz`, and equal to
/// the `.sha512` the mirror publishes beside it.
pub const ARCHIVE_SHA512_UNX: &str = "a307d7d11bcbd1f054ad0b0d476f7f12bc1a40d07445020edef8713b44453831d18a2f1722c3d2b0ea2e4fe6c06183a79d1c4049495113f412a9f5a570a8614d";

/// The sha512 of `install-tl.zip` in the same release, lowercase hex.
pub const ARCHIVE_SHA512_WINDOWS: &str = "4571b00c2ca493b594097355735eb20a07c7ca52871515419ecef4951a59e4d4d24318edd92ccb917a6dc8883366d8930183c8d3173e23d3bd33fdf2a8ca8964";

/// The pinned digest of the installer archive for this platform.
#[must_use]
pub fn pinned_sha512() -> &'static str {
    if cfg!(windows) {
        ARCHIVE_SHA512_WINDOWS
    } else {
        ARCHIVE_SHA512_UNX
    }
}

/// The installer archive's URL in the frozen release.
#[must_use]
pub fn installer_url() -> String {
    format!("{MIRROR}/{}", archive())
}

/// What an install downloads: the installer archive, and nothing else.
///
/// The checksum is not fetched. A `.sha512` from the same channel as the file
/// defends against corruption in transit and not against a mirror that wants to
/// serve something else; the digest believed here is [`pinned_sha512`].
#[must_use]
pub fn downloads(work: &Path) -> Vec<(String, std::path::PathBuf)> {
    vec![(installer_url(), work.join(archive()))]
}

/// Refuse when this build carries no digest for the installer.
fn require_pin() -> Result<(), String> {
    if pinned_sha512().is_empty() {
        return Err(format!(
            "TeX Live {TL_RELEASE}'s {} has no sha512 pinned in this build of Ksav, so nothing was downloaded or run — fill it in in ksav/engine/src/texinstall.rs (see TL_RELEASE)",
            archive()
        ));
    }
    Ok(())
}

/// Whether `bytes` are the file whose sha512 is `want` (hex, any case).
#[must_use]
pub fn digest_matches(bytes: &[u8], want: &str) -> bool {
    !want.is_empty() && sha512_hex(bytes).eq_ignore_ascii_case(want)
}

/// Refuse a downloaded installer whose sha512 is not the pinned one.
pub fn verify_installer(bytes: &[u8]) -> Result<(), String> {
    require_pin()?;
    let want = pinned_sha512();
    if !digest_matches(bytes, want) {
        return Err(format!(
            "the installer {}'s checksum is {}, and the pin says {want}; nothing was installed",
            archive(),
            sha512_hex(bytes)
        ));
    }
    Ok(())
}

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

/// The curl argv for one download.
///
/// The installer is fetched through this. `--location` follows a historic
/// mirror to another, and curl's default allows a redirect to plain HTTP;
/// `--proto =https --proto-redir =https` is what stops an executable download
/// from landing on an unencrypted mirror.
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
    // Before any byte is fetched: a build with no pinned digest cannot verify
    // what it would download, so it refuses by name rather than downloading
    // something it would have to trust a mirror about.
    require_pin()?;
    step("downloading the TeX Live installer");
    for (url, to) in downloads(work) {
        exec(Command::new("curl").args(curl_args(&url, &to)), cancel)?;
    }

    step("checking the installer");
    let local = work.join(archive());
    let bytes = std::fs::read(&local).map_err(|e| e.to_string())?;
    verify_installer(&bytes)?;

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
