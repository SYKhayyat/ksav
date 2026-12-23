//! Running a TeX engine: finding it, and building a document with it out of
//! process (`BACKENDS.md` §7, §8, §9 step 3).
//!
//! A build is a job. It writes the emitted source, `ksav.sty`, the document's
//! images and its fonts into a directory of its own, runs LuaLaTeX there as
//! many times as the document needs, and hands back the PDF and the log. The
//! directory is keyed by a hash of everything that went into it, so a build of
//! an unchanged document is the PDF already there. A build can be cancelled:
//! the engine is a child process, and cancelling kills it.

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::assets::Assets;
use crate::model::latex;
use crate::model::Document;

/// The packages `ksav.sty` loads, by the file `kpsewhich` finds them by, and
/// the TeX Live package each comes in. The spike's `-recorder` list
/// (`decisions/2026-11-30-backends-spike.md`), plus what `ksav.sty` adds, plus
/// what those load that a minimal TeX Live leaves out (`luatexbase` under
/// babel, `xargs` and `suffix` under reledmac).
pub const PACKAGES: &[(&str, &str)] = &[
    ("fontspec.sty", "fontspec"),
    ("babel.sty", "babel"),
    ("ragged2e.sty", "ragged2e"),
    ("iftex.sty", "iftex"),
    ("geometry.sty", "geometry"),
    ("reledmac.sty", "reledmac"),
    // reledpar ships inside the reledmac package, not as a package of its own.
    ("reledpar.sty", "reledmac"),
    ("lua-ul.sty", "lua-ul"),
    ("enumitem.sty", "enumitem"),
    ("hyperref.sty", "hyperref"),
    ("xcolor.sty", "xcolor"),
    ("luacolor.sty", "luacolor"),
    ("graphicx.sty", "graphics"),
    ("luatexbase.sty", "luatexbase"),
    ("xargs.sty", "xargs"),
    ("suffix.sty", "bigfoot"),
    ("tcolorbox.sty", "tcolorbox"),
    ("wrapfig.sty", "wrapfig"),
    ("array.sty", "tools"),
    ("longtable.sty", "tools"),
    // ConTeXt's format source: present when the `context` package is, and
    // with it the `context` runner `build_context` looks for.
    ("context.mkxl", "context"),
];

/// What a TeX Live for Ksav holds on top of `scheme-basic`: the flake's
/// `texliveFor` list, which `tests/tex.rs` holds to this one. Ksav's own
/// install (§8, [`crate::texinstall`]) installs exactly these, so the TeX
/// the button makes is the TeX CI builds with.
pub const TL_PACKAGES: &[&str] = &[
    "luatex",
    "luaotfload",
    "luatexbase",
    "latex-bin",
    "l3kernel",
    "l3packages",
    "fontspec",
    "babel",
    "babel-hebrew",
    "babel-english",
    "ragged2e",
    "iftex",
    "geometry",
    "enumitem",
    "hyperref",
    "xcolor",
    "graphics",
    "graphics-def",
    "lua-ul",
    "luacolor",
    "reledmac",
    "xstring",
    "etoolbox",
    "xkeyval",
    "xargs",
    "bigfoot",
    "tcolorbox",
    "pgf",
    "tikzfill",
    "pdfcol",
    "wrapfig",
    "tools",
    // ConTeXt (LuaMetaTeX), the third engine: its `context`, `mtxrun` and
    // `luametatex` sit beside `lualatex` (§9 step 8).
    "context",
];

/// Whose TeX it is, which decides the one command that adds what is missing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// The TeX Live Ksav's own button installed, under [`home`].
    Ksav,
    /// A TeX Live with its own `tlmgr`.
    TexLive,
    /// MiKTeX, which installs packages with `miktex packages install`.
    MikTex,
    /// A TeX Live in the Nix store, which nothing can add to: the flake's
    /// `packages.texlive` is the one with everything.
    Nix,
    /// A TeX whose packages come from the system's package manager (a
    /// distribution's split TeX Live, with no `tlmgr` beside `lualatex`).
    System,
}

/// A TeX installation, as far as a LaTeX build needs one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Install {
    pub lualatex: PathBuf,
    pub source: Source,
    /// What [`PACKAGES`] it does not have, by file. A build without them
    /// fails; [`Install::fix`] says how to add them (§8).
    pub missing: Vec<&'static str>,
}

