//! The launcher that starts Ksav, and what it points at (#481, UAT 28).
//!
//! # The finding
//!
//! `UAT.org` line 28: *"Now, ksav will not open, even when I click the keyboard
//! shortcut."* #195 found a reproducible shape of it on Windows, and it is not
//! in the window code: the Start-menu shortcut pointed into a build tree whose
//! `app.exe` no longer existed, and the `ksav://` registration pointed there
//! too. `scheme.rs` now notices the stale registration and takes it back, and
//! says so in the log. The **shortcut itself** was never read by anything: a
//! `.lnk` on Windows, or a `.desktop` entry on Linux, whose target has been
//! deleted still sits where it was, and clicking it opens nothing — and the
//! program that would have reported what happened is the one that is gone.
//!
//! # What the application can do about it
//!
//! A shortcut is the one case Ksav cannot repair: it is the thing that was
//! supposed to start Ksav, and rewriting it belongs to the installer (see
//! `docs/troubleshooting.md`). What the application *can* do is read its own
//! launcher when it is next started by any route, and say in the log — the
//! same channel the stale `ksav://` warning uses — that the shortcut names a
//! path that is gone and that installing the current release rewrites it.
//!
//! The rule is the same shape as [`crate::scheme::decide`]: the launcher files
//! and the question "is this path there?" are passed in, so a test can put a
//! launcher in a temporary directory, point it at a binary that exists, then
//! delete the binary and get the same answer the shell would print.
//!
//! # What is read, and what is left alone
//!
//! - **Linux**: a `.desktop` file whose name or `Name=` mentions Ksav. The
//!   `Exec=` program is taken as written when it has a path, and through
//!   `PATH` (the same search `scheme::find_on_path` does) when it is a bare
//!   name.
//! - **Windows**: a `.lnk` whose file name mentions Ksav, read with a small
//!   reader for the Shell Link format: the local path in the LinkInfo block,
//!   preferring the Unicode pair when the header carries it.
//! - Anything whose target cannot be read — a launcher with no `Exec=`, a
//!   network `.lnk` with no local base path, a document that is not a Shell
//!   Link — is `Unreadable` and is **not** reported: a warning that guesses is
//!   worse than a check that declines, because the warning is what a writer
//!   will act on.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// What a launcher's target says about clicking it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Launch {
    /// The target is there: clicking the shortcut starts Ksav.
    Works,
    /// The target is gone: clicking the shortcut opens nothing.
    Stale { target: PathBuf },
    /// The launcher names no target this reader can find.
    Unreadable,
}

/// Decide whether a launcher's target is there, with the filesystem passed in.
///
/// `target` is what [`desktop_entry_exec`] + [`resolve_program`] or
/// [`lnk_target`] read from the launcher, and `exists` is whether a path is
/// there — `Path::is_file` in the shell, a closure in a test.
pub fn judge(target: Option<&Path>, exists: &dyn Fn(&Path) -> bool) -> Launch {
    match target {
        Some(target) if exists(target) => Launch::Works,
        Some(target) => Launch::Stale {
            target: target.to_path_buf(),
        },
        None => Launch::Unreadable,
    }
}

/// The `Exec=` program of a freedesktop `.desktop` entry, as written.
///
/// Reads the `[Desktop Entry]` group only, and the first word of the value:
/// a quoted path may contain spaces, and the field codes that follow the
/// program (`%u`, `%U`, `%F`) are arguments, not the program.
pub fn desktop_entry_exec(text: &str) -> Option<String> {
    let mut in_entry = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_entry {
            continue;
        }
        let Some(value) = line.strip_prefix("Exec=") else {
            continue;
        };
        let value = value.trim();
        if value.is_empty() {
            return None;
        }
        let program = match value.strip_prefix('"') {
            Some(rest) => rest.split('"').next().unwrap_or(rest),
            None => value.split_whitespace().next().unwrap_or(value),
        };
        if program.is_empty() {
            return None;
        }
        return Some(program.to_string());
    }
    None
}

/// Where the `Exec` program lives: a path as written, a bare name through `PATH`.
///
/// A bare name that is on no `PATH` entry comes back as the bare name, which
/// `judge` then finds missing — a program nobody can find is as unlaunchable
/// as a deleted file.
pub fn resolve_program(program: &str, path_var: Option<&OsStr>) -> PathBuf {
    let path = Path::new(program);
    if path.is_absolute() || program.contains('/') || program.contains('\\') {
        return path.to_path_buf();
    }
    crate::scheme::find_on_path(program, path_var).unwrap_or_else(|| path.to_path_buf())
}

