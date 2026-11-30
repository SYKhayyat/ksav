//! Where GLib looks for GSettings schemas, and why every file dialog cares.
//!
//! Opening a document is the one thing this application hands to GTK rather
//! than doing itself: the chooser is GTK's, and GTK asks `GtkSettings` for the
//! size and mode the chooser was last left in. That question creates a
//! `GSettings` object — and when the system has **no schema at all**, creating
//! one is *fatal*:
//!
//! ```text
//! GLib-GIO-ERROR **: No GSettings schemas are installed on the system
//! #6  g_log
//! #7  g_settings_set_property          (libgio)
//! #12 _gtk_file_chooser_get_settings_for_widget   (libgtk-3)
//! #40 gtk_native_dialog_show
//! ```
//!
//! `GLib-GIO-ERROR` is not a warning that can be logged and stepped over, and
//! no `G_DEBUG` setting is involved in making it fatal: `g_log_default_handler`
//! aborts, the process dies of SIGABRT, and the writer sees the window freeze
//! while the dialog is being built and then vanish. It happens on **Open**, on
//! **Import ▸ Word** and on **Import ▸ Org** identically, because all three end
//! in the same GTK file chooser — the first two through GTK's own dialog and the
//! last two through the one WebKitGTK opens for an `<input type="file">`.
//!
//! Nothing Ksav writes appears anywhere: the compile, the autosave and the
//! engine are all innocent, the tab never gets a chance to say anything, and the
//! only trace is a core dump in the desktop's crash handler.
//!
//! # Why this is only a problem for an install that is not from a distro
//!
//! A distro install puts schemas in `/usr/share/glib-2.0/schemas`, which is on
//! GLib's default path, so the question is answerable and nobody ever meets
//! this. A store-based install — Nix, an AppImage, a tarball — ships them
//! *beside the libraries*, under `share/gsettings-schemas/<package>/glib-2.0/
//! schemas`, and they are only visible when a launch wrapper adds the package's
//! `share` to `XDG_DATA_DIRS` (this is what nixpkgs' `wrapGAppsHook` does).
//!
//! Ksav is started four ways — a `.desktop` entry, a `ksav://` deep link, a file
//! argument, and by hand from a shell — and a fix that depends on one of them
//! having gone through a wrapper is a fix that works on the machine it was
//! written on. So the binary checks for itself, at the earliest point in
//! `main`, before anything has created a `GSettings`:
//!
//!   1. `KSAV_GSETTINGS_SCHEMA_DIR` — an explicit answer, for a packager;
//!   2. what the environment already offers (the writer's own theme and font
//!      settings live there, so it is never overridden);
//!   3. beside the executable — `<exe>/../share`, the layout of `bin/ksav` in a
//!      prefix, and `<exe>/share`, the layout of a bundle;
//!   4. beside the GTK the process actually loaded, read out of
//!      `/proc/self/maps` — which is what finds the schemas in a store path
//!      whose absolute location nothing could have known at build time.
//!
//! If none of those answers, the shell says so on stderr rather than letting the
//! writer discover it as a crash. It cannot do more than say so: GLib offers no
//! way to ask "are there schemas?" without aborting, which is the whole reason
//! this is decided from the filesystem and not from a probe.

use std::path::{Path, PathBuf};

/// What a packager sets to answer the question directly.
pub const OVERRIDE: &str = "KSAV_GSETTINGS_SCHEMA_DIR";

/// The variable GLib reads. Set by [`ensure`], never by the writer.
pub const SETTING: &str = "GSETTINGS_SCHEMA_DIR";

/// The library whose `share` holds the file chooser's own schemas.
const GTK_SONAME: &str = "libgtk-3.so.0";

/// The file GLib needs to read a schema directory at all.
const COMPILED: &str = "gschemas.compiled";

/// What [`ensure`] found, so the caller can say it out loud.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The environment already answers; nothing was changed.
    AlreadyVisible,
    /// Schemas found here, and `GSETTINGS_SCHEMA_DIR` now names it.
    Found(PathBuf),
    /// Nothing anywhere. A file dialog will abort the process.
    Nothing,
}