impl Install {
    /// The TeX Live packages [`Install::missing`] comes in.
    #[must_use]
    pub fn missing_packages(&self) -> Vec<&'static str> {
        let mut out: Vec<&'static str> = PACKAGES
            .iter()
            .filter(|(file, _)| self.missing.contains(file))
            .map(|(_, pkg)| *pkg)
            .collect();
        out.dedup();
        out
    }

    /// The one command that installs what is missing on this TeX, or `None`
    /// when nothing is. For Ksav's own TeX the button runs it itself.
    #[must_use]
    pub fn fix(&self) -> Option<String> {
        let pkgs = self.missing_packages();
        if pkgs.is_empty() {
            return None;
        }
        let list = pkgs.join(" ");
        let tlmgr = self
            .lualatex
            .with_file_name(if cfg!(windows) { "tlmgr.bat" } else { "tlmgr" });
        Some(match self.source {
            Source::Ksav | Source::TexLive => format!("{} install {list}", tlmgr.display()),
            Source::MikTex => format!("miktex packages install {list}"),
            Source::Nix => "nix shell github:SYKhayyat/ksav#texlive".to_owned(),
            Source::System => {
                format!("tlmgr install {list}  (or your system's TeX Live packages that hold them)")
            }
        })
    }
}

/// Where Ksav's own TeX Live goes: the data folder's `tex`. `KSAV_TEX_HOME`
/// moves it, which is what the tests do.
#[must_use]
pub fn home() -> Option<PathBuf> {
    if let Some(h) = std::env::var_os("KSAV_TEX_HOME") {
        return Some(PathBuf::from(h));
    }
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let data = if cfg!(windows) {
        env("APPDATA")?
    } else if cfg!(target_os = "macos") {
        env("HOME")?.join("Library/Application Support")
    } else {
        env("XDG_DATA_HOME").or_else(|| env("HOME").map(|h| h.join(".local/share")))?
    };
    Some(safe_home(data.join("ksav").join("tex")))
}

/// A path `install-tl`'s line-oriented profile can take as one field (#324).
///
/// A user name with a space or a non-ASCII character cannot go into `TEXDIR`
/// raw, so such a home is replaced by a fixed, hashed directory under a root
/// whose path is plain ASCII. A path already safe is kept as it is, so every
/// ordinary install stays where the writer expects it.
#[must_use]
pub fn safe_home(home: PathBuf) -> PathBuf {
    let raw = home.to_string_lossy();
    let safe = !raw.is_empty()
        && !raw.starts_with('.')
        && raw.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'/' | b'\\' | b':')
        });
    if safe {
        return home;
    }
    let hash = raw
        .as_bytes()
        .iter()
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, &b| {
            (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
        });
    let root = if cfg!(windows) {
        std::env::var_os("SystemDrive")
            .map(|d| PathBuf::from(d).join("ksav-tex"))
            .unwrap_or_else(|| PathBuf::from("C:\\ksav-tex"))
    } else {
        PathBuf::from("/tmp/ksav-tex")
    };
    root.join(format!("h-{hash:016x}"))
}

/// The `lualatex` of Ksav's own TeX Live, if the button installed one. TeX
/// Live puts its binaries in `bin/<platform>`, and there is one platform.
#[must_use]
pub fn own_lualatex() -> Option<PathBuf> {
    let bin = home()?.join("bin");
    std::fs::read_dir(bin)
        .ok()?
        .filter_map(Result::ok)
        .map(|e| e.path().join(exe("lualatex")))
        .find(|p| p.is_file())
}

/// Find LuaLaTeX: Ksav's own first, so a system TeX that lacks a package
/// cannot shadow the one the button made, then the `PATH`. Its `kpsewhich`
/// is asked for each package.
#[must_use]
pub fn detect() -> Option<Install> {
    let (lualatex, own) = match own_lualatex() {
        Some(l) => (l, true),
        None => (which(&exe("lualatex"))?, false),
    };
    let kpsewhich = lualatex.with_file_name(exe("kpsewhich"));
    let found = Command::new(&kpsewhich)
        .args(PACKAGES.iter().map(|(file, _)| file))
        .stderr(Stdio::null())
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let missing = PACKAGES
        .iter()
        .map(|(file, _)| *file)
        .filter(|p| {
            !found
                .lines()
                .any(|l| l.ends_with(&format!("/{p}")) || l.ends_with(&format!("\\{p}")))
        })
        .collect();
    let source = source_of(&lualatex, own);
    Some(Install {
        lualatex,
        source,
        missing,
    })
}