/// The Shell Link CLSID: `00021401-0000-0000-C000-000000000046`.
const LNK_CLSID: [u8; 16] = [
    0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
];

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    let b = bytes.get(at..at + 2)?;
    Some(u16::from_le_bytes([b[0], b[1]]))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    let b = bytes.get(at..at + 4)?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

/// A NUL-terminated ANSI string from `at`, on.
fn ansi_at(slice: &[u8], at: usize) -> Option<String> {
    let rest = slice.get(at..)?;
    let end = rest.iter().position(|b| *b == 0)?;
    Some(String::from_utf8_lossy(&rest[..end]).into_owned())
}

/// A NUL-terminated UTF-16LE string from `at`, on.
fn wide_at(slice: &[u8], at: usize) -> Option<String> {
    let rest = slice.get(at..)?;
    let mut units = Vec::new();
    let mut i = 0;
    while i + 1 < rest.len() {
        let unit = u16::from_le_bytes([rest[i], rest[i + 1]]);
        if unit == 0 {
            break;
        }
        units.push(unit);
        i += 2;
    }
    Some(String::from_utf16_lossy(&units))
}

/// The path a Windows `.lnk` names, read out of its LinkInfo block.
///
/// The Shell Link header is 0x4C bytes after its size and CLSID; a target ID
/// list, when the flags say there is one, sits between the header and the
/// LinkInfo. The local target is `LocalBasePath` followed by `CommonPathSuffix`
/// — the Unicode pair when the LinkInfo header is the larger form (0x24) and
/// carries them, as modern Windows writes.
///
/// `None` means the file is not a Shell Link, or names no local target — a URL
/// shortcut or a network-only link — and not that its target is gone. The
/// caller reports nothing rather than guessing.
pub fn lnk_target(bytes: &[u8]) -> Option<PathBuf> {
    if u32_at(bytes, 0)? != 0x4C || bytes.get(4..20)? != &LNK_CLSID[..] {
        return None;
    }
    let flags = u32_at(bytes, 20)?;
    let mut at = 0x4C;
    if flags & 0x01 != 0 {
        // HasLinkTargetIDList: a 2-byte size and then the IDList itself.
        let size = u16_at(bytes, at)? as usize;
        at = at.checked_add(2 + size)?;
    }
    if flags & 0x02 == 0 {
        // No LinkInfo: the target, if any, is somewhere this reader does not go.
        return None;
    }
    let info_start = at;
    let info_size = u32_at(bytes, info_start)? as usize;
    let info_end = info_start.checked_add(info_size)?.min(bytes.len());
    let info = bytes.get(info_start..info_end)?;
    let header = u32_at(info, 4)? as usize;
    let info_flags = u32_at(info, 8)?;
    if info_flags & 0x01 == 0 {
        // VolumeIDAndLocalBasePath is clear: a network target, not a local one.
        return None;
    }
    if header >= 0x24 {
        let base_off = u32_at(info, 28)? as usize;
        if base_off != 0 {
            let base = wide_at(info, base_off)?;
            let suffix_off = u32_at(info, 32)? as usize;
            let suffix = if suffix_off != 0 {
                wide_at(info, suffix_off)?
            } else {
                String::new()
            };
            if !base.is_empty() {
                return Some(PathBuf::from(format!("{base}{suffix}")));
            }
        }
    }
    let base = ansi_at(info, u32_at(info, 16)? as usize)?;
    if base.is_empty() {
        return None;
    }
    let suffix_off = u32_at(info, 24)? as usize;
    let suffix = if suffix_off != 0 {
        ansi_at(info, suffix_off)?
    } else {
        String::new()
    };
    Some(PathBuf::from(format!("{base}{suffix}")))
}

fn mentions_ksav(text: &str) -> bool {
    text.to_ascii_lowercase().contains("ksav")
}

/// Is this freedesktop entry one of Ksav's? Its file name says so, or its
/// `Name=` does — the two things an installed launcher carries.
fn is_ksav_desktop(path: &Path, text: &str) -> bool {
    if path
        .file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(mentions_ksav)
    {
        return true;
    }
    text.lines()
        .any(|line| line.trim().strip_prefix("Name=").is_some_and(mentions_ksav))
}

fn is_ksav_lnk(path: &Path) -> bool {
    path.file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(mentions_ksav)
}