/// Does this directory hold a schema set GLib could read?
///
/// `gschemas.compiled` is what GLib actually loads, so its presence is the real
/// test; the source `.gschema.xml` files beside it are accepted too, because a
/// package that ships them and not the compiled cache is a package whose
/// schemas GLib will find only if something else compiled them — and refusing
/// that directory would be refusing a directory and then aborting anyway.
fn holds_schemas(dir: &Path) -> bool {
    if dir.join(COMPILED).is_file() {
        return true;
    }
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .any(|e| e.file_name().to_string_lossy().ends_with(".gschema.xml"))
        })
        .unwrap_or(false)
}

/// The schema directory in a package's `share`, either layout.
///
/// A distro puts it at `share/glib-2.0/schemas`. Nix and the other store-based
/// installs put each package's own copy apart, under
/// `share/gsettings-schemas/<name>/glib-2.0/schemas`, so that two versions of
/// the same schema cannot collide. GLib's default source understands both; so
/// does this, and for the same reason.
fn schemas_in_share(share: &Path) -> Option<PathBuf> {
    let plain = share.join("glib-2.0").join("schemas");
    if holds_schemas(&plain) {
        return Some(plain);
    }
    let grouped = share.join("gsettings-schemas");
    let mut packages: Vec<PathBuf> = std::fs::read_dir(&grouped)
        .map(|entries| entries.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    // Sorted, so that a machine with two versions of a package answers the same
    // way twice running.
    packages.sort();
    packages
        .into_iter()
        .map(|package| package.join("glib-2.0").join("schemas"))
        .find(|dir| holds_schemas(dir))
}

/// The `share` trees a package root offers — `<root>/share`.
fn share_of(root: &Path) -> Option<PathBuf> {
    let share = root.join("share");
    schemas_in_share(&share).map(|_| share)
}

/// Is a schema directory already on the path GLib reads?
///
/// GLib's rule, exactly: a schema directory is `<entry>/glib-2.0/schemas` for
/// each of `$XDG_DATA_HOME` and the `$XDG_DATA_DIRS` entries, plus whatever
/// `$GSETTINGS_SCHEMA_DIR` names — which is already a list of schema
/// directories and not a list of data dirs.
///
/// It is **not** a search for `gsettings-schemas/*`. That is the layout a
/// package is *stored* in, and a launch wrapper has to put the per-package
/// directory itself on `XDG_DATA_DIRS` for GLib to find it. Reading the glob
/// here as though GLib did would answer "already visible" on precisely the
/// machine where nothing is, which is the machine this module exists for.
fn visible(data_dirs: &[PathBuf], setting: Option<&Path>) -> bool {
    let plain = data_dirs
        .iter()
        .any(|dir| holds_schemas(&dir.join("glib-2.0").join("schemas")));
    let named = setting
        .map(|list| {
            list.to_string_lossy()
                .split(':')
                .filter(|entry| !entry.is_empty())
                .any(|entry| holds_schemas(Path::new(entry)))
        })
        .unwrap_or(false);
    plain || named
}

/// The `share` trees implied by the executable's own location.
fn beside_executable(exe: &Path) -> Vec<PathBuf> {
    let Some(dir) = exe.parent() else {
        return Vec::new();
    };
    let mut shares = vec![dir.join("share")];
    // `<prefix>/bin/ksav` — the schemas are in `<prefix>/share`.
    if let Some(prefix) = dir.parent() {
        shares.push(prefix.join("share"));
    }
    shares
}

/// The `share` tree implied by the GTK library's own location.
///
/// `/…-gtk+3-3.24.52/lib/libgtk-3.so.0` → `/…-gtk+3-3.24.52/share`, which is
/// where that package's `gsettings-schemas` directory is. This is the branch
/// that matters on a store-based system: the path could not be known when the
/// binary was built, and the process's own mappings are the only place that
/// records it.
fn beside_library(library: &Path) -> Option<PathBuf> {
    let lib = library.parent()?; // …/lib
    let root = lib.parent()?; // …/<package>
    share_of(root)
}

/// Is this path `soname`, or a versioned file of it?
///
/// The loader maps `/…/libgtk-3.so.0.2420.32` for `libgtk-3.so.0`, and a check
/// for the bare soname alone matches nothing at all — which this module did
/// once and answered "no schemas found" on a machine where GTK was loaded,
/// mapped, and sitting in the very table it had just read.
fn is_soname(path: &Path, soname: &str) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    name == soname
        || name
            .strip_prefix(soname)
            .is_some_and(|rest| rest.starts_with('.'))
}

