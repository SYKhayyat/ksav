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
use std::time::Duration;

use crate::assets::Assets;
use crate::model::latex;
use crate::model::Document;

/// The packages `ksav.sty` loads, by the file `kpsewhich` finds them by. The
/// spike's `-recorder` list (`decisions/2026-11-30-backends-spike.md`), plus
/// what `ksav.sty` adds, plus what those load that a minimal TeX Live leaves
/// out (`luatexbase` under babel, `xargs` and `suffix` under reledmac). The
/// flake's `tex` shell is the smallest set with all of them.
pub const PACKAGES: &[&str] = &[
    "fontspec.sty",
    "babel.sty",
    "ragged2e.sty",
    "iftex.sty",
    "geometry.sty",
    "reledmac.sty",
    "lua-ul.sty",
    "enumitem.sty",
    "hyperref.sty",
    "xcolor.sty",
    "luacolor.sty",
    "graphicx.sty",
    "luatexbase.sty",
    "xargs.sty",
    "suffix.sty",
    "tcolorbox.sty",
    "wrapfig.sty",
];

/// A TeX installation, as far as a LaTeX build needs one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Install {
    pub lualatex: PathBuf,
    /// What [`PACKAGES`] it does not have. A build without them fails; the
    /// settings say which to install (§8).
    pub missing: Vec<&'static str>,
}

/// Find LuaLaTeX on the `PATH`, and ask its `kpsewhich` for each package.
#[must_use]
pub fn detect() -> Option<Install> {
    let lualatex = which("lualatex")?;
    let kpsewhich = lualatex.with_file_name("kpsewhich");
    let found = Command::new(&kpsewhich)
        .args(PACKAGES)
        .stderr(Stdio::null())
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let missing = PACKAGES
        .iter()
        .copied()
        .filter(|p| !found.lines().any(|l| l.ends_with(&format!("/{p}"))))
        .collect();
    Some(Install { lualatex, missing })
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
    NoEngine,
    Io(std::io::Error),
    Cancelled,
    /// The engine stopped. The log's `!` lines say why.
    Failed {
        log: String,
        errors: Vec<String>,
    },
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BuildError::NoEngine => write!(f, "no LuaLaTeX on the PATH"),
            BuildError::Io(e) => write!(f, "{e}"),
            BuildError::Cancelled => write!(f, "cancelled"),
            BuildError::Failed { errors, .. } => {
                write!(f, "LuaLaTeX stopped: {}", errors.join("; "))
            }
        }
    }
}

impl From<std::io::Error> for BuildError {
    fn from(e: std::io::Error) -> Self {
        BuildError::Io(e)
    }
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
    let files = latex::source_files(doc, assets);
    let key = job_key(&files);
    let dir = cache.join(format!("latex-{key:016x}"));
    // `built.pdf` is copied only once a build has settled, so a run that was
    // killed half way (its `document.pdf` cut short) is never served.
    if let (Ok(pdf), Ok(log)) = (
        std::fs::read(dir.join("built.pdf")),
        std::fs::read_to_string(dir.join("document.log")),
    ) {
        return Ok(Built {
            pdf,
            log,
            passes: 0,
            dir,
        });
    }
    std::fs::create_dir_all(&dir)?;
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
                "-interaction=nonstopmode",
                "-halt-on-error",
                "-file-line-error",
                "document.tex",
            ])
            .current_dir(&dir)
            .env("OSFONTDIR", &dir)
            .env("TEXMFVAR", &var)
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
            if let Some(status) = child.try_wait()? {
                break status;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        let log = std::fs::read_to_string(dir.join("document.log")).unwrap_or_default();
        if !status.success() {
            let _ = std::fs::remove_file(&pdf_path);
            return Err(BuildError::Failed {
                errors: errors(&log),
                log,
            });
        }
        let aux = std::fs::read(dir.join("document.aux")).ok();
        let settled = !log.contains("Rerun") && aux == previous_aux;
        if settled || passes == MAX_PASSES {
            let pdf = std::fs::read(&pdf_path)?;
            std::fs::write(dir.join("built.pdf"), &pdf)?;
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