/// Whose TeX a `lualatex` is, read off where it lives.
#[must_use]
pub fn source_of(lualatex: &Path, own: bool) -> Source {
    let path = lualatex.to_string_lossy();
    if own {
        Source::Ksav
    } else if path.starts_with("/nix/store/") {
        Source::Nix
    } else if path.to_lowercase().contains("miktex") {
        Source::MikTex
    } else if lualatex.with_file_name("tlmgr").is_file()
        || lualatex.with_file_name("tlmgr.bat").is_file()
    {
        Source::TexLive
    } else {
        Source::System
    }
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    }
}

fn which(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

/// What a build made.
#[derive(Debug)]
pub struct Built {
    pub pdf: Vec<u8>,
    /// The last pass's log.
    pub log: String,
    pub passes: u32,
    /// The job directory, where the source and everything it read are.
    pub dir: PathBuf,
}

#[derive(Debug)]
pub enum BuildError {
    /// The engine that was asked for, by its display name ("LuaLaTeX" or
    /// "ConTeXt"), was not found on this machine.
    NoEngine(&'static str),
    Io(std::io::Error),
    Cancelled,
    /// The build ran past its deadline and was killed (#293).
    Timeout(&'static str),
    /// The engine stopped. The log's error lines say why.
    Failed {
        /// "LuaLaTeX" or "ConTeXt".
        engine: &'static str,
        log: String,
        errors: Vec<String>,
    },
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BuildError::NoEngine(name) => write!(f, "no {name} on the PATH"),
            BuildError::Io(e) => write!(f, "{e}"),
            BuildError::Cancelled => write!(f, "cancelled"),
            BuildError::Timeout(engine) => {
                write!(f, "{engine} did not finish before the build deadline")
            }
            BuildError::Failed { engine, errors, .. } => {
                write!(f, "{engine} stopped: {}", errors.join("; "))
            }
        }
    }
}

impl From<std::io::Error> for BuildError {
    fn from(e: std::io::Error) -> Self {
        BuildError::Io(e)
    }
}

/// Where TeX's own job and font caches live: a directory of this user's,
/// mode 0700 on Unix, never a fixed name in the shared temp directory (#292).
///
/// `KSAV_CACHE_HOME` is not a new knob: it follows `XDG_CACHE_HOME`, then
/// `HOME/.cache`, then the platform equivalent, and only falls back to the
/// temp directory when none of those is set.
#[must_use]
pub fn cache_dir() -> PathBuf {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let base = if cfg!(windows) {
        env("LOCALAPPDATA").or_else(|| env("APPDATA"))
    } else if cfg!(target_os = "macos") {
        env("HOME").map(|h| h.join("Library/Caches"))
    } else {
        env("XDG_CACHE_HOME").or_else(|| env("HOME").map(|h| h.join(".cache")))
    };
    let dir = match base {
        Some(base) => base.join("ksav").join("tex"),
        None => std::env::temp_dir().join(format!("ksav-tex-{}", std::process::id())),
    };
    if let Err(_e) = std::fs::create_dir_all(&dir) {
        // silent: the build's own create_dir_all reports a cache it cannot make
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    dir
}

/// The default TeX build deadline: five minutes, enough for the first
/// ConTeXt format build (about two) and bounded (#293).
pub const DEFAULT_DEADLINE: Duration = Duration::from_secs(300);

/// The TeX build deadline from `KSAV_TEX_TIMEOUT_MS`, or [`DEFAULT_DEADLINE`].
#[must_use]
pub fn deadline() -> Duration {
    crate::knobs::millis("KSAV_TEX_TIMEOUT_MS", DEFAULT_DEADLINE)
}

/// How many job directories each engine keeps in the cache (#293).
pub const KEEP_JOBS: usize = 12;

/// Remove old `latex-*` and `context-*` job directories, keeping the newest
/// `keep` by modification time and whichever directory is `current`.
pub fn prune_jobs(cache: &Path, keep: usize, current: Option<&Path>) {
    let Ok(entries) = std::fs::read_dir(cache) else {
        return;
    };
    let mut jobs: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            (name.starts_with("latex-") || name.starts_with("context-")) && e.path().is_dir()
        })
        .map(|e| {
            let mtime = e
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            (mtime, e.path())
        })
        .collect();
    jobs.sort_by_key(|job| std::cmp::Reverse(job.0));
    for (_, path) in jobs.into_iter().skip(keep) {
        if current.is_some_and(|c| c == path) {
            continue;
        }
        let _ = std::fs::remove_dir_all(path);
    }
}