/// The target of one launcher file, when it is one of Ksav's and can be read.
fn launcher_target(path: &Path, path_var: Option<&OsStr>) -> Option<PathBuf> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "desktop" => {
            let text = std::fs::read_to_string(path).ok()?;
            if !is_ksav_desktop(path, &text) {
                return None;
            }
            let program = desktop_entry_exec(&text)?;
            Some(resolve_program(&program, path_var))
        }
        "lnk" => {
            if !is_ksav_lnk(path) {
                return None;
            }
            let bytes = std::fs::read(path).ok()?;
            lnk_target(&bytes)
        }
        _ => None,
    }
}

fn collect_launchers(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            collect_launchers(&path, out);
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "desktop" || ext == "lnk" {
            out.push(path);
        }
    }
}

/// Ksav's launchers under `dirs` whose target is gone, as `(shortcut, target)`.
///
/// `path_var` is the `PATH` a bare `Exec=` name is resolved through, passed in
/// so a test does not depend on the machine's own `PATH`. A launcher that is
/// not Ksav's, or whose target cannot be read, is left out.
pub fn stale_shortcuts_in(
    dirs: &[PathBuf],
    path_var: Option<&OsStr>,
    exists: &dyn Fn(&Path) -> bool,
) -> Vec<(PathBuf, PathBuf)> {
    let mut files = Vec::new();
    for dir in dirs {
        collect_launchers(dir, &mut files);
    }
    files.sort();
    let mut stale = Vec::new();
    for file in files {
        let Some(target) = launcher_target(&file, path_var) else {
            continue;
        };
        if let Launch::Stale { target } = judge(Some(target.as_path()), exists) {
            stale.push((file, target));
        }
    }
    stale
}

/// The places the desktop keeps application launchers, per platform.
///
/// macOS has no launcher file this reads — a `.app` is started from its bundle
/// by the Dock, Launchpad or Finder, not by an `Exec=` line — so the list is
/// empty there and nothing is claimed.
#[cfg(target_os = "linux")]
pub fn system_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| home.map(|h| h.join(".local/share")));
    if let Some(data) = data_home {
        dirs.push(data.join("applications"));
    }
    let data_dirs = std::env::var_os("XDG_DATA_DIRS")
        .map(|s| std::env::split_paths(&s).collect::<Vec<_>>())
        .unwrap_or_else(|| {
            vec![
                PathBuf::from("/usr/local/share"),
                PathBuf::from("/usr/share"),
            ]
        });
    for dir in data_dirs {
        dirs.push(dir.join("applications"));
    }
    dirs
}

#[cfg(target_os = "windows")]
pub fn system_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
        dirs.push(appdata.join("Microsoft/Windows/Start Menu/Programs"));
        dirs.push(appdata.join("Microsoft/Windows/Start Menu"));
    }
    if let Some(profile) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
        dirs.push(profile.join("Desktop"));
    }
    if let Some(public) = std::env::var_os("PUBLIC").map(PathBuf::from) {
        dirs.push(public.join("Desktop"));
    }
    dirs
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
pub fn system_dirs() -> Vec<PathBuf> {
    Vec::new()
}

/// The startup call: Ksav's own launchers under the standard places whose
/// target is gone, in this machine's own `PATH` and filesystem.
pub fn system_stale_shortcuts() -> Vec<(PathBuf, PathBuf)> {
    let path_var = std::env::var_os("PATH");
    stale_shortcuts_in(&system_dirs(), path_var.as_deref(), &|p| p.is_file())
}