/// The first line of `/proc/self/maps` naming `soname`, as a path.
///
/// Pure, and separate, because a mapping table is the one input here that a
/// test cannot produce: the parse is the part that can be wrong, and the
/// unwritable part is reading it.
fn mapped_library(maps: &str, soname: &str) -> Option<PathBuf> {
    maps.lines()
        // `address perms offset dev inode   path` — the path is whatever follows
        // the inode, and it may itself contain spaces.
        .filter_map(|line| {
            let mut fields = line.splitn(6, ' ');
            for _ in 0..5 {
                fields.next()?;
            }
            let path = Path::new(fields.next()?.trim());
            is_soname(path, soname).then(|| path.to_path_buf())
        })
        .next()
}

/// The decision [`ensure`] makes, with every input it was made from.
///
/// Effectful only in the last step (`ensure` itself) so that a test can put a
/// schema directory in a temporary tree and check that it is found, or that an
/// environment which already has one is left alone.
fn decide(
    override_dir: Option<&Path>,
    data_dirs: &[PathBuf],
    setting: Option<&Path>,
    exe: Option<&Path>,
    maps: &str,
) -> Outcome {
    if let Some(dir) = override_dir.filter(|dir| holds_schemas(dir)) {
        return Outcome::Found(dir.to_path_buf());
    }
    if visible(data_dirs, setting) {
        return Outcome::AlreadyVisible;
    }
    let mut candidates: Vec<PathBuf> = exe.map(beside_executable).unwrap_or_default();
    if let Some(library) = mapped_library(maps, GTK_SONAME) {
        if let Some(share) = beside_library(&library) {
            candidates.push(share);
        }
    }
    match candidates
        .into_iter()
        .find_map(|share| schemas_in_share(&share))
    {
        Some(dir) => Outcome::Found(dir),
        None => Outcome::Nothing,
    }
}

/// The `share` directories the environment offers GLib.
fn environment_shares() -> Vec<PathBuf> {
    let mut shares: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("XDG_DATA_HOME") {
        shares.push(PathBuf::from(home));
    } else if let Some(home) = std::env::var_os("HOME") {
        shares.push(PathBuf::from(home).join(".local").join("share"));
    }
    // `XDG_DATA_DIRS`' own default, so that an environment which sets nothing
    // is read the way GLib reads it.
    let dirs = std::env::var_os("XDG_DATA_DIRS")
        .map(|v| v.to_string_lossy().into_owned())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".to_string());
    shares.extend(
        dirs.split(':')
            .filter(|entry| !entry.is_empty())
            .map(PathBuf::from),
    );
    shares
}