/// An empty job directory, for a build that has no finished one to serve.
///
/// A build that was killed leaves its auxiliary files cut off mid-line, and TeX
/// stops on such a file every time it is read: the document would then never
/// build again.
fn start_afresh(dir: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    std::fs::create_dir_all(dir)
}

/// The most passes a build runs. reledmac needs two; a third settles a
/// reference to a page whose number moved.
const MAX_PASSES: u32 = 4;

/// Build a document with LuaLaTeX in a job directory under `cache`.
///
/// The bundled fonts and the document's own are written into the job
/// directory, which is where the engine looks for fonts (`OSFONTDIR`), so a
/// build sets the faces the Typst preview does. `cancel` is read between and
/// during passes.
pub fn build(
    doc: &Document,
    assets: &Assets,
    install: &Install,
    cache: &Path,
    cancel: &AtomicBool,
) -> Result<Built, BuildError> {
    build_with_deadline(doc, assets, install, cache, cancel, deadline())
}

/// [`build`] with an explicit deadline, for tests and for the service that
/// needs its own bound (#293).
pub fn build_with_deadline(
    doc: &Document,
    assets: &Assets,
    install: &Install,
    cache: &Path,
    cancel: &AtomicBool,
    limit: Duration,
) -> Result<Built, BuildError> {
    let started = Instant::now();
    let files = latex::source_files(doc, assets);
    let line_map = latex::emit_mapped(doc).1;
    let key = job_key(&files);
    let dir = cache.join(format!("latex-{key:016x}"));
    // `built.pdf` is copied only once a build has settled, so a run that was
    // killed half way (its `document.pdf` cut short) is never served.
    if let (Ok(pdf), Ok(log)) = (
        std::fs::read(dir.join("built.pdf")),
        std::fs::read_to_string(dir.join("document.log")),
    ) {
        return Ok(Built {
            pdf: crate::pdftext::dedupe_mark_glyphs(&pdf),
            log,
            passes: 0,
            dir,
        });
    }
    start_afresh(&dir)?;
    let pdf_path = dir.join("document.pdf");
    for (name, bytes) in &files {
        std::fs::write(dir.join(name), bytes)?;
    }
    // luaotfload refuses a cache path with `..` in it ("no writeable cache
    // path"), so the engine is given real paths. Its font-name database lives
    // in `TEXMFVAR`, shared by every job: built once (tens of seconds) and
    // then read, not rebuilt on every pass of every build.
    let dir = dir.canonicalize()?;
    let var = cache.canonicalize()?.join("texmf-var");

    let mut passes = 0;
    let mut previous_aux = None;
    loop {
        passes += 1;
        let mut child = Command::new(&install.lualatex)
            .args([
                "--nosocket",
                "-interaction=nonstopmode",
                "-halt-on-error",
                "-file-line-error",
                "document.tex",
            ])
            .current_dir(&dir)
            .env("OSFONTDIR", &dir)
            .env("TEXMFVAR", &var)
            .env("KSAV_TEX_JOB_DIR", &dir)
            .env("shell_escape", "f")
            .env("openout_any", "p")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let status = loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&pdf_path);
                return Err(BuildError::Cancelled);
            }
            if started.elapsed() > limit {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&pdf_path);
                return Err(BuildError::Timeout("LuaLaTeX"));
            }
            if let Some(status) = child.try_wait()? {
                break status;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let log = std::fs::read_to_string(dir.join("document.log")).unwrap_or_default();
        if !status.success() {
            let _ = std::fs::remove_file(&pdf_path);
            return Err(BuildError::Failed {
                engine: "LuaLaTeX",
                errors: map_document_lines(errors(&log), doc, &line_map),
                log,
            });
        }
        let aux = std::fs::read(dir.join("document.aux")).ok();
        let settled = !log.contains("Rerun") && aux == previous_aux;
        if settled || passes == MAX_PASSES {
            let pdf = crate::pdftext::dedupe_mark_glyphs(&std::fs::read(&pdf_path)?);
            std::fs::write(dir.join("built.pdf"), &pdf)?;
            prune_jobs(cache, KEEP_JOBS, Some(&dir));
            return Ok(Built {
                pdf,
                log,
                passes,
                dir,
            });
        }
        previous_aux = aux;
    }
}

/// The `context` beside an installation's `lualatex`: one TeX Live holds
/// both, and `collection-context` is what adds it.
#[must_use]
pub fn context_binary(install: &Install) -> Option<PathBuf> {
    Some(install.lualatex.with_file_name(exe("context"))).filter(|p| p.is_file())
}