/// What the shell logs when a launcher's target is gone.
///
/// One sentence, in the same log and the same voice as the stale `ksav://`
/// warning (`scheme.rs`), and it names the remedy `docs/troubleshooting.md`
/// gives: the application cannot rewrite a shortcut, the installer can.
pub fn stale_warning(launcher: &Path, target: &Path) -> String {
    format!(
        "the Ksav shortcut {} points at {}, which is gone — clicking it will not open Ksav. \
         Install the current release again to rewrite the shortcut.",
        launcher.display(),
        target.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ksav-shortcut-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A minimal Shell Link with one LinkInfo: the bytes Windows writes for a
    /// shortcut to a local executable, with optional target ID list and
    /// Unicode strings.
    fn lnk_bytes(base: &str, suffix: &str, idlist: bool, unicode: bool) -> Vec<u8> {
        let mut volume = Vec::new();
        volume.extend_from_slice(&17u32.to_le_bytes()); // VolumeIDSize (header 16 + NUL)
        volume.extend_from_slice(&3u32.to_le_bytes()); // DriveType: fixed
        volume.extend_from_slice(&0x1234_5678u32.to_le_bytes()); // DriveSerialNumber
        volume.extend_from_slice(&16u32.to_le_bytes()); // VolumeLabelOffset
        volume.push(0);

        let mut ansi_base = base.as_bytes().to_vec();
        ansi_base.push(0);
        let mut ansi_suffix = suffix.as_bytes().to_vec();
        ansi_suffix.push(0);
        let utf16 = |s: &str| {
            let mut v: Vec<u8> = s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
            v.extend_from_slice(&0u16.to_le_bytes());
            v
        };
        let wide_base = utf16(base);
        let wide_suffix = utf16(suffix);

        let header_len = if unicode { 0x24usize } else { 0x1Cusize };
        let volume_off = header_len;
        let base_off = volume_off + volume.len();
        let suffix_off = base_off + ansi_base.len();
        let mut link_info_len = suffix_off + ansi_suffix.len();
        let (base_wide_off, suffix_wide_off) = if unicode {
            let b = link_info_len;
            let s = b + wide_base.len();
            link_info_len = s + wide_suffix.len();
            (b, s)
        } else {
            (0, 0)
        };

        let mut info = Vec::new();
        info.extend_from_slice(&(link_info_len as u32).to_le_bytes());
        info.extend_from_slice(&(header_len as u32).to_le_bytes());
        info.extend_from_slice(&1u32.to_le_bytes()); // VolumeIDAndLocalBasePath
        info.extend_from_slice(&(volume_off as u32).to_le_bytes());
        info.extend_from_slice(&(base_off as u32).to_le_bytes());
        info.extend_from_slice(&0u32.to_le_bytes()); // CommonNetworkRelativeLinkOffset
        info.extend_from_slice(&(suffix_off as u32).to_le_bytes());
        if unicode {
            info.extend_from_slice(&(base_wide_off as u32).to_le_bytes());
            info.extend_from_slice(&(suffix_wide_off as u32).to_le_bytes());
        }
        assert_eq!(info.len(), header_len);
        info.extend_from_slice(&volume);
        info.extend_from_slice(&ansi_base);
        info.extend_from_slice(&ansi_suffix);
        if unicode {
            info.extend_from_slice(&wide_base);
            info.extend_from_slice(&wide_suffix);
        }

        let mut out = vec![0u8; 0x4C];
        out[0..4].copy_from_slice(&0x4Cu32.to_le_bytes());
        out[4..20].copy_from_slice(&LNK_CLSID);
        let mut flags = 0x02u32;
        if idlist {
            flags |= 0x01;
        }
        out[20..24].copy_from_slice(&flags.to_le_bytes());
        if idlist {
            // An empty IDList: a 2-byte size of zero. The LinkInfo follows it,
            // which is the shift a reader that ignored the size would miss.
            out.extend_from_slice(&0u16.to_le_bytes());
        }
        out.extend_from_slice(&info);
        out
    }

    #[test]
    fn a_desktop_entry_through_path_is_found_and_a_missing_one_is_stale() {
        let dir = temp("desktop-installed");
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let installed = bin.join("ksav");
        std::fs::write(&installed, "#!/bin/sh\n").unwrap();

        let path_var = std::env::join_paths([bin.as_path()]).unwrap();
        assert_eq!(
            resolve_program("ksav", Some(&path_var)),
            installed,
            "a bare program name is resolved through PATH"
        );
        assert_eq!(
            resolve_program("/opt/ksav/ksav", Some(&path_var)),
            PathBuf::from("/opt/ksav/ksav"),
            "a path as written is not searched for"
        );
        assert_eq!(
            resolve_program("ksav", None),
            PathBuf::from("ksav"),
            "a bare name on no PATH stays the name, and judge finds it missing"
        );

        std::fs::remove_dir_all(&bin).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_desktop_entry_whose_target_is_gone_is_reported_stale() {
        let dir = temp("desktop-stale");
        let apps = dir.join("applications");
        std::fs::create_dir_all(&apps).unwrap();
        let installed = dir.join("ksav-0.1/app");
        std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
        std::fs::write(&installed, "the installed binary").unwrap();
        let desktop = apps.join("Ksav.desktop");
        std::fs::write(
            &desktop,
            format!(
                "[Desktop Entry]\nType=Application\nName=Ksav\nExec={} %U\n",
                installed.display()
            ),
        )
        .unwrap();

        // The target is there: clicking the launcher starts Ksav.
        let works = stale_shortcuts_in(std::slice::from_ref(&apps), None, &|p| p.is_file());
        assert!(
            works.is_empty(),
            "a launcher whose binary exists is not stale: {works:?}"
        );

        // The build tree the launcher names is deleted, as #195 found it.
        std::fs::remove_dir_all(dir.join("ksav-0.1")).unwrap();
        let stale = stale_shortcuts_in(std::slice::from_ref(&apps), None, &|p| p.is_file());
        assert_eq!(stale, vec![(desktop, installed)]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn another_applications_desktop_entry_is_not_ours_to_judge() {
        let dir = temp("desktop-other");
        let apps = dir.join("applications");
        std::fs::create_dir_all(&apps).unwrap();
        std::fs::write(
            apps.join("other.desktop"),
            "[Desktop Entry]\nType=Application\nName=Other\nExec=/opt/other/other %U\n",
        )
        .unwrap();
        assert!(stale_shortcuts_in(std::slice::from_ref(&apps), None, &|_| false).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_quoted_exec_path_and_its_field_codes_are_read_whole() {
        let exec = desktop_entry_exec(
            "[Desktop Entry]\nType=Application\nName=Ksav\n\
             Exec=\"/home/me/Ksav App/app\" %U\n",
        );
        assert_eq!(exec.as_deref(), Some("/home/me/Ksav App/app"));
        // An `Exec=` in another group is not the entry's program.
        assert_eq!(
            desktop_entry_exec("[Desktop Action new]\nExec=ignored\n"),
            None
        );
        assert_eq!(desktop_entry_exec("[Desktop Entry]\nName=Ksav\n"), None);
    }

    /// The Windows half: a `.lnk` into a build tree whose `app.exe` is gone.
    #[test]
    fn a_lnk_pointing_at_a_deleted_build_tree_is_reported_stale() {
        let dir = temp("lnk-stale");
        let start_menu = dir.join("Start Menu/Programs/Ksav");
        std::fs::create_dir_all(&start_menu).unwrap();
        let target = r"C:\Users\me\Videos\Ksav\ksav\app\src-tauri\target\release\app.exe";
        let lnk = start_menu.join("Ksav.lnk");
        std::fs::write(&lnk, lnk_bytes(target, "", false, false)).unwrap();

        let stale = stale_shortcuts_in(std::slice::from_ref(&dir), None, &|_| false);
        assert_eq!(stale, vec![(lnk.clone(), PathBuf::from(target))]);

        // With the executable there, the same shortcut opens Ksav.
        assert!(stale_shortcuts_in(std::slice::from_ref(&dir), None, &|_| true).is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A real `.lnk` usually carries the target-ID list before LinkInfo, and
    /// modern Windows writes the Unicode strings in the larger header.
    #[test]
    fn lnk_reads_the_target_past_an_id_list_and_prefers_unicode() {
        let target = r"C:\Users\me\Ksav\app.exe";
        for (idlist, unicode) in [(true, false), (false, true), (true, true)] {
            let bytes = lnk_bytes(target, "", idlist, unicode);
            assert_eq!(
                lnk_target(&bytes),
                Some(PathBuf::from(target)),
                "idlist={idlist} unicode={unicode}"
            );
        }
        // A suffix is appended to the base path, not read separately.
        let split = lnk_bytes("C:\\Users\\me\\Ksav\\", "app.exe", false, false);
        assert_eq!(
            lnk_target(&split),
            Some(PathBuf::from(r"C:\Users\me\Ksav\app.exe"))
        );
        // Not a Shell Link at all: nothing is claimed.
        assert_eq!(lnk_target(b"not a shortcut"), None);
    }

    #[test]
    fn the_warning_names_both_paths_and_the_remedy() {
        let said = stale_warning(
            Path::new("/home/me/.local/share/applications/Ksav.desktop"),
            Path::new("/home/me/ksav/ksav/app/src-tauri/target/release/app"),
        );
        assert!(said.contains("Ksav.desktop"), "{said}");
        assert!(
            said.contains("/home/me/ksav/ksav/app/src-tauri/target/release/app"),
            "{said}"
        );
        // The same sentence the troubleshooting page tells a writer to look for.
        assert!(said.contains("which is gone"), "{said}");
        assert!(said.contains("Install the current release again"), "{said}");
    }

    #[test]
    fn an_unreadable_launcher_is_not_reported_as_stale() {
        let dir = temp("unreadable");
        let apps = dir.join("applications");
        std::fs::create_dir_all(&apps).unwrap();
        // A Ksav entry with no Exec= line: nothing to judge, so nothing is said.
        std::fs::write(apps.join("Ksav.desktop"), "[Desktop Entry]\nName=Ksav\n").unwrap();
        assert!(stale_shortcuts_in(std::slice::from_ref(&apps), None, &|_| false).is_empty());
        assert_eq!(judge(None, &|_| true), Launch::Unreadable);
        assert_eq!(
            judge(Some(Path::new("/gone/app")), &|_| true),
            Launch::Works
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