/// Make the file dialogs answerable, and say what was done.
///
/// Sets `GSETTINGS_SCHEMA_DIR` when it finds schemas and the environment had
/// none — before the first `GSettings` exists, which is why it runs from `main`
/// and not from a `setup` closure.
pub fn ensure() -> Outcome {
    let mapped = std::fs::read_to_string("/proc/self/maps").unwrap_or_default();
    let exe = std::env::current_exe().ok();
    let setting = std::env::var_os(SETTING).map(PathBuf::from);
    let outcome = decide(
        std::env::var_os(OVERRIDE).map(PathBuf::from).as_deref(),
        &environment_shares(),
        setting.as_deref(),
        exe.as_deref(),
        &mapped,
    );
    if let Outcome::Found(dir) = &outcome {
        std::env::set_var(SETTING, dir);
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ksav-schemas-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a temporary directory");
        dir
    }

    fn with_compiled(dir: &Path) -> PathBuf {
        std::fs::create_dir_all(dir).expect("a schema directory");
        std::fs::write(dir.join(COMPILED), b"GVariant").expect("a compiled cache");
        dir.to_path_buf()
    }

    #[test]
    fn a_schema_directory_is_recognised_by_its_compiled_cache_or_its_sources() {
        let root = temp("recognise");
        let compiled = with_compiled(&root.join("compiled"));

        let sources = root.join("sources");
        std::fs::create_dir_all(&sources).expect("a source directory");
        std::fs::write(
            sources.join("org.gtk.Settings.FileChooser.gschema.xml"),
            b"<schema/>",
        )
        .expect("a schema source");
        let empty = root.join("empty");
        std::fs::create_dir_all(&empty).expect("an empty directory");
        assert!(holds_schemas(&compiled));
        assert!(holds_schemas(&sources));
        assert!(!holds_schemas(&empty));
        assert!(!holds_schemas(&root.join("missing")));
    }

    #[test]
    fn both_layouts_of_a_share_tree_are_read() {
        let share = temp("layouts");
        // A distro: share/glib-2.0/schemas.
        let distro = with_compiled(&share.join("distro").join("glib-2.0").join("schemas"));
        assert_eq!(schemas_in_share(&share.join("distro")), Some(distro));
        // A store: share/gsettings-schemas/<package>/glib-2.0/schemas.
        let store = with_compiled(
            &share
                .join("store")
                .join("gsettings-schemas")
                .join("gtk+3-3.24.52")
                .join("glib-2.0")
                .join("schemas"),
        );
        assert_eq!(schemas_in_share(&share.join("store")), Some(store));
        // A share with neither is not a share that has schemas.
        assert_eq!(schemas_in_share(&share.join("nothing-here")), None);
    }

    #[test]
    fn a_library_names_the_schemas_beside_it() {
        let root = temp("beside");
        let library = root
            .join("nix")
            .join("store")
            .join("abc-gtk+3-3.24.52")
            .join("lib")
            .join("libgtk-3.so.0");
        let package = root.join("nix").join("store").join("abc-gtk+3-3.24.52");
        with_compiled(
            &package
                .join("share")
                .join("gsettings-schemas")
                .join("gtk+3-3.24.52")
                .join("glib-2.0")
                .join("schemas"),
        );
        assert_eq!(beside_library(&library), Some(package.join("share")));
        assert_eq!(schemas_in_share(&root.join("nowhere")), None);
    }

    #[test]
    fn the_gtk_mapping_is_found_in_a_maps_table_and_nothing_else_is() {
        let maps = "\
7f00-7f01 r--p 00000000 fd:01 12345  /nix/store/abc-glib-2.88.3/lib/libgio-2.0.so.0
7f01-7f02 r-xp 00001000 fd:01 23456  /nix/store/mijaaxa13nv1h754xdic87f31z3mnbc6-gtk+3-3.24.52/lib/libgtk-3.so.0.2420.32
7f02-7f03 r--p 00002000 fd:01 23456  /nix/store/mijaaxa13nv1h754xdic87f31z3mnbc6-gtk+3-3.24.52/lib/libgtk-3.so.0.2420.32
7f03-7f04 r--p 00000000 00:00 0  [heap]
";
        // The versioned file name, which is what the loader actually maps.
        assert_eq!(
            mapped_library(maps, GTK_SONAME),
            Some(PathBuf::from(
                "/nix/store/mijaaxa13nv1h754xdic87f31z3mnbc6-gtk+3-3.24.52/lib/libgtk-3.so.0.2420.32"
            ))
        );
        // The bare soname is still the same library.
        let bare = "7f00-7f01 r--p 0 fd:01 1  /opt/gtk/lib/libgtk-3.so.0\n";
        assert_eq!(
            mapped_library(bare, GTK_SONAME),
            Some(PathBuf::from("/opt/gtk/lib/libgtk-3.so.0"))
        );
        assert_eq!(mapped_library(maps, "libgtk-4.so.1"), None);
        // A soname that is a whole component shorter is the same library seen
        // through a development symlink, and is answered rather than refused.
        assert_eq!(
            mapped_library(maps, "libgtk-3.so"),
            mapped_library(maps, GTK_SONAME)
        );
        // A different ABI is not.
        assert_eq!(mapped_library(maps, "libgtk-3.so.1"), None);
        assert_eq!(mapped_library("", GTK_SONAME), None);
        // A path with a space in it is still one field, because only the first
        // five columns are split.
        let awkward = "7f00-7f01 r--p 0 fd:01 1  /odd path/libgtk-3.so.0.2420.32";
        assert_eq!(
            mapped_library(awkward, GTK_SONAME),
            Some(PathBuf::from("/odd path/libgtk-3.so.0.2420.32"))
        );
    }

    #[test]
    fn an_environment_that_already_answers_is_left_alone() {
        // The writer's theme and font live in whichever schema set the
        // environment provides; replacing it with a copy found beside a library
        // would change how their documents look.
        let root = temp("visible");
        let data_dir = root.join("data");
        with_compiled(&data_dir.join("glib-2.0").join("schemas"));
        let beside = with_compiled(&root.join("share").join("glib-2.0").join("schemas"));
        assert_eq!(
            decide(
                None,
                &[data_dir],
                None,
                Some(&root.join("bin").join("ksav")),
                ""
            ),
            Outcome::AlreadyVisible,
            "{} exists but must not be chosen over the environment's own",
            beside.display()
        );
        // `GSETTINGS_SCHEMA_DIR` already naming a schema directory counts too —
        // that is GLib's own list, not a data dir.
        assert_eq!(
            decide(None, &[], Some(&beside), None, ""),
            Outcome::AlreadyVisible
        );
    }

    /// The layout a package is *stored* in is not the layout GLib *searches*.
    ///
    /// `share/gsettings-schemas/<package>/glib-2.0/schemas` is how Nix and the
    /// AppImage-style builds keep schemas, and a wrapper has to put the
    /// per-package directory itself on `XDG_DATA_DIRS`. Reading the glob as a
    /// data dir — the mistake this test exists to prevent — answers "already
    /// visible" on exactly the machine this module is for, and then the dialog
    /// aborts anyway.
    #[test]
    fn a_stored_package_layout_on_the_data_path_is_not_visible_to_glib() {
        let root = temp("glob");
        let share = root.join("gtk+3-3.24.52").join("share");
        let schemas = with_compiled(
            &share
                .join("gsettings-schemas")
                .join("gtk+3-3.24.52")
                .join("glib-2.0")
                .join("schemas"),
        );
        // The package's `share` is not a data dir GLib can read…
        assert_eq!(
            decide(None, std::slice::from_ref(&share), None, None, ""),
            Outcome::Nothing
        );
        // …but the per-package directory beside it is, and then nothing is done.
        assert_eq!(
            decide(
                None,
                &[share.join("gsettings-schemas").join("gtk+3-3.24.52")],
                None,
                None,
                ""
            ),
            Outcome::AlreadyVisible
        );
        // And finding it is exactly what the same tree is for.
        assert!(schemas.is_dir());
    }

    #[test]
    fn nothing_anywhere_is_answered_honestly_rather_than_guessed() {
        let root = temp("nothing");
        assert_eq!(
            decide(None, &[], None, Some(&root.join("bin").join("ksav")), ""),
            Outcome::Nothing
        );
        // An override that names a directory with no schemas is not an answer
        // either, and is not passed on to GLib.
        assert_eq!(
            decide(
                Some(&root.join("empty")),
                &[],
                None,
                Some(&root.join("bin").join("ksav")),
                ""
            ),
            Outcome::Nothing
        );
    }

    #[test]
    fn the_explicit_override_wins_over_everything_else() {
        let root = temp("override");
        let chosen = with_compiled(&root.join("chosen").join("glib-2.0").join("schemas"));
        // Even with a share the environment already provides, an explicit answer
        // is the packager's, and is obeyed.
        assert_eq!(
            decide(Some(&chosen), &[root.join("provided")], None, None, ""),
            Outcome::Found(chosen)
        );
        // Beside the executable, when there is nothing else.
        let beside = with_compiled(
            &root
                .join("prefix")
                .join("share")
                .join("glib-2.0")
                .join("schemas"),
        );
        assert_eq!(
            decide(
                None,
                &[],
                None,
                Some(&root.join("prefix").join("bin").join("ksav")),
                ""
            ),
            Outcome::Found(beside)
        );
    }

    /// The last resort: a store path nobody could have known at build time,
    /// read out of the process's own mappings.
    #[test]
    fn the_gtk_mapping_is_what_is_used_when_nothing_else_answers() {
        let root = temp("mapped");
        let package = root.join("store").join("abc-gtk+3-3.24.52");
        let schemas = with_compiled(
            &package
                .join("share")
                .join("gsettings-schemas")
                .join("gtk+3-3.24.52")
                .join("glib-2.0")
                .join("schemas"),
        );
        let library = package.join("lib").join("libgtk-3.so.0");
        let maps = format!("7f00-7f01 r-xp 0 fd:01 1  {}\n", library.display());
        assert_eq!(
            decide(None, &[], None, None, &maps),
            Outcome::Found(schemas)
        );
    }
}