/// Build a document with ConTeXt (LuaMetaTeX) in a job directory under
/// `cache`, as [`build`] does with LuaLaTeX.
///
/// ConTeXt runs its own passes until its references settle, so a build is
/// one run. Its file database and formats live in `TEXMFCACHE`, shared by
/// every job: the first build makes the format (about two minutes), and the
/// next ones read it. Fonts are named by file and found in the job
/// directory.
pub fn build_context(
    doc: &Document,
    assets: &Assets,
    install: &Install,
    cache: &Path,
    cancel: &AtomicBool,
) -> Result<Built, BuildError> {
    build_context_with_deadline(doc, assets, install, cache, cancel, deadline())
}

/// [`build_context`] with an explicit deadline (#293).
pub fn build_context_with_deadline(
    doc: &Document,
    assets: &Assets,
    install: &Install,
    cache: &Path,
    cancel: &AtomicBool,
    limit: Duration,
) -> Result<Built, BuildError> {
    let started = Instant::now();
    let context = context_binary(install).ok_or(BuildError::NoEngine("ConTeXt"))?;
    let files = crate::model::context::source_files(doc, assets);
    let line_map = crate::model::context::emit_mapped(doc).1;
    let key = job_key(&files);
    let dir = cache.join(format!("context-{key:016x}"));
    if let (Ok(pdf), Ok(log)) = (
        std::fs::read(dir.join("built.pdf")),
        std::fs::read_to_string(dir.join("document.log")),
    ) {
        return Ok(Built {
            pdf: crate::pdftext::dedupe_mark_glyphs(&pdf),
            log,
            passes: 0,
            dir,
        });
    }
    start_afresh(&dir)?;
    for (name, bytes) in &files {
        std::fs::write(dir.join(name), bytes)?;
    }
    let dir = dir.canonicalize()?;
    let texmf_cache = cache.canonicalize()?.join("context-cache");
    let pdf_path = dir.join("document.pdf");

    let run = |program: &Path, args: &[&str]| -> Result<std::process::ExitStatus, BuildError> {
        let mut child = Command::new(program)
            .args(args)
            .current_dir(&dir)
            .env("TEXMFCACHE", &texmf_cache)
            .env("OSFONTDIR", &dir)
            .env("shell_escape", "f")
            .env("openout_any", "p")
            .env("openin_any", "p")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&pdf_path);
                return Err(BuildError::Cancelled);
            }
            if started.elapsed() > limit {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&pdf_path);
                return Err(BuildError::Timeout("ConTeXt"));
            }
            if let Some(status) = child.try_wait()? {
                return Ok(status);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    // A fresh cache has no file database, and ConTeXt finds nothing without
    // one: `mtxrun --generate` makes it, once. A cache written by an older
    // ConTeXt is worse than none: `context` exits 0 and prints "unknown script
    // 'mtx-context.lua'" (#467). The stamp names the installation that made the
    // database, so a changed TeX regenerates it instead of reusing the old one.
    let stamp = texmf_cache.join(".ksav-context-stamp");
    let wanted = std::fs::canonicalize(&context)
        .unwrap_or_else(|_| context.clone())
        .to_string_lossy()
        .into_owned();
    let cached = std::fs::read_to_string(&stamp)
        .ok()
        .is_some_and(|s| s == wanted);
    if !cached {
        std::fs::create_dir_all(&texmf_cache)?;
        let mtxrun = context.with_file_name(exe("mtxrun"));
        if !run(&mtxrun, &["--generate"])?.success() {
            let _ = std::fs::remove_dir_all(&texmf_cache);
            return Err(BuildError::Failed {
                engine: "ConTeXt",
                log: String::new(),
                errors: vec!["mtxrun --generate could not make ConTeXt's file database".to_owned()],
            });
        }
        std::fs::write(&stamp, wanted)?;
    }
    // No purge: the job directory is Ksav's own, and the log it would
    // delete is what a cached build answers with.
    let status = run(
        &context,
        &["--sandbox", "--batchmode", "--nonstopmode", "document.tex"],
    )?;
    let log = std::fs::read_to_string(dir.join("document.log")).unwrap_or_default();
    if !status.success() {
        let _ = std::fs::remove_file(&pdf_path);
        return Err(BuildError::Failed {
            engine: "ConTeXt",
            errors: map_document_lines(context_errors(&log), doc, &line_map),
            log,
        });
    }
    // ConTeXt exits 0 when it cannot find a face: it sets Latin Modern, which
    // has no Hebrew, and prints a page with the letters left out (#263).
    let lost = lost_to_fallback(&log);
    if !lost.is_empty() {
        let _ = std::fs::remove_file(&pdf_path);
        return Err(BuildError::Failed {
            engine: "ConTeXt",
            errors: lost,
            log,
        });
    }
    let pdf = crate::pdftext::dedupe_mark_glyphs(&std::fs::read(&pdf_path)?);
    std::fs::write(dir.join("built.pdf"), &pdf)?;
    prune_jobs(cache, KEEP_JOBS, Some(&dir));
    // ConTeXt counts its own passes, and its log does not say how many.
    Ok(Built {
        pdf,
        log,
        passes: 1,
        dir,
    })
}

/// What a ConTeXt log says was lost because the face asked for was not found:
/// Hebrew looked up in Latin Modern, the engine's default.
#[must_use]
pub fn lost_to_fallback(log: &str) -> Vec<String> {
    let lost = log.lines().any(|l| {
        l.contains("(U+005") && l.contains("in font 'LMRoman") && l.trim_end().ends_with("missing")
    });
    if !lost {
        return Vec::new();
    }
    let mut said: Vec<String> = log
        .lines()
        .filter_map(|l| l.split_once("no font file for the family "))
        .map(|(_, rest)| format!("no font file for the family {}", rest.trim()))
        .collect();
    said.dedup();
    said.push("the Hebrew was set in Latin Modern, which has none of it".to_owned());
    said
}

/// The errors of a ConTeXt log: its `tex error` lines, each without the
/// prefix that says it is one.
#[must_use]
pub fn context_errors(log: &str) -> Vec<String> {
    let errors: Vec<String> = log
        .lines()
        .filter(|l| l.contains("tex error") && l.contains('>'))
        .map(|l| {
            l.split_once('>')
                .map_or(l, |(_, rest)| rest)
                .trim()
                .to_owned()
        })
        .collect();
    let mut seen = Vec::new();
    for e in errors {
        if !seen.contains(&e) {
            seen.push(e);
        }
    }
    seen
}

/// Rewrite `document.tex:N` in TeX's errors to the document's own line (#271).
///
/// The emitter's line map says which source offset each emitted line starts
/// from; an error on an emitted line is reported against the writer's line.
#[must_use]
pub fn map_document_lines(errors: Vec<String>, doc: &Document, map: &[usize]) -> Vec<String> {
    errors
        .into_iter()
        .map(|e| map_document_line(&e, doc, map))
        .collect()
}

fn map_document_line(error: &str, doc: &Document, map: &[usize]) -> String {
    let mut out = String::new();
    let mut rest = error;
    while let Some(pos) = rest.find("document.tex:") {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + "document.tex:".len()..];
        let digits = after.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits == 0 {
            out.push_str("document.tex:");
            rest = after;
            continue;
        }
        let line: usize = after[..digits].parse().unwrap_or(0);
        match map
            .get(line.saturating_sub(1))
            .map(|offset| doc.line_of_offset(*offset))
        {
            Some(doc_line) => {
                if out.ends_with("./") {
                    out.truncate(out.len() - 2);
                }
                out.push_str(&format!("document.ksav:{doc_line}"));
            }
            None => {
                out.push_str("document.tex:");
                out.push_str(&after[..digits]);
            }
        }
        rest = &after[digits..];
    }
    out.push_str(rest);
    out
}

/// The `!` lines of a TeX log, with the line after each, which is where.
#[must_use]
pub fn errors(log: &str) -> Vec<String> {
    let lines: Vec<&str> = log.lines().collect();
    lines
        .iter()
        .enumerate()
        .filter(|(_, l)| l.starts_with('!') || file_line_error(l))
        .map(|(i, l)| match lines.get(i + 1) {
            Some(next) if next.starts_with("l.") => format!("{l} {next}"),
            _ => (*l).to_string(),
        })
        .collect()
}

/// `-file-line-error`'s `file:line: message`, in whichever file TeX was
/// reading: the document, or an auxiliary one like reledmac's `document.1`.
fn file_line_error(line: &str) -> bool {
    let mut parts = line.splitn(3, ':');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(file), Some(n), Some(rest)) => {
            !file.is_empty()
                && !file.contains(' ')
                && !n.is_empty()
                && n.bytes().all(|b| b.is_ascii_digit())
                && rest.starts_with(' ')
        }
        _ => false,
    }
}

fn job_key(files: &[(String, Cow<'_, [u8]>)]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    files.hash(&mut h);
    h.finish()
}
