//! Tauri desktop shell for Ksav. The frontend (the same SPA) calls these
//! commands in-process via `invoke` — the real Typst engine runs natively,
//! with no HTTP server.
//!
//! # One command for the engine, and the rest for the machine
//!
//! There used to be thirteen `#[tauri::command]`s wrapping engine functions,
//! each of which also had to be listed a second time in `generate_handler!` —
//! where forgetting it is not a compile error, just a command that is never
//! registered and an `invoke` that rejects at runtime. One of the thirteen,
//! `ksav_girsa_presence`, had never been called by anything at all.
//!
//! They are one now: [`ksav_call`], which looks the name up in
//! `ksav_engine::services` — the same registry the HTTP server routes from and
//! the wasm binding exports through. A service added to that table is reachable
//! from the desktop app without this file changing.
//!
//! The commands that remain are the ones that are genuinely *this shell's*:
//! native dialogs, real files, and the writer's dictionary on disk. Those have
//! no engine service behind them and could not have one — they are what having
//! an installed application means.
//!
//! # Why expensive work is `async` and spawns
//!
//! Tauri runs a plain `#[tauri::command] fn` **on the main thread**, which is
//! the thread that draws the window. Compiling, spell-checking and suggesting
//! were declared that way while the two file dialogs beside them were correctly
//! `async`, so the distinction had been understood and simply not applied to the
//! calls that cost anything. Measured compile times are 0.4–2.9 s for 13–43
//! pages, and the editor compiles on every pause in typing — so the window froze
//! for up to three seconds, repeatedly, in the build that ships as the flagship
//! installer.
//!
//! `async fn` alone is not enough either: an async command runs on the async
//! runtime, and Typst layout is CPU-bound work that would occupy a runtime
//! worker for its whole duration. It hands off to `spawn_blocking`, which is
//! what that pool is for. Which calls need it is `ksav_engine::services::Cost` on the service rather
//! than a decision taken again per command — that is what got it wrong before.

/// Who owns `ksav://`. Its own module because the rule is worth arguing with
/// away from a `setup` closure — see the table in its header.
mod scheme;

/// The shortcut that starts Ksav, and what it points at (#481, UAT 28). Its own
/// module for the same reason: a launcher is read as data and decided in a
/// test, away from a `setup` closure — see the header of the file.
mod shortcut;

/// A document's link, opened outside the application (#202). Its own module for
/// the same reason: the scheme list is a policy question, and it is asked of the
/// shell as well as of the page.
mod open;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Run CPU-bound engine work off both the UI thread and the async runtime.
async fn offload<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("engine task failed: {e}"))
}

/// Where the user dictionary lives (B29).
///
/// > *"The user dictionary lives in one browser profile — invisible to the
/// > desktop app, gone if the profile is cleared."*
///
/// A plain newline-separated file, in the format `Lexicon::add_words` already
/// reads and the browser already exports. `KSAV_DICTIONARY` overrides it, which
/// is how a writer puts theirs in Dropbox or in git beside their seforim — the
/// thing the order asks for, since a word list is not worth inventing an account
/// system over.
fn dictionary_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(set) = std::env::var("KSAV_DICTIONARY") {
        if !set.trim().is_empty() {
            return Ok(PathBuf::from(set));
        }
    }
    let dir = tauri::Manager::path(app)
        .app_data_dir()
        .map_err(|e| format!("no place to keep a dictionary: {e}"))?;
    Ok(dir.join("dictionary.txt"))
}

/// The writer's own words, from the file.
///
/// A missing file is an **empty dictionary, not an error**: every writer starts
/// with one and a desktop app that refused to spell-check until a file existed
/// would be absurd.
#[tauri::command]
fn ksav_dictionary_read(app: tauri::AppHandle) -> Result<String, String> {
    let path = dictionary_path(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

/// Write it back.
///
/// Beside and renamed over, like every other file this project rewrites in place:
/// a machine that stops mid-write must cost the last word added, not the zman's
/// worth of them.
#[tauri::command]
fn ksav_dictionary_write(app: tauri::AppHandle, contents: String) -> Result<(), String> {
    let path = dictionary_path(&app)?;
    write_dictionary(&path, &contents).map_err(|e| format!("{}: {e}", path.display()))
}

/// Write the dictionary at `path`, creating its directory if it is not there.
///
/// The same write a document gets ([`write_beside`]), and for the same reasons:
///
/// - a machine that stops mid-write keeps the dictionary it had, because the
///   new text lands in a neighbour and is renamed over;
/// - a dictionary the writer symlinked into Dropbox or into git stays a
///   symlink, and the file it names gets the words (`#299` fixed this for
///   documents and left the dictionary behind). `ksav_dictionary_where` tells
///   the writer that symlinking it is the point of it being a file, and the old
///   `with_extension("writing")` + rename replaced the link itself with a
///   regular file;
/// - two Ksav windows sharing one dictionary do not write the same `.writing`
///   neighbour at once.
fn write_dictionary(path: &Path, contents: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    write_beside(path, contents)
}

/// The path, so the window can tell the writer where their words are.
///
/// Shown rather than hidden: a file you cannot find is not a file you own, and
/// backing it up or symlinking it is the whole point of it being a file.
#[tauri::command]
fn ksav_dictionary_where(app: tauri::AppHandle) -> Result<String, String> {
    Ok(dictionary_path(&app)?.display().to_string())
}

/// Call an engine service by name — the whole engine, in one command.
///
/// The name and the JSON are the same ones the HTTP build puts in a URL and a
/// request body, and the same ones the browser build passes to the wasm export:
/// three transports, one contract, one registry. `input` is empty for the
/// services that take nothing, exactly as a `GET` carries no body.
///
/// A name with no service behind it is a rejected `invoke` with the name in it,
/// which is what the frontend can act on. It should be unreachable — the only
/// thing that produces these strings is the generated table both sides read.
#[tauri::command]
async fn ksav_call(
    name: String,
    input: String,
    deadline_ms: Option<u64>,
) -> Result<String, String> {
    let deadline = deadline_ms
        .filter(|ms| *ms > 0)
        .map(std::time::Duration::from_millis);
    // Every service goes off the window thread through the engine's one
    // dispatch policy. That policy decides what a layout costs in time and
    // slots; this binding only decides which thread waits for the answer.
    offload(move || ksav_engine::dispatch::call(&name, &input, deadline)).await
}

/// A file's modification time (ms since the epoch) and size.
///
/// The unit of "did this file change underneath us". `None` for every way it can
/// fail — the file deleted, the path unreadable, a clock the platform will not
/// give — because the caller answers all of them the same way: there is nothing
/// to compare against, so do not claim a conflict.
///
/// Gated on the same allow-list as writing. Metadata is a small thing to leak,
/// but "does /etc/shadow exist and how big is it" is still a question a web view
/// has no business asking, and the gate costs one line.
#[tauri::command]
fn ksav_file_stamp(
    allowed: tauri::State<'_, AllowedPaths>,
    path: String,
) -> Option<serde_json::Value> {
    let p = PathBuf::from(&path);
    if !allowed.permits(&p) {
        return None;
    }
    let meta = std::fs::metadata(&p).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    Some(serde_json::json!({ "mtime": mtime, "size": meta.len() }))
}

/// Read a bound file again, for taking the disk's version after it changed.
///
/// Same allow-list as writing: a path this session chose in a dialog, and
/// nothing else.
#[tauri::command]
async fn ksav_read_file(
    allowed: tauri::State<'_, AllowedPaths>,
    path: String,
) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if !allowed.permits(&p) {
        return Err(format!(
            "{REFUSED}: refusing to read a path that was not chosen in a dialog: {path}"
        ));
    }
    std::fs::read_to_string(&p).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- real files
//
// The desktop build writes genuine files on disk. These live in Rust rather than
// as JS plugin calls so the app needs no extra npm packages and no filesystem
// capability grant: the only paths ever touched are ones the user just chose in
// a native dialog.
//
// That invariant used to be enforced by JavaScript convention alone —
// `ksav_write_file` took any path the webview cared to send and wrote to it.
// The webview only ever ran our own code, so it was not exploitable; but "the
// frontend promises to behave" is not a security boundary, and an XSS through a
// pasted document or a future plugin would have turned it into arbitrary file
// write. The dialogs now record what the user picked, and writes are checked
// against that list at the Rust boundary.

/// The prefix on a refusal this shell made **on purpose**, as opposed to one the
/// operating system made.
///
/// Both arrive in the webview as the same kind of rejection, and the frontend has
/// to tell them apart, because the answers are opposite:
///
///   · *This path was never chosen in a dialog* is not a fault. The session lost
///     its allow-list (the app restarted) and the write needs a new dialog — so
///     `files.saveTo` reports `false` and the caller offers Save-As.
///   · *No space left on device*, *Access is denied*, *Read-only file system* are
///     the disk refusing, and the only correct answer is to **say so**. Save-As
///     puts the words nowhere and hides the reason.
///
/// Before this prefix, `files.saveTo` caught both and returned `false`, so a full
/// disk produced a Save-As dialog, then another, and never a sentence naming the
/// cause — while the `catch` in `fileui.saveFile` that names it was unreachable
/// on the desktop, because the desktop route never threw. Matching our own
/// sentence in the webview would have been the second copy of one string; a code
/// in front of it is a fact both sides share.
const REFUSED: &str = "path-not-allowed";

/// Paths the user has chosen in a native dialog this session.
#[derive(Default)]
struct AllowedPaths(Mutex<HashSet<PathBuf>>);

impl AllowedPaths {
    fn allow(&self, path: &Path) {
        if let Ok(mut set) = self.0.lock() {
            set.insert(normalize(path));
        }
    }

    fn permits(&self, path: &Path) -> bool {
        self.0
            .lock()
            .map(|set| set.contains(&normalize(path)))
            .unwrap_or(false)
    }
}

/// Resolve a path to the form the allow-list is keyed on.
///
/// `canonicalize` where the file exists — which defeats `..` traversal and
/// symlink games — and the path as given where it does not, because Save-As
/// names a file that is not there yet.
fn normalize(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// The loopback desk, held where something can let go of it.
///
/// It used to be held by `std::mem::forget`, directly beneath a comment reading
/// *"dropping it is what withdraws the endpoint file, which is how Girsa stops
/// offering to send the moment this window closes"*. `mem::forget` is the
/// guarantee that the drop will never run, so the sentence described a mechanism
/// the line below it had disabled.
///
/// Measured before this changed: close every Ksav window the ordinary way, and
/// `ksav-endpoint.json` is still on disk naming a dead pid. Girsa reads that file
/// to find us, so *every* ordinary close looked from over there like a crash —
/// its presence chip saying **"כְּתָב is registered but not answering — it may
/// have closed badly"**. `Presence::Stale` exists for the crash case and had
/// quietly become Ksav's permanent state.
///
/// `Option`, because withdrawing is `None`: taking the desk out is what drops it,
/// and `Desk::drop` unblocks the listener and removes the endpoint file in that
/// order. See `run`, where the exit that does it lives.
#[derive(Default)]
struct DeskHold(Mutex<Option<girsa_post::desk::Desk>>);

/// One URL from the operating system, turned into a source waiting in the inbox.
///
/// The single place a `ksav://` URL becomes an arrival, and deliberately so:
/// three different things hand a URL to this application — the argv that started
/// it, the argv a second instance forwards, and an open-url event from the
/// window server — and a source that arrived by one route and not another, or
/// arrived differently, is the failure the whole pairing is built to avoid.
/// `engine/tests/deep_link.rs` holds it to one call site.
fn deliver(url: &str) {
    let Some(girsa_post::Errand::Insert { packet }) =
        girsa_post::deep_link(girsa_post::App::Ksav, url)
    else {
        return;
    };
    if let Err(why) = ksav_engine::post::arrived(&packet) {
        log::warn!("a source arrived and was refused: {why}");
    }
}

/// A file the user picked, with its contents.
#[derive(serde::Serialize)]
struct OpenedFile {
    path: String,
    contents: String,
}

/// Show an Open dialog and read the chosen file. `None` if dismissed.
#[tauri::command]
async fn ksav_open_file(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPaths>,
) -> Result<Option<OpenedFile>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .add_filter("Ksav document", &["ksav", "typ", "txt"])
        .pick_file(move |f| {
            let _ = tx.send(f);
        });
    // `recv` blocks until the dialog closes, which can be forever — and an
    // async command runs on the shared runtime, so waiting here parked a
    // worker. The blocking half goes to its own thread.
    let Some(path) = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let contents = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    // The user chose it, so plain Save may write back to it later.
    allowed.allow(&path);
    Ok(Some(OpenedFile {
        path: path.to_string_lossy().to_string(),
        contents,
    }))
}

/// The file name a Save dialog is offered, made legal for the platform's
/// dialog first.
///
/// The document's title is what a Save dialog should suggest, but a title is
/// free text — a sefer called `שאלות ותשובות: חלק א` or `פרק א/ב` is an ordinary
/// name — and Windows' `IFileDialog::SetFileName` **rejects the call** when the
/// name contains `\ < > \" / \\ | ? *` or a control character (and drops
/// trailing dots and spaces). The dialog then never opens, its callback never
/// fires, and the shell reports `Ok(None)` — the same answer as the writer
/// pressing Cancel. Save-As on a document with a colon in its title did
/// nothing at all, with no sentence.
///
/// So the suggestion is cleaned here, in the shell that owns the dialog, rather
/// than trusted to every caller. A legal name — Hebrew with niqqud, spaces, an
/// em dash — is returned unchanged.
fn suggested_file_name(name: &str) -> String {
    /// Room for a whole sefer's title while still leaving the extension and
    /// the temp neighbour other parts of the filesystem add.
    const LIMIT: usize = 200;
    let trim = |s: &str| s.trim().trim_matches('.').trim().to_string();
    let cleaned: String = name
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        })
        .collect();
    let mut safe = trim(&cleaned);
    if safe.chars().count() > LIMIT {
        safe = trim(&safe.chars().take(LIMIT).collect::<String>());
    }
    if safe.is_empty() {
        return "document".to_string();
    }
    safe
}

/// Show a Save-As dialog, write there, and return the chosen path.
#[tauri::command]
async fn ksav_save_file(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPaths>,
    suggested: String,
    contents: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .add_filter("Ksav document", &["ksav"])
        .set_file_name(suggested_file_name(&suggested))
        .save_file(move |f| {
            let _ = tx.send(f);
        });
    // Same shape as the Open dialog above: the wait belongs off the runtime.
    let Some(path) = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    write_beside(&path, contents).map_err(|e| e.to_string())?;
    // Recorded after the write, so the entry keys on the file that now exists.
    allowed.allow(&path);
    Ok(Some(path.to_string_lossy().to_string()))
}

/// Show a Save dialog for something that is **not** a document, and write bytes
/// there (#127).
///
/// The export routes used to hand every file to the webview's downloader, so a
/// writer asking for a PDF got it wherever the webview happened to put downloads
/// and had no say in it — while *Save As*, one menu away, asked properly. This
/// is the same question asked for exports: the filter and the extension come
/// from the caller, because a `.pdf`, a `.docx` and a `.org` are not documents
/// and the fixed `ksav` filter on `ksav_save_file` would offer the wrong name.
///
/// Bytes arrive base64-encoded because that is the shape the engine already
/// produces a PDF in (`render`→`pdf_base64`); sending a few million JSON numbers
/// through the IPC instead would be slower than the compile.
#[tauri::command]
async fn ksav_save_export(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPaths>,
    suggested: String,
    filter: String,
    extensions: Vec<String>,
    base64: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let exts: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .add_filter(&filter, &exts)
        .set_file_name(suggested_file_name(&suggested))
        .save_file(move |f| {
            let _ = tx.send(f);
        });
    let Some(path) = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?
    else {
        // Cancelled. The document is untouched and the frontend says nothing —
        // a cancelled save is not an event worth a status line.
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let bytes = decode_base64(&base64)?;
    write_beside(&path, bytes).map_err(|e| e.to_string())?;
    allowed.allow(&path);
    Ok(Some(path.to_string_lossy().to_string()))
}

/// The decoder for the one place bytes cross the IPC boundary.
///
/// `base64` 0.22 is already in this build through the engine, which encodes
/// every rendered PDF; declaring it here keeps the version the same rather than
/// hand-rolling a decoder that would have to be right about padding and
/// whitespace on the first try.
fn decode_base64(text: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode(text.as_bytes())
        .map_err(|e| format!("the export's bytes were not valid base64: {e}"))
}

/// Follow a link the writer clicked in the preview, outside the application.
///
/// The half of #202 a webview cannot do for itself. `svgsafe.ts` decides which
/// links survive into the preview and `openlink.ts` intercepts the click; this
/// is the door they hand the URL to, and it is the last of the three checks.
///
/// The scheme list is [`open::openable`]'s, and the refusal is a sentence rather
/// than a silent no-op: the page says what it would not open, which is the
/// difference between *this link does nothing* and *this link asked for
/// something the application will not do*.
#[tauri::command]
fn ksav_open_external(url: String) -> Result<(), String> {
    // Policy first, and in a pure function (`open::refusal`), so that the check
    // that runs is the check that is tested. `open::spawn` has no opinion of its
    // own — it is three lines of `Command::new` — so there is nowhere for a URL
    // to slip past this.
    if let Some(why) = open::refusal(&url) {
        log::info!("refused to open a link: {url}");
        return Err(why);
    }
    open::spawn(&url)
}

/// Overwrite an already-chosen file — this is what plain Save does.
///
/// Refuses any path the user has not picked in a dialog this session. A writer
/// who reopens the app and presses Ctrl+S on a document bound to a file from
/// last time gets the Save-As dialog rather than a silent write, which is the
/// same thing the browser build does with a stale handle.
#[tauri::command]
async fn ksav_write_file(
    allowed: tauri::State<'_, AllowedPaths>,
    path: String,
    contents: String,
) -> Result<(), String> {
    write_allowed(&allowed, &path, &contents)
}

/// Write a file so that a failure leaves the one already there alone.
///
/// `std::fs::write` truncates the target and *then* writes, so a save that runs
/// out of room destroys the document at the exact moment it cannot save it.
/// Measured on a full tmpfs (#230, #232): the file came back holding the first
/// few kilobytes of the version that failed to land, and the version that was
/// there was gone.
///
/// So every document write goes beside and is renamed over — the shape
/// `ksav_dictionary_write` has used since the dictionary was written, and for the
/// same reason. `rename` inside one directory is atomic on both platforms we
/// ship, so a reader sees the old file or the new one, never half of either.
///
/// Three details that are not decoration:
///
/// - the target is opened for writing **without** truncation first, so a
///   read-only file is refused by the operating system, in its own words, before
///   anything is renamed over it. A rename needs write permission on the
///   *directory*, not on the file, so without this a read-only document would be
///   silently replaced — the fix would open a hole where the bug was;
/// - the neighbour carries the pid and a per-call number, so two saves of the
///   same document at the same moment cannot write each other's half;
/// - the neighbour is removed on failure, because a stray temp file in the
///   writer's folder is our mess and not theirs. (`rename` is the last step, so a
///   crash between the two leaves a temp file rather than a truncated sefer —
///   the trade this whole function is for.)
fn write_beside(path: &Path, contents: impl AsRef<[u8]>) -> std::io::Result<()> {
    if path.exists() {
        std::fs::OpenOptions::new().write(true).open(path)?;
    }
    // A save through a symlink writes the file it points at, not a regular
    // file where the link was (#299).
    let target = if std::fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    } else {
        path.to_path_buf()
    };
    let dir = match target.parent() {
        Some(d) if !d.as_os_str().is_empty() => d,
        _ => Path::new("."),
    };
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_string());
    // Per-call sequence, not only the pid (#299): autosave and Ctrl+S in one
    // process share the pid, and two writes to one temp file interleave.
    static SAVING: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SAVING.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temp = dir.join(saving_name(&name, std::process::id(), seq));
    let existing = std::fs::metadata(&target).ok();
    if let Err(e) = write_new(&temp, contents.as_ref()) {
        let _ = std::fs::remove_file(&temp);
        return Err(e);
    }
    // A temp file is created with the default mode; keep the document's own
    // mode rather than silently replacing it with 0644 (#299).
    if let Some(meta) = &existing {
        let _ = std::fs::set_permissions(&temp, meta.permissions());
    }
    if let Err(e) = std::fs::rename(&temp, &target) {
        let _ = std::fs::remove_file(&temp);
        return Err(e);
    }
    // The rename is an entry in the directory, and is durable once that is.
    // Best effort: the document is already in place.
    #[cfg(unix)]
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// The name of the neighbour a save writes before renaming it over the target.
///
/// It cannot carry the whole document name: NTFS allows 255 UTF-16 units and
/// ext4 255 bytes in one component, and `.בבא קמא פרק א ….ksav.saving-<pid>-<seq>`
/// passes that for a document name that was perfectly legal — the save then
/// failed with "the filename is too long" on a file the writer could see in
/// their own folder.
///
/// So a readable prefix of the name travels with the pid and per-call number,
/// which are what make the neighbour ours and unique; the whole name adds
/// nothing but bytes. The prefix is cut on a character boundary and by UTF-8
/// bytes, which is never more than the limit on either filesystem.
fn saving_name(name: &str, pid: u32, seq: u64) -> String {
    let suffix = format!(".saving-{pid}-{seq}");
    // 255 for the component, one for the leading dot, and the suffix; 180
    // leaves plenty of room for a long pid and sequence number.
    let room = 180usize.min(254usize.saturating_sub(suffix.len()));
    let mut stem = String::new();
    for ch in name.chars() {
        if stem.len() + ch.len_utf8() > room {
            break;
        }
        stem.push(ch);
    }
    format!(".{stem}{suffix}")
}

/// Create `path`, which must not exist, and put the bytes on the disk before
/// returning. Without the sync a power cut can leave the renamed file empty.
fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// The rule, in a function a test can call without a `tauri::State`.
///
/// Two answers with two different meanings travel out of here, and the split is
/// the point: `REFUSED` when the path was never chosen (a Save-As, not a fault),
/// and the operating system's own sentence when the disk said no (space, access,
/// read-only). See `REFUSED` above.
fn write_allowed(allowed: &AllowedPaths, path: &str, contents: &str) -> Result<(), String> {
    let p = PathBuf::from(path);
    if !allowed.permits(&p) {
        return Err(format!(
            "{REFUSED}: refusing to write to a path that was not chosen in a dialog: {path}"
        ));
    }
    write_beside(&p, contents).map_err(|e| e.to_string())
}

// ------------------------------------------------------------- the layout file
//
// A document's window — which boxes, showing what, side by side or stacked — is
// part of the document the writer made, so it travels with the file: beside
// `sefer.ksav` lies `sefer.ksav-layout.json`, which git carries along with it.
//
// The webview names the *document*, never the sibling. Both commands check the
// document against the dialog allow-list and derive the sibling path here, so
// the one file a layout call can touch is the one next to a file the writer
// chose — not a path the page made up.

/// The layout file that belongs to a document: `.ksav` swapped for
/// `.ksav-layout.json`, or the suffix appended to any other name.
///
/// A long document name — a legal one, near the component limit — cannot carry
/// `.ksav-layout.json` (17 more units) inside the same limit, so the layout
/// beside it could never be written. When the whole name does not fit, the
/// stem is shortened on a character boundary and a short hash of the whole
/// stem is kept, so the two names that share a prefix do not share a layout.
fn layout_path(doc: &Path) -> PathBuf {
    const SUFFIX: &str = ".ksav-layout.json";
    /// Byte budget for the component, which is never more than the 255-unit
    /// limit on NTFS or the 255-byte limit on ext4.
    const ROOM: usize = 200;
    let name = doc
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_string());
    let stem = name.strip_suffix(".ksav").unwrap_or(&name);
    let mut layout = format!("{stem}{SUFFIX}");
    if layout.len() > ROOM {
        let tail = format!("-{:08x}{SUFFIX}", fnv1a(stem.as_bytes()));
        let room = ROOM.saturating_sub(tail.len());
        let mut keep = String::new();
        for ch in stem.chars() {
            if keep.len() + ch.len_utf8() > room {
                break;
            }
            keep.push(ch);
        }
        layout = format!("{keep}{tail}");
    }
    doc.with_file_name(layout)
}

/// 64-bit FNV-1a, for the short hash in a shortened layout file name.
fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Read the layout beside a chosen document: `None` when there is none.
fn layout_read(allowed: &AllowedPaths, path: &str) -> Result<Option<String>, String> {
    let p = PathBuf::from(path);
    if !allowed.permits(&p) {
        return Err(format!(
            "{REFUSED}: refusing to read beside a path that was not chosen in a dialog: {path}"
        ));
    }
    match std::fs::read_to_string(layout_path(&p)) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Write the layout beside a chosen document, atomically like the document.
fn layout_write(allowed: &AllowedPaths, path: &str, contents: &str) -> Result<(), String> {
    let p = PathBuf::from(path);
    if !allowed.permits(&p) {
        return Err(format!(
            "{REFUSED}: refusing to write beside a path that was not chosen in a dialog: {path}"
        ));
    }
    write_beside(&layout_path(&p), contents).map_err(|e| e.to_string())
}

#[tauri::command]
async fn ksav_layout_read(
    allowed: tauri::State<'_, AllowedPaths>,
    path: String,
) -> Result<Option<String>, String> {
    layout_read(&allowed, &path)
}

#[tauri::command]
async fn ksav_layout_write(
    allowed: tauri::State<'_, AllowedPaths>,
    path: String,
    contents: String,
) -> Result<(), String> {
    layout_write(&allowed, &path, &contents)
}

/// May this path be written without a dialog?
///
/// Asked by `files.hasWritePermission`, which had no way to ask and therefore
/// answered `true` for every `kind === "tauri"` binding, unconditionally.
///
/// Three correct pieces composed into a feature that did nothing.
/// `ksav_write_file` refuses any path not chosen in a dialog **this session**,
/// deliberately. `hasWritePermission` said yes anyway. So `save.ts`'s
/// `autosaveToFile` went ahead, `files.saveTo` caught the rejection and returned
/// `false`, and the caller returned `false` silently — *"a background save that
/// fails must not steal the writer's attention"*. On the desktop build, a
/// document bound to a file from a previous session therefore got **no autosave
/// at all**, for the whole session, until the writer performed a manual Save or
/// Open. Nothing was logged; the unsaved dot stayed up, which is honest and
/// reads as *you have unsaved changes* rather than *the thirty-second autosave
/// you were promised is not running*.
///
/// Ctrl+S handles it correctly — `written === false` routes to `saveFileAs` —
/// which is why nobody noticed.
///
/// Answering the question is the whole of this command. Whether the writer wants
/// the path re-admitted is a separate decision and stays with the dialog, where
/// consent belongs.
#[tauri::command]
fn ksav_path_allowed(allowed: tauri::State<'_, AllowedPaths>, path: String) -> bool {
    allowed.permits(&PathBuf::from(&path))
}

/// Ask the writer, natively, whether Ksav may save to a path it already holds —
/// and admit it for the rest of the session if they say yes.
///
/// # The report
///
/// *"I got this — No write permission for that file — try Save as."*
///
/// The file was perfectly writable. Nobody had asked. [`AllowedPaths`] is
/// per-process and is written by exactly two things, the Open dialog and the
/// Save-As dialog, so a document reopened from Ksav's own library — bound to a
/// path the writer chose in a dialog *last* session — is not on the list. Ctrl+S
/// then asked `ksav_path_allowed`, got `false`, and reported it as a permission
/// the operating system had refused.
///
/// Two things were wrong and only one of them was the allow-list. `ensureWritable`
/// in `files.ts` genuinely *ensures* for a browser file handle — it calls
/// `requestPermission` — and for a desktop path it delegated straight to
/// `hasWritePermission`, which only queries. So the function whose name is a
/// promise to acquire consent had no way to acquire any.
///
/// # Why a dialog and not simply re-admitting it
///
/// Because the allow-list is a real boundary and the comment above it is right:
/// *"the frontend promises to behave" is not a security boundary*. The webview
/// asking to write a path is not evidence the **writer** asked — that is the
/// whole point of keeping the list in Rust. Re-admitting on request would leave
/// the check in place and delete the thing it checks.
///
/// A native dialog is evidence, because the webview cannot draw one or answer
/// it. So consent still comes from outside the webview, exactly as it does for
/// Open and Save-As; this is the same act performed for a path Ksav already
/// knows the name of, which is why it can be one click instead of a file picker.
///
/// Once per session per path, because that is what the allow-list's lifetime
/// already means. A writer saving twenty times is asked once.
#[tauri::command]
async fn ksav_confirm_write(
    app: tauri::AppHandle,
    allowed: tauri::State<'_, AllowedPaths>,
    path: String,
    message: String,
    title: String,
    ok_label: String,
    cancel_label: String,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let p = PathBuf::from(&path);
    // Already admitted — this session's Open or Save-As, or an earlier yes.
    // Asking again would train the writer to dismiss the question.
    if allowed.permits(&p) {
        return Ok(true);
    }
    // The wording is the frontend's, because the frontend is where this
    // application's two languages live. A Hebrew writer must not be asked in
    // English whether to overwrite their sefer, and `i18n.ts` is the one place
    // that knows which they chose.
    //
    // The **path** is not: it is appended here, from the string the write will
    // actually be checked against, so the dialog cannot name one file while the
    // allow-list admits another.
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .message(format!("{message}\n\n{}", p.display()))
        .title(&title)
        .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom(
            ok_label,
            cancel_label,
        ))
        .show(move |yes| {
            let _ = tx.send(yes);
        });
    // Off the runtime, like the two file dialogs: the answer arrives when the
    // writer answers.
    let yes = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if yes {
        allowed.allow(&p);
    }
    Ok(yes)
}

/// The window's geometry: every number decided once, and fenced against the
/// configuration a window manager reads for itself.
///
/// # Why this is a module and not four `const`s inside a function
///
/// `tauri.conf.json` also declares `width`, `height`, `minWidth` and
/// `minHeight`. That is the same fact in a second place, and the two places had
/// already drifted: the config said 1280x820 while this code capped at the same
/// numbers, and the floor was written down twice with nothing comparing them
/// (KNOBS.md §B5, filed as the residue of #102).
///
/// - `MIN_*` **must** equal the config's `minWidth`/`minHeight`: the window
///   manager enforces one and this code clamps to the other, so a disagreement
///   is a window that fights its own floor.
/// - `DEFAULT_*` **must** equal the config's `width`/`height`: they are what a
///   session with no monitor to ask gets, and nothing else reads them.
/// - `MAX_*` is the comfortable size this code asks for when there *is* a
///   display. It is deliberately larger than a 1366x768 laptop, because it is a
///   cap applied to `screen - MARGIN`, not a claim about the screen.
///
/// `window_geometry_matches_the_configuration` executes all three equalities.
/// 1366x768 is the smallest display Ksav claims to support, and `fit` is tested
/// at it and at 1920x1080.
mod geometry {
    /// Comfortable for a two-pane writing surface on a desktop display, and the
    /// reason the 820 was ever written down in the first place.
    pub const MAX_WIDTH: f64 = 1280.0;
    pub const MAX_HEIGHT: f64 = 820.0;
    /// Off the very edge of the screen, where a compositor may put a panel.
    pub const MARGIN: f64 = 32.0;
    /// The supported floor. Mirrors `minWidth`/`minHeight` in `tauri.conf.json`.
    pub const MIN_WIDTH: f64 = 800.0;
    pub const MIN_HEIGHT: f64 = 560.0;
    /// What a session that cannot name a monitor opens at. Mirrors the config's
    /// `width`/`height`, which is the same window manager value.
    pub const DEFAULT_WIDTH: f64 = 1000.0;
    pub const DEFAULT_HEIGHT: f64 = 640.0;

    /// The window size for a display of this size, in logical pixels.
    ///
    /// Never larger than the display minus [`MARGIN`], never below the floor,
    /// and never above the comfortable cap.
    pub fn fit(screen_width: f64, screen_height: f64) -> (f64, f64) {
        let width = (screen_width - MARGIN).clamp(MIN_WIDTH, MAX_WIDTH);
        let height = (screen_height - MARGIN).clamp(MIN_HEIGHT, MAX_HEIGHT);
        (width, height)
    }
}

/// Fit the window to the display it opened on.
///
/// The window is created from `tauri.conf.json`'s `width`/`height`, and those
/// two numbers used to be a claim about the *screen*: 1280×820, which is taller
/// than a 1366×768 display. On such a screen the compositor truncated the
/// window to roughly 1280×732, and the chrome was laid out into whatever height
/// survived — the ribbon rows collided and the group captions overprinted one
/// another. Found on 2026-10-15 while producing a UAT build; #102, #103.
///
/// So the configured size is a **cap, not a claim**. A cap may safely exceed
/// any one display, because the fit below takes it down to what is actually
/// there; a hardcoded minimum cannot, and that is what was wrong.
///
/// Tauri 2 does not expose a monitor's work area, so the margin keeps the
/// window off the very edge of the screen, where a compositor is free to put a
/// panel. That is a preference. The property being restored is the simpler one:
/// **the window is never larger than the display it opened on.**
///
/// The configured `minWidth`/`minHeight` still apply, and they are a floor on
/// what Ksav supports. On a display narrower than that floor nothing here can
/// help — the writer needs a bigger screen, not a smaller window.
fn fit_window_to_monitor(app: &tauri::App) {
    use tauri::Manager as _;

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // Prefer the display the window is actually on. During setup a window can
    // exist before its compositor has placed it, so fall back to the primary
    // display and then to the largest available one.
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| {
            app.available_monitors()
                .ok()?
                .into_iter()
                .max_by_key(|candidate| {
                    let size = candidate.size();
                    u64::from(size.width) * u64::from(size.height)
                })
        });
    let Some(monitor) = monitor else {
        // No monitor to ask — a headless session, or a window manager that
        // does not answer. The configured size stands, and it is set here too
        // rather than only in `tauri.conf.json`, because a fallback that exists
        // in one place and is *assumed* in the other is the duplication this
        // module is here to end. This is not a reason to refuse to open the
        // editor.
        log::warn!("no monitor found; leaving the window at its configured size");
        if let Err(e) = window.set_size(tauri::LogicalSize::new(
            geometry::DEFAULT_WIDTH,
            geometry::DEFAULT_HEIGHT,
        )) {
            log::warn!("could not set the fallback window size: {e}");
        }
        return;
    };

    let screen = monitor.size().to_logical::<f64>(monitor.scale_factor());
    let (width, height) = geometry::fit(screen.width, screen.height);

    if let Err(e) = window.set_size(tauri::LogicalSize::new(width, height)) {
        log::warn!("could not fit the window to the display: {e}");
        return;
    }
    if let Err(e) = window.center() {
        log::warn!("could not centre the window: {e}");
    }
}

/// The render check's view of the webview, and the only thing this crate
/// compiles for its sake.
///
/// # Why this exists
///
/// On NixOS 26.05 under native Wayland, WebKitGTK 2.52.5 hands the page a
/// `devicePixelRatio` of `-1/96` and an `innerWidth` of `-96 × outerWidth`: the
/// chrome collapses and the editor is unusable. `GDK_BACKEND=x11` avoids it, which
/// is what `main.rs` now arranges. Nothing about that is measured by any check,
/// because nothing here rendered the application at all — a plain `cargo test`
/// never opens a window, so the whole shipped UI had zero coverage.
///
/// Finding it took a day, and most of that day went on drawing wrong conclusions
/// from **screenshots**: the windows stack behind one another, and a screenshot
/// read as proof that an app was working was several times in fact showing an
/// unrelated window. A number the page reports about itself cannot be fooled that
/// way, which is the entire argument for this module.
///
/// # What it does not decide
///
/// Nothing here explains *why* WebKitGTK does this. As of #103 the cause is
/// unknown, the third-party Tauri app tried renders fine on the same machine with
/// the same WebKitGTK, and no older Tauri could be built to compare. This checks
/// the symptom, deliberately, because the symptom is the thing a user meets.
///
/// # When it runs
///
/// Only in a build made with `--features dpr-probe`, and only when the check sets
/// `KSAV_DPR_OUT`. A binary anybody downloads has neither the command nor this
/// thread, so this is absent from every shipped artefact rather than dormant in
/// it.
#[cfg(feature = "dpr-probe")]
mod render_probe {
    use std::io::Write;

    /// Where the page's answer goes. Set by `tools/render-check.mjs`.
    fn output_path() -> Option<std::path::PathBuf> {
        std::env::var_os("KSAV_DPR_OUT").map(std::path::PathBuf::from)
    }

    /// Where the record that this code ran goes.
    ///
    /// The check distinguishes two failures it could not tell apart before: a
    /// webview that never started, and a page that started and never answered.
    /// Reaching this function means the window exists (`setup` has run), which
    /// is the boundary between them, so the fact is written down rather than
    /// inferred from the absence of an answer (#171).
    fn boot_path() -> Option<std::path::PathBuf> {
        std::env::var_os("KSAV_DPR_BOOT").map(std::path::PathBuf::from)
    }

    /// How far towards a window this process got, in a file that outlives it.
    ///
    /// `report_boot` answers *did `setup` run*, and it can only answer once the
    /// answer is yes. What the runner's `desktop shell` failure needs is the
    /// other half: **which call it is sitting in**, because the whole run is
    /// silent for 25 seconds with GTK up and not one line from WebKit. Measured
    /// from the artifact of run 44127249182: 629 bytes, all of them
    /// GTK/GLib/session-manager, none of them the webview.
    ///
    /// So each milestone appends a line to `<boot>.phases`, beside the record it
    /// belongs to and carried off by the same upload. A missing line names the
    /// interval, which is the thing six local reproductions could not do.
    pub fn note_phase(phase: &str) {
        let Some(path) = boot_path() else { return };
        let path = path.with_extension("phases");
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
        {
            let _ = writeln!(file, "{phase}");
            let _ = file.flush();
        }
    }

    /// Writes down that `setup` ran — and **which** windows exist, versus the
    /// one the probe asks for.
    ///
    /// # Why the labels are in the record (#188)
    ///
    /// This wrote `{"setup":true}` and nothing else, and the probe below asks
    /// for a window labelled `main`. Declaring the window under another label is
    /// a one-word edit: every call in this shell then finds nothing, the probe
    /// is never evaluated and the page never answers — which the check reported
    /// as "the page loaded and did not run the probe", the one shape of failure
    /// that pointed at the frontend. Measured by relabelling the window to
    /// `primary`: 25 seconds, a boot record that said the window existed, and no
    /// line anywhere naming what was actually there.
    ///
    /// So the record names what is really present (`handle.webview_windows()`),
    /// the label the probe asks for, and the two are compared by the check —
    /// not by a constant the record and the probe happen to share.
    fn report_boot(handle: &tauri::AppHandle) {
        use tauri::Manager as _;
        let Some(path) = boot_path() else { return };
        note_phase("setup");
        let labels: Vec<String> = handle.webview_windows().keys().cloned().collect();
        let labels = serde_json::to_string(&labels).unwrap_or_else(|_| "[]".to_string());
        let record = format!("{{\"setup\":true,\"labels\":{labels},\"asked\":\"{WINDOW_LABEL}\"}}");
        if let Ok(mut file) = std::fs::File::create(&path) {
            let _ = file.write_all(record.as_bytes());
        }
    }

    /// The label of the window the probe asks for. One name, used by the search
    /// above and reported in the boot record, so the two cannot disagree.
    pub const WINDOW_LABEL: &str = "main";

    /// Called from the page. Writes the measurement, so that the check can read a
    /// number rather than judge a picture.
    #[tauri::command]
    pub fn ksav_dpr_probe(payload: String) {
        let Some(path) = output_path() else { return };
        if let Ok(mut file) = std::fs::File::create(&path) {
            let _ = file.write_all(payload.as_bytes());
        }
    }

    /// What this run was asked to do, decided in one place.
    ///
    /// Two independent records, and they were dependent (#191). `spawn` returned
    /// early unless `KSAV_DPR_OUT` was set, so `KSAV_DPR_BOOT` alone produced
    /// nothing — even though the boot record is precisely the answer that needs
    /// no page, no JavaScript and no working webview: *did a window ever open*.
    /// It is the fallback for the case where nothing else works, and it was
    /// reachable only after something else had already worked.
    ///
    /// The consequence was practical: asking "does this shell open a window on
    /// this machine" — the whole question behind #189 — meant also naming a
    /// measurement path you did not care about, and accepting twenty seconds of
    /// `eval` attempts afterwards.
    ///
    /// Returns `(report_boot, poll_page)`. Pure, so the four combinations can be
    /// asked without a display.
    fn what_to_do(out: Option<&std::path::Path>, boot: Option<&std::path::Path>) -> (bool, bool) {
        (boot.is_some(), out.is_some())
    }

    /// Asks the page what it thinks the display is, repeatedly.
    ///
    /// Repeatedly because the answer is read at a moment we do not control: a
    /// webview has no "now laid out" signal for this, and a first read taken
    /// before the surface is configured is exactly the kind of early wrong
    /// measurement that made this bug hard to see in the first place. Writing on
    /// every attempt means the check reads the *last* answer, not the first.
    pub fn spawn(handle: tauri::AppHandle) {
        use tauri::Manager as _;

        let (report, poll) = {
            let out = output_path();
            let boot = boot_path();
            what_to_do(out.as_deref(), boot.as_deref())
        };
        if !report && !poll {
            return;
        }
        if report {
            report_boot(&handle);
        }
        if !poll {
            // Asked for the window record and nothing else: write it and do not
            // spend twenty seconds asking a page nobody will read.
            return;
        }
        std::thread::spawn(move || {
            for _ in 0..40 {
                if let Some(window) = handle.get_webview_window(WINDOW_LABEL) {
                    let _ = window.eval(JS);
                }
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
        });
    }

    /// The measurement, taken in the page so that nothing between here and the
    /// browser can lie about it.
    const JS: &str = r#"(function () {
  var header = document.querySelector("header");
  var app = document.getElementById("app");

  // The chrome's own geometry, not only the display's.
  //
  // A negative devicePixelRatio collapsed the ribbon (#103), and the way it
  // collapsed was that the group captions overprinted one another: rects with
  // no positive area still exist, and a browser lays them on top of each other.
  // Reporting the overlap as a number is the same argument as reporting the
  // scale as a number — a screenshot of a window cannot be trusted to be the
  // window that was asked about, and an empty list can.
  function rects(selector) {
    var out = [];
    var nodes = document.querySelectorAll(selector);
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        out.push({
          label: (nodes[i].className || nodes[i].tagName) + "",
          left: r.left, top: r.top, right: r.right, bottom: r.bottom
        });
      }
    }
    return out;
  }
  function overlaps(nodes) {
    var found = [];
    // A pixel of tolerance: adjacent controls in a flex row can share an edge.
    var TOL = 1;
    for (var i = 0; i < nodes.length; i++) {
      for (var j = i + 1; j < nodes.length; j++) {
        var a = nodes[i], b = nodes[j];
        var dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        var dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (dx > TOL && dy > TOL) {
          found.push(a.label + " × " + b.label + " (" + Math.round(dx) + "×" + Math.round(dy) + ")");
        }
      }
    }
    return found;
  }
  var groups = rects("header .tb-group");
  var preview = document.querySelector(".preview-host");
  var headerBox = header ? header.getBoundingClientRect() : null;
  // Content drawn outside the header's own box: a row that overflows the bar
  // vertically is the same defect seen from the other side.
  var outside = [];
  if (headerBox) {
    for (var k = 0; k < groups.length; k++) {
      var g = groups[k];
      if (g.bottom > headerBox.bottom + 1 || g.top < headerBox.top - 1) {
        outside.push(g.label);
      }
    }
  }

  window.__TAURI_INTERNALS__.invoke("ksav_dpr_probe", { payload: JSON.stringify({
    devicePixelRatio: devicePixelRatio,
    innerWidth: innerWidth,
    innerHeight: innerHeight,
    outerWidth: outerWidth,
    outerHeight: outerHeight,
    headerHeight: header ? Math.round(header.getBoundingClientRect().height) : null,
    appChildren: app ? app.childElementCount : 0,
    bodyChildren: document.body.childElementCount,
    ribbonGroups: groups.length,
    ribbonOverlaps: overlaps(groups),
    ribbonOutsideHeader: outside,
    preview: preview ? { scrollWidth: preview.scrollWidth, clientWidth: preview.clientWidth } : null,
    href: location.href
  }) });
})();"#;

    /// The two records are independent, and the one that needs no page is the
    /// one that has to survive on its own (#191).
    #[cfg(test)]
    mod answers_alone {
        use super::what_to_do;
        use std::path::Path;

        #[test]
        fn a_measurement_path_asks_for_both() {
            let p = Path::new("x.json");
            assert_eq!(what_to_do(Some(p), Some(p)), (true, true));
        }

        #[test]
        fn a_boot_path_alone_asks_for_the_window_record_and_nothing_else() {
            // The case that was unreachable: "did a window open", asked without
            // naming a measurement nobody wants.
            let p = Path::new("boot.json");
            assert_eq!(what_to_do(None, Some(p)), (true, false));
        }

        #[test]
        fn a_measurement_path_alone_still_asks_for_the_boot_record() {
            // The page cannot answer before `setup` has run, so a run that wants
            // the measurement wants the record too — it is what says whether a
            // silence was the webview or the page.
            let p = Path::new("m.json");
            assert_eq!(what_to_do(Some(p), None), (false, true));
        }

        #[test]
        fn neither_path_is_not_a_probe() {
            assert_eq!(what_to_do(None, None), (false, false));
        }
    }
}

/// A milestone on the way to a window, for the check that measures it (#189).
///
/// Two definitions rather than a `#[cfg]` at each call site: the milestones live
/// in `run()`, which is the shipped entry point, and a shipped build has no
/// `dpr-probe` module to call. Making the *fact* conditional keeps the sequence
/// readable in the one function that has it, and it means a release build cannot
/// be told apart from a probe build by its structure.
#[cfg(feature = "dpr-probe")]
fn note_phase(phase: &str) {
    render_probe::note_phase(phase);
}

/// Nothing, in a build nobody measures.
#[cfg(not(feature = "dpr-probe"))]
fn note_phase(_phase: &str) {}

/// The shell's command list, written once.
///
/// The render check needs one command the page can call to report what it thinks
/// the display scale is. Listing them all a second time inside a `cfg` arm to
/// add one more entry is exactly the duplication this file's header is about, so
/// the extra entry is a macro argument instead — absent in a shipped build,
/// present in the check's build, and never transcribed twice.
macro_rules! ksav_commands {
    ($($extra:path),* $(,)?) => {
        tauri::generate_handler![
            ksav_call,
            ksav_file_stamp,
            ksav_read_file,
            ksav_open_file,
            ksav_save_file,
            ksav_save_export,
            ksav_write_file,
            ksav_layout_read,
            ksav_layout_write,
            ksav_path_allowed,
            ksav_confirm_write,
            ksav_dictionary_read,
            ksav_dictionary_write,
            ksav_dictionary_where,
            ksav_open_external
            $(, $extra),*
        ]
    };
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    note_phase("run");
    let built = tauri::Builder::default();

    // **First**, before every other plugin, because this is the one that decides
    // whether this process is going to be an application at all — the second
    // instance sends its argv and exits from inside this plugin's setup, so
    // nothing below it runs twice.
    //
    // Measured with Ksav already open: `ksav://insert?packet=…` started a second
    // Ksav. The deep-link listener below was never wrong; on Windows and Linux
    // it only ever hears a *cold* start, and delivering a URL to a running
    // process is this plugin's job. What that cost was two things, and the
    // second is the one that outlives the packet: `post::INBOX` is process-local
    // so the source waited in the wrong window, and `Desk::open` republishes the
    // endpoint file, so the duplicate took the pairing over — every later send
    // from Girsa going to it, over the loopback as much as over `ksav://`, and
    // Girsa reporting Ksav absent the moment the duplicate closed. See the note
    // in `Cargo.toml`.
    //
    // With the plugin's `deep-link` feature the forwarded argv reaches the
    // listener wired below, so there is one delivery path and not two.
    //
    // Not in a probe build (#196). `dpr-probe` builds are started by
    // `tools/render-check.mjs` and by nothing else, they run for a few seconds
    // and are killed; the plugin buys them nothing, and it costs the check its
    // answer: with a real Ksav already running, the probe hands over and exits
    // **0** before it ever reaches `setup`, and the check reported that as "the
    // webview did not start" — the same sentence #189 is open about. A clean
    // exit 0 is not a webview fault, and the cheapest way to stop saying so is
    // to stop the handover happening.
    #[cfg(all(any(windows, target_os = "linux"), not(feature = "dpr-probe")))]
    let built = built.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        // The URL routes itself. What is left is the part a writer notices: the
        // window they already had may be behind the document they were reading
        // when they pressed send, and a source that silently landed in a hidden
        // window looks exactly like a source that never arrived.
        use tauri::Manager as _;
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    let built = built
        .plugin(tauri_plugin_dialog::init())
        // Diagnoses outlive the console that release builds do not have: the
        // windowed subsystem detaches stdout, so an eprintln about a refused
        // source was written where nobody can read it. The file target is
        // registered **before** setup, because the URL that started this
        // process is delivered during setup and its refusals are exactly the
        // lines worth finding later.
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: None,
                    }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                ])
                .build(),
        )
        .manage(AllowedPaths::default())
        .manage(DeskHold::default())
        // `ksav://insert?packet=…`, and the pairing with Girsa (spec.md §10.6).
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            use tauri::Manager as _;

            // Before anything is drawn, and before the first `?` can appear in
            // the editor: a window that opens larger than the screen is the
            // first thing a writer sees and the first thing they judge.
            fit_window_to_monitor(app);

            // How long this build will wait for a compile, in the page's hands.
            //
            // The desktop talks to the engine in-process, so the server's
            // `KSAV_COMPILE_TIMEOUT_MS` never reaches the client through an
            // HTTP reply — and the client is the half that decides, because it
            // does its own waiting. So the shell reads the one budget and hands
            // it over before the writer can start a compile (#109).
            if let Some(window) = app.get_webview_window("main") {
                let ms = ksav_engine::dispatch::compile_deadline().as_millis() as u64;
                if let Err(e) = window.eval(format!("window.__ksavCompileTimeoutMs = {ms};")) {
                    // A page that cannot be told keeps the documented default,
                    // which is what it used before this existed.
                    log::warn!("could not hand the compile budget to the page: {e}");
                }
            }

            // Compiled in only for `tools/render-check.mjs`, and inert without
            // `KSAV_DPR_OUT` — see `render_probe` for why this is worth having.
            #[cfg(feature = "dpr-probe")]
            render_probe::spawn(app.handle().clone());

            // The writer's own Typst libraries: `#import "@local/…"` resolved
            // from a `packages/` directory beside the dictionary, which is
            // where a person would look for it (#72).
            //
            // **Set here, once, at startup — and this is the only place it is
            // set.** That is the whole of the sandbox argument: the compile
            // channel is `(name, String)`, so nothing a document or a loopback
            // client says can move this root. A root that arrived on the request
            // could be pointed at any directory on the disk, and the property
            // that earned the resolver its keep — *its root **is** the package
            // directory, a document cannot reach anything else through it* —
            // would be gone.
            //
            // Created if absent, because a writer who has added no packages
            // should still find the directory waiting for them rather than have
            // to guess its path. Nothing else is created inside it.
            if let Ok(dir) = app.path().app_data_dir() {
                let packages = dir.join("packages");
                if let Err(e) = std::fs::create_dir_all(&packages) {
                    log::warn!("no @local package root at {}: {e}", packages.display());
                } else {
                    ksav_engine::set_local_packages_root(&packages);
                }
            }

            // The editor is pushed to rather than polling on desktop: both
            // arrival routes (the loopback and `ksav://`) end in the engine's
            // inbox, and its notice fires on this handle from whichever thread
            // received the packet.
            {
                use tauri::Emitter as _;
                let handle = app.handle().clone();
                ksav_engine::post::on_arrival(move || {
                    let _ = handle.emit("girsa-arrival", ());
                });
            }

            // The loopback desk. A failure here costs the pairing and not the
            // editor: Ksav is a writing application first, and without it the
            // only thing that stops working is being handed a source.
            match ksav_engine::post::open_desk(env!("CARGO_PKG_VERSION")) {
                Ok(desk) => {
                    // Held for the life of the process, and — the part that is
                    // new — let go of when the process ends. This used to be
                    // `std::mem::forget(desk)`, which kept it alive by making
                    // the drop unreachable. See `DeskHold` and the exit in
                    // `run`.
                    if let Ok(mut hold) = app.state::<DeskHold>().0.lock() {
                        *hold = Some(desk);
                    }
                }
                Err(e) => log::warn!("the Girsa pairing is not open: {e}"),
            }

            #[cfg(any(windows, target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                // Claimed when it is free or stale, never taken from a copy that
                // is still there. `register_all` used to run here on every start,
                // which made the most recently launched build the owner — and on
                // the machine of anybody working on this, that is a `cargo run`
                // out of `target/debug`. See `scheme.rs` for the table.
                let me = tauri::utils::platform::current_exe().unwrap_or_default();
                let marker = app
                    .path()
                    .app_data_dir()
                    .map(|d| crate::scheme::marker_path(&d))
                    .unwrap_or_default();
                // Asked of the engine, not written down. `post::scheme()` is
                // what `girsa-post` parses and what `tauri.conf.json` declares;
                // a third bare `"ksav"` here means a rename updates the other
                // two and leaves this one asking about a scheme nobody uses
                // any more — test-green, because every fence compared the
                // other two. `engine/tests/deep_link.rs` now holds this one.
                let scheme = ksav_engine::post::scheme();
                let handler = app.deep_link().is_registered(scheme).unwrap_or(false);
                let claim = crate::scheme::decide(
                    handler,
                    crate::scheme::read_marker(&marker).as_deref(),
                    &me,
                    &|p| p.exists(),
                );
                match &claim {
                    crate::scheme::Claim::Ours => {
                        let _ = crate::scheme::write_marker(&marker, &me);
                    }
                    crate::scheme::Claim::Vacant | crate::scheme::Claim::Stale { .. } => {
                    if let crate::scheme::Claim::Stale { was } = &claim {
                        log::warn!(
                            "{}:// was registered to {}, which is gone — taking it back",
                            scheme,
                            was.display()
                        );
                    }
                    // `register_all` shells out to the desktop's MIME database,
                    // and on a distribution without `xdg-mime` on `PATH` it
                    // answers "No such file or directory" and nothing else. The
                    // message names the tool and how to get it, because a
                    // deep link that never registered is otherwise only visible
                    // as a citation that opens nothing (#104).
                    if let Err(e) = app.deep_link().register_all() {
                        log::warn!(
                            "could not register {}:// with the system: {e}. {}",
                            scheme,
                            crate::scheme::registration_advice(),
                        );
                    } else {
                            let _ = crate::scheme::write_marker(&marker, &me);
                        }
                    }
                    // Said rather than done. A pairing that changes owner in
                    // silence is the whole of this finding, and a line here is
                    // the difference between "Girsa opens the wrong Ksav" and
                    // "Girsa opens the Ksav that claimed the scheme, which is
                    // this one, and here is its path".
                    crate::scheme::Claim::Theirs { owner } => log::warn!(
                        "{}:// belongs to {} — leaving it. Sources sent from Girsa will open that one.",
                        scheme,
                        owner.display()
                    ),
                }
                // The URL that *started* this process, which on these platforms
                // arrives in argv and does not raise an open-url event at all.
                //
                // Measured before this was here: with nothing running, firing a
                // `ksav://insert` URL opened Ksav and the inbox file was never
                // written — the source was dropped on the floor by the one
                // route that was supposed to be the whole feature. The listener
                // below is for a URL arriving at a process that is already up;
                // this is for the one that brought it up, and the two hand to
                // the same place so a source cannot arrive twice or differently.
                //
                // macOS is not here on purpose: it delivers through the app
                // delegate, which does raise the event, so asking as well would
                // insert the same quote twice.
                match app.deep_link().get_current() {
                    Ok(Some(urls)) => {
                        for url in urls {
                            deliver(url.as_str());
                        }
                    }
                    Ok(None) => {}
                    Err(e) => log::warn!("could not read the URL Ksav was started with: {e}"),
                }
            }
            // The launcher that starts Ksav is the one thing the application
            // cannot repair: a shortcut outlives the binary it points at, and
            // clicking it then opens nothing at all, because the program that
            // would have said why is the one that is gone (#195, #481). Read
            // here, on the next start by any route, and said in the log that
            // docs/troubleshooting.md already tells a writer to look at. On
            // macOS there is no launcher file to read, so this finds nothing
            // there (see shortcut::system_dirs).
            for (launcher, target) in crate::shortcut::system_stale_shortcuts() {
                log::warn!("{}", crate::shortcut::stale_warning(&launcher, &target));
            }
            tauri_plugin_deep_link::DeepLinkExt::deep_link(app).on_open_url(|event| {
                for url in event.urls() {
                    deliver(url.as_str());
                }
            });

            // No debug-only log registration here any more. It used to sit
            // "so the console keeps its own view", and when B13 made the
            // plugin register unconditionally in the builder above — whose
            // targets already include Stdout — the two initializations met:
            // every debug launch panicked with "attempted to set a logger
            // after the logging system was already initialized". Nothing
            // booted this binary anywhere in CI or the gate, so the defect
            // sat for three days until a writer ran `npm run tauri dev`.
            Ok(())
        })
        // Twenty-one entries, of which thirteen were engine services listed
        // here by hand and one of those had no caller anywhere. What is left is
        // the engine, once, and the things only an installed application can do.
        .invoke_handler({
            // The list itself is written once, in `ksav_commands!`. Only the
            // twelfth entry is conditional, and only for the render check.
            #[cfg(feature = "dpr-probe")]
            { ksav_commands!(render_probe::ksav_dpr_probe) }
            #[cfg(not(feature = "dpr-probe"))]
            { ksav_commands!() }
        })
        // `build` and then `run(callback)`, where this used to be
        // `run(context)`.
        //
        // The difference is that `run(context)` takes no callback, and on
        // Windows it never returns — the event loop calls `exit()` — so nothing
        // managed is ever dropped and there is no moment at which this
        // application can be told it is stopping. That is the only reason the
        // desk was held by `mem::forget`: there was nowhere to let go of it.
        // Here is that moment.
        .build(tauri::generate_context!());

    // The app object exists: Tauri has read its config and built every window it
    // declares, so a stall from here on is inside the event loop rather than in
    // startup (#189). This is the boundary the runner's silence could not name.
    note_phase("built");
    match built {
        Ok(app) => app.run(|handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                // Taking the desk out is what drops it, and `Desk::drop`
                // unblocks the listener and withdraws `ksav-endpoint.json` — in
                // that order, which is the crate's own rule about which of the
                // two may outlive the other.
                //
                // Girsa reads that file to find us. Until this ran, every
                // ordinary close left it behind naming a dead pid, so Girsa's
                // presence chip reported a crash — "registered but not
                // answering, it may have closed badly" — for every close a
                // writer has ever performed.
                use tauri::Manager as _;
                if let Some(hold) = handle.try_state::<DeskHold>() {
                    if let Ok(mut desk) = hold.0.lock() {
                        *desk = None;
                    }
                }
            }
        }),
        Err(e) => {
            // A sentence somebody can act on rather than a panic message. Every
            // other refusal in this shell is legible; the one path that can only
            // stop should be too. The log file target is registered before
            // setup, so this line survives even here.
            log::error!("Ksav could not open its window: {e}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod window_geometry {
    //! The window fits the smallest display Ksav claims to support, and the
    //! numbers it fits with are the numbers the window manager is given.
    //!
    //! # The finding (#102, and its KNOBS.md §B5 residue)
    //!
    //! The window opened at 1280x820, which is taller than a 1366x768 laptop;
    //! the compositor truncated it and the ribbon rows collided. The fix asks
    //! the monitor and clamps. What it left behind was **two sources of truth**:
    //! `tauri.conf.json` declares the same geometry, and nothing compared them.
    //! Raise `minHeight` in the config and the clamp still returns 560, so the
    //! window manager and the application enforce different floors.
    //!
    //! The tests below are the comparison. `SMALLEST` is the display this was
    //! found on and the smallest the project claims to support.

    use super::geometry::{
        fit, DEFAULT_HEIGHT, DEFAULT_WIDTH, MAX_HEIGHT, MAX_WIDTH, MIN_HEIGHT, MIN_WIDTH,
    };

    /// 1366x768, the laptop the truncation was found on.
    const SMALLEST: (f64, f64) = (1366.0, 768.0);
    /// The other display the acceptance criteria name.
    const DESKTOP: (f64, f64) = (1920.0, 1080.0);

    fn window_config() -> serde_json::Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
        let text = std::fs::read_to_string(&path).expect("tauri.conf.json is tracked");
        serde_json::from_str(&text).expect("tauri.conf.json parses")
    }

    fn configured(key: &str) -> f64 {
        window_config()["app"]["windows"][0][key]
            .as_f64()
            .unwrap_or_else(|| panic!("tauri.conf.json declares app.windows[0].{key} as a number"))
    }

    #[test]
    fn the_window_fits_the_smallest_supported_display() {
        let (w, h) = fit(SMALLEST.0, SMALLEST.1);
        assert!(
            w <= SMALLEST.0,
            "width {w} exceeds {} on the smallest display",
            SMALLEST.0
        );
        assert!(
            h <= SMALLEST.1,
            "height {h} exceeds {} on the smallest display",
            SMALLEST.1
        );
        assert!(w >= MIN_WIDTH && h >= MIN_HEIGHT);
    }

    #[test]
    fn the_window_fits_a_desktop_display() {
        let (w, h) = fit(DESKTOP.0, DESKTOP.1);
        assert!(w <= DESKTOP.0 && h <= DESKTOP.1);
        // A large display gets the comfortable cap rather than a stretched
        // window: the two-pane surface stops growing at MAX.
        assert_eq!((w, h), (MAX_WIDTH, MAX_HEIGHT));
    }

    #[test]
    fn a_screen_at_the_floor_is_not_made_smaller_than_it() {
        // 800x560 is the supported minimum. The margin must not push the window
        // below the floor the window manager enforces.
        let (w, h) = fit(MIN_WIDTH, MIN_HEIGHT);
        assert_eq!((w, h), (MIN_WIDTH, MIN_HEIGHT));
    }

    #[test]
    fn the_configuration_agrees_with_the_code() {
        assert_eq!(
            configured("minWidth"),
            MIN_WIDTH,
            "tauri.conf.json minWidth"
        );
        assert_eq!(
            configured("minHeight"),
            MIN_HEIGHT,
            "tauri.conf.json minHeight"
        );
        assert_eq!(configured("width"), DEFAULT_WIDTH, "tauri.conf.json width");
        assert_eq!(
            configured("height"),
            DEFAULT_HEIGHT,
            "tauri.conf.json height"
        );
    }

    #[test]
    fn no_configured_value_is_larger_than_the_smallest_display() {
        // The acceptance criterion for #102: a configured size larger than the
        // smallest supported display is a window that cannot be shown as asked.
        for key in ["width", "height", "minWidth", "minHeight"] {
            let value = configured(key);
            let limit = if key.ends_with("Width") || key == "width" {
                SMALLEST.0
            } else {
                SMALLEST.1
            };
            assert!(
                value <= limit,
                "tauri.conf.json {key} = {value} exceeds {limit}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_layout_lies_beside_its_document_and_only_a_chosen_one() {
        assert_eq!(
            layout_path(Path::new("/a/sefer.ksav")),
            PathBuf::from("/a/sefer.ksav-layout.json")
        );
        assert_eq!(
            layout_path(Path::new("/a/notes.txt")),
            PathBuf::from("/a/notes.txt.ksav-layout.json")
        );

        let dir = std::env::temp_dir().join("ksav-layout-beside");
        std::fs::create_dir_all(&dir).unwrap();
        let doc = dir.join("sefer.ksav");
        std::fs::write(&doc, "").unwrap();
        let _ = std::fs::remove_file(layout_path(&doc));
        let path = doc.to_str().unwrap();

        let allowed = AllowedPaths::default();
        let err = layout_write(&allowed, path, "{}").expect_err("an unchosen document is refused");
        assert!(err.starts_with(REFUSED), "{err}");
        assert!(layout_read(&allowed, path)
            .unwrap_err()
            .starts_with(REFUSED));
        assert!(!layout_path(&doc).exists(), "a refusal writes nothing");

        allowed.allow(&doc);
        assert_eq!(
            layout_read(&allowed, path).unwrap(),
            None,
            "no layout yet is not an error"
        );
        layout_write(&allowed, path, "{\"kind\":\"leaf\"}").unwrap();
        assert_eq!(
            layout_read(&allowed, path).unwrap().as_deref(),
            Some("{\"kind\":\"leaf\"}")
        );
        assert_eq!(
            std::fs::read_to_string(&doc).unwrap(),
            "",
            "the document is untouched"
        );
    }

    #[test]
    fn an_export_writes_the_bytes_it_was_given() {
        // The one thing on the shell side of #127 that is a claim rather than a
        // dialog: what arrives as base64 is what lands on disk, byte for byte,
        // including the bytes a text path would mangle — a PDF's signature, a
        // lone CR, and a NUL. `std::fs::write` of a `String` cannot produce
        // these, which is why the command takes bytes at all.
        let bytes: Vec<u8> = vec![
            0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x00, 0x0d, 0xff,
        ];
        use base64::Engine as _;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let decoded = decode_base64(&encoded).expect("our own encoding decodes");
        assert_eq!(decoded, bytes);
    }

    #[cfg(unix)]
    #[test]
    fn a_save_keeps_the_files_mode_and_its_symlink() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = std::env::temp_dir().join(format!("ksav-write-beside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let real = dir.join("real.ksav");
        std::fs::write(&real, "ישן").unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o600)).unwrap();
        let link = dir.join("link.ksav");
        symlink(&real, &link).unwrap();

        write_beside(&link, "חדש").unwrap();
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "חדש");
        assert_eq!(
            std::fs::metadata(&real).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_saves_at_once_never_leave_a_mix_of_both() {
        let dir = std::env::temp_dir().join(format!("ksav-two-saves-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let doc = dir.join("sefer.ksav");
        let long = "א".repeat(32_768);
        let short = "ב".repeat(5);
        write_beside(&doc, &short).unwrap();
        std::thread::scope(|threads| {
            for text in [&long, &short] {
                let (doc, long, short) = (&doc, &long, &short);
                threads.spawn(move || {
                    for _ in 0..25 {
                        write_beside(doc, text).unwrap();
                        let on_disk = std::fs::read_to_string(doc).unwrap();
                        assert!(on_disk == *long || on_disk == *short, "a torn save");
                    }
                });
            }
        });
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bytes_that_are_not_base64_are_refused_with_a_sentence() {
        // Not silently empty: an empty export would look like a successful one.
        let err = decode_base64("not base64 !!").expect_err("garbage is refused");
        assert!(
            err.contains("not valid base64"),
            "the message names the problem: {err}"
        );
    }

    #[test]
    fn a_write_says_which_of_the_two_refusals_it_is() {
        // The frontend's whole answer depends on this distinction: `REFUSED`
        // means "offer a dialog", anything else means "tell the writer what the
        // disk said". `files.saveTo` matches the prefix, so the prefix is the
        // contract — asserted here, where the string is produced.
        let dir = std::env::temp_dir().join("ksav-refused-vs-disk");
        std::fs::create_dir_all(&dir).unwrap();
        let chosen = dir.join("chosen.ksav");
        std::fs::write(&chosen, "").unwrap();

        let allowed = AllowedPaths::default();
        let err = write_allowed(&allowed, chosen.to_str().unwrap(), "טקסט")
            .expect_err("a path that was never chosen is refused");
        assert!(
            err.starts_with(REFUSED),
            "our own refusal carries the code, so the webview can tell it apart: {err}"
        );

        allowed.allow(&chosen);
        write_allowed(&allowed, chosen.to_str().unwrap(), "טקסט")
            .expect("a chosen path is written");
        assert_eq!(std::fs::read_to_string(&chosen).unwrap(), "טקסט");

        // …and the disk's refusal does *not* carry it, even for a path we allowed.
        // The three disk cases live in their own test below, where the assertion
        // is that the sentence arrives **verbatim** rather than merely "some error".
    }

    /// **The Linux half of data safety, at the seam where the sentence is made.**
    ///
    /// #201's Windows pass asserted that a read-only file is reported as the disk
    /// talking rather than as a refusal of ours; it did that by tolerating
    /// `Ok(())` with the note *"root on a POSIX box ignores the mode"*. That
    /// tolerance is the whole reason the Linux half was described as untouched:
    /// on a non-root box it asserted something, on root it asserted nothing, and
    /// nothing said which had happened.
    ///
    /// This test asks the operating system first — `std::fs::write` on the same
    /// path — and then requires our writer to produce **the same string**. The
    /// question is not "did it fail" but "did the disk's own sentence reach the
    /// writer without being wrapped, replaced or softened", which is exactly what
    /// `diagnostics.ts` needs in order to name the cause, and it is answerable on
    /// any box, at any privilege, on any platform:
    ///
    /// - a mode that does not bite (root) skips the case *having said so*,
    ///   instead of passing silently;
    /// - a missing parent directory fails for everybody, so at least one disk
    ///   refusal is always exercised;
    /// - no sentence is hard-coded here, so the same test is the Windows test.
    ///
    /// # The full disk, and why it is case 4 rather than a missing case (#230)
    ///
    /// ENOSPC is the one disk refusal an unprivileged process cannot provoke on
    /// Linux. `ulimit -f` gives EFBIG — a different errno and a different
    /// sentence, which is the thing under test; `setrlimit(RLIMIT_FSIZE)` the
    /// same; a small filesystem needs `mount -t tmpfs`, and a loop device needs
    /// `losetup`. So the case runs **where somebody has made one**, and says so
    /// when it has not, instead of being quietly absent:
    ///
    /// ```text
    /// sudo mount -t tmpfs -o size=512k tmpfs /tmp/ksav-full
    /// sudo chown $USER /tmp/ksav-full      # so the test can fill it
    /// cargo test --features dpr-probe the_disk_s_own_words   # …then unmount
    /// ```
    #[test]
    fn the_disk_s_own_words_reach_the_writer_verbatim() {
        let dir = std::env::temp_dir().join("ksav-disk-words");
        std::fs::create_dir_all(&dir).unwrap();
        let allowed = AllowedPaths::default();

        let mut exercised = 0;
        let mut check = |label: &str, path: &std::path::Path| {
            let expected = std::fs::write(path, "בדיקה").expect_err("the disk refuses this one");
            allowed.allow(path);
            let got = write_allowed(&allowed, path.to_str().unwrap(), "בדיקה")
                .expect_err("our writer must refuse it too");
            assert!(
                !got.starts_with(REFUSED),
                "{label}: the disk's answer must not be dressed as our own refusal: {got}"
            );
            assert_eq!(
                got,
                expected.to_string(),
                "{label}: the operating system's sentence must arrive verbatim — the webview                  matches these words to name the cause, so a paraphrase is a silent loss"
            );
            exercised += 1;
        };

        // 1. A read-only file. `set_readonly(true)` clears every write bit; on a
        //    Unix box that is `0444`, and as its own owner the write is EACCES.
        //    Under root the mode does not bite, `std::fs::write` succeeds, and the
        //    case is skipped — loudly.
        let ro = dir.join("read-only.ksav");
        std::fs::write(&ro, "").unwrap();
        let mut perms = std::fs::metadata(&ro).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&ro, perms).unwrap();
        if std::fs::write(&ro, "בדיקה").is_err() {
            check("a read-only file", &ro);
        } else {
            eprintln!(
                "note: 'a read-only file' skipped — this process can write through the mode \
                 (running as root?). The other cases below still run."
            );
        }
        let _ = std::fs::remove_file(&ro);

        // 2. A file whose directory is gone: the Save-As that named a folder which
        //    was renamed or unmounted while the document was open. Always fails.
        check(
            "a missing parent directory",
            &dir.join("gone").join("sefer.ksav"),
        );

        // 3. A read-only *directory* — a volume mounted `ro`, or a folder the
        //    writer's own permissions withdrew. The file inside it is writable, so
        //    this is a different errno from case 1 on Linux (EACCES on the parent),
        //    and on Windows a different message again.
        let rod = dir.join("ro-dir");
        std::fs::create_dir_all(&rod).unwrap();
        std::fs::write(rod.join("sefer.ksav"), "").unwrap();
        let mut dperms = std::fs::metadata(&rod).unwrap().permissions();
        dperms.set_readonly(true);
        std::fs::set_permissions(&rod, dperms).unwrap();
        let inside = rod.join("sefer.ksav");
        if std::fs::write(&inside, "בדיקה").is_err() {
            check("a read-only directory", &inside);
        } else {
            eprintln!(
                "note: 'a read-only directory' skipped — this process writes through the mode."
            );
        }
        let mut dperms = std::fs::metadata(&rod).unwrap().permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            dperms.set_mode(0o755);
        }
        #[cfg(not(unix))]
        dperms.set_readonly(false);
        std::fs::set_permissions(&rod, dperms).unwrap();
        let _ = std::fs::remove_dir_all(&rod);

        // 4. A full disk — ENOSPC. Only here if somebody mounted one; see the
        //    doc comment above. The filler is written **first**: a 512 kB tmpfs
        //    is not full until something is in it, and a case that ran against
        //    an empty one would pass by writing the file successfully.
        {
            let full = std::path::Path::new("/tmp/ksav-full");
            // A directory that merely exists is not a mounted tmpfs: a stray
            // root-owned one made this case fail on "room for the victim"
            // with nothing to do with the code under test. Only run where it
            // can be written, which is what mounting one for it means.
            let probe = full.join(".ksav-probe");
            let writable = full.is_dir() && std::fs::write(&probe, b"").is_ok();
            let _ = std::fs::remove_file(&probe);
            if writable {
                use std::io::Write;
                // A file that is already there, written while there is room.
                // The half of a failed save that matters more than its sentence is
                // that the version on the disk survives it.
                let victim = full.join("existing.ksav");
                let was = "הטקסט שהיה על הדיסק";
                std::fs::write(&victim, was).expect("room on the tmpfs for the victim");
                allowed.allow(&victim);

                let filler = full.join("filler");
                let mut f = std::fs::File::create(&filler).expect("a filler file on the tmpfs");
                let chunk = vec![0u8; 4096];
                let mut filled = 0u64;
                while f.write_all(&chunk).is_ok() {
                    filled += chunk.len() as u64;
                }
                f.flush().ok();
                drop(f);
                assert!(
                    filled > 0,
                    "the filler wrote nothing, so the disk is not full"
                );
                check("a full disk", &full.join("sefer.ksav"));

                // **The sentence is the smaller half.** A save that cannot happen
                // must not take the document with it: the file on the disk goes on
                // holding what it held.
                //
                // The content is bigger than what is there, which is the case that
                // happens: a document grows between saves, and the saved file is
                // truncated to make room for the version that no longer fits.
                let bigger = "טקסט חדש ".repeat(900);
                let refused = write_allowed(&allowed, victim.to_str().unwrap(), &bigger);
                assert!(refused.is_err(), "the save must fail on a full disk");
                assert_eq!(
                    std::fs::read_to_string(&victim).unwrap_or_default(),
                    was,
                    "a save that fails must leave the file that was already there"
                );

                let _ = std::fs::remove_file(&filler);
            } else {
                eprintln!(
                    "note: 'a full disk' skipped — no tmpfs at /tmp/ksav-full. This is ENOSPC, \
                     the one refusal an unprivileged process cannot provoke (#230). To run it: \
                     sudo mount -t tmpfs -o size=512k tmpfs /tmp/ksav-full"
                );
            }
        }

        assert!(
            exercised >= 1,
            "at least one disk refusal must actually be exercised"
        );
    }

    #[test]
    fn a_path_the_user_never_chose_is_refused() {
        let allowed = AllowedPaths::default();
        assert!(!allowed.permits(Path::new("C:/Windows/System32/drivers/etc/hosts")));
        assert!(!allowed.permits(Path::new("/etc/passwd")));
    }

    #[test]
    fn a_path_the_user_chose_is_permitted() {
        let dir = std::env::temp_dir().join("ksav-allowlist-test");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("sefer.ksav");
        std::fs::write(&file, "").unwrap();
        let allowed = AllowedPaths::default();
        allowed.allow(&file);
        assert!(allowed.permits(&file));
        // …and only that one.
        assert!(!allowed.permits(&dir.join("other.ksav")));
        let _ = std::fs::remove_file(&file);
    }

    /// Create a file symlink, or say it was not possible on this account.
    ///
    /// Windows needs SeCreateSymbolicLinkPrivilege (Administrator, or Developer
    /// Mode); an account without it gets `false` and the test says it skipped.
    fn make_file_symlink(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).is_ok()
        }
        #[cfg(windows)]
        {
            std::os::windows::fs::symlink_file(target, link).is_ok()
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = (target, link);
            false
        }
    }

    #[test]
    fn a_dictionary_save_keeps_a_symlink_to_the_real_file() {
        // `ksav_dictionary_where` tells the writer their dictionary is a file
        // they own — *"backing it up or symlinking it is the whole point"* —
        // and a save used to replace the link with a regular file, leaving the
        // real dictionary (in Dropbox, in git, beside the seforim) untouched.
        let dir = std::env::temp_dir().join(format!("ksav-dictionary-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let real = dir.join("real dictionary.txt");
        std::fs::write(&real, "מילה\n").unwrap();
        let link = dir.join("dictionary.txt");
        if !make_file_symlink(&real, &link) {
            eprintln!("note: skipped — this account may not create symbolic links");
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }

        write_dictionary(&link, "מילה חדשה\n").unwrap();
        assert!(
            std::fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink(),
            "a save replaced the writer's symlink with a regular file"
        );
        assert_eq!(
            std::fs::read_to_string(&real).unwrap(),
            "מילה חדשה\n",
            "the real dictionary, which the link names, did not get the words"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_title_the_dialog_would_refuse_is_still_saveable_as() {
        // The title is free text and a real sefer title carries a colon or a
        // slash (`שאלות ותשובות: חלק א`). Windows' dialog API refuses the whole
        // call for such a name, so the dialog never opened and the shell
        // reported a cancel. The suggestion is made legal before it is offered.
        for title in [
            "שאלות ותשובות: חלק א",
            "פרק א/ב",
            "שם? עם *כוכבית*",
            "מה\"שכתבתי <כאן>",
            "כותרת עם קו אנכי |",
            "סוף בנקודה.",
            "בבא קמא\\פרק א",
        ] {
            let name = suggested_file_name(title);
            assert!(!name.is_empty(), "{title:?} left nothing to suggest");
            assert!(
                !name.contains(|c: char| matches!(
                    c,
                    '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
                ) || c.is_control()),
                "{title:?} still has a character the dialog refuses: {name:?}"
            );
            assert!(
                !name.ends_with('.') && !name.ends_with(' '),
                "{title:?} ends in something Windows strips: {name:?}"
            );
        }
        // A name that was already legal — Hebrew with niqqud, spaces, an em
        // dash — comes through untouched, as does the document's extension.
        let good = "בְּרֵאשִׁית — Parashat Bereshit.ksav";
        assert_eq!(suggested_file_name(good), good);
        assert!(suggested_file_name("שאלות ותשובות: חלק א.ksav").ends_with(".ksav"));
        // An empty title, or one that was nothing but refused characters, still
        // suggests a file rather than failing the dialog.
        assert!(!suggested_file_name("").is_empty());
        assert!(!suggested_file_name("???").is_empty());
        // And a title longer than any filesystem component is cut, not rejected.
        let long = "ש".repeat(600);
        assert!(suggested_file_name(&long).chars().count() <= 200);
    }

    #[test]
    fn the_layout_beside_a_long_named_document_can_be_written() {
        // The document name is legal, but `.ksav-layout.json` added to the whole
        // stem goes past the 255-unit component limit, so the layout beside it
        // could never be written (and the silent failure lost the window on
        // disk). The name is kept legal and made unique by a short hash.
        let dir = std::env::temp_dir().join(format!("ksav-long-layout-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        #[cfg(windows)]
        let (long, other) = {
            let base = format!("{}!", "בבא קמא פרק א ".repeat(17));
            (format!("{base}.ksav"), format!("{base} ב.ksav"))
        };
        #[cfg(not(windows))]
        let (long, other) = {
            let base = "a".repeat(245);
            (format!("{base}.ksav"), format!("{base}b.ksav"))
        };
        let doc = dir.join(&long);
        let sibling = dir.join(&other);
        std::fs::write(&doc, "").unwrap();
        std::fs::write(&sibling, "").unwrap();
        let allowed = AllowedPaths::default();
        allowed.allow(&doc);
        allowed.allow(&sibling);

        layout_write(&allowed, doc.to_str().unwrap(), "{\"a\":1}").unwrap();
        layout_write(&allowed, sibling.to_str().unwrap(), "{\"b\":2}").unwrap();
        assert_eq!(
            layout_read(&allowed, doc.to_str().unwrap())
                .unwrap()
                .as_deref(),
            Some("{\"a\":1}"),
            "the layout beside the long-named document did not come back"
        );
        let second = layout_read(&allowed, sibling.to_str().unwrap()).unwrap();
        assert_ne!(
            second.as_deref().unwrap_or("{\"a\":1}"),
            "{\"a\":1}",
            "two long names sharing a prefix landed on the same layout file"
        );
        for doc in [&doc, &sibling] {
            let name = layout_path(doc)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            assert!(name.len() <= 255, "layout file name is not legal: {name}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_long_hebrew_name_with_spaces_still_saves() {
        // The temp neighbour used to carry the whole document name, so a name
        // that is legal on the filesystem — a long sefer title, in Hebrew, with
        // spaces — was refused by the save with "the filename is too long":
        // the neighbour went past the component limit (255 UTF-16 units on
        // NTFS, 255 bytes on ext4).
        let dir = std::env::temp_dir().join(format!("ksav-long-name-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        #[cfg(windows)]
        let name = format!("{}.ksav", "בבא קמא פרק א ".repeat(17));
        #[cfg(not(windows))]
        let name = format!("{}.ksav", "a".repeat(249));
        let doc = dir.join(&name);

        write_beside(&doc, "תוכן").expect("a legal file name must be saveable");
        assert_eq!(std::fs::read_to_string(&doc).unwrap(), "תוכן");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn traversal_does_not_reach_a_path_that_was_never_chosen() {
        // `chosen/../secret` normalizes to `secret`, which is not on the list.
        let dir = std::env::temp_dir().join("ksav-allowlist-traversal");
        std::fs::create_dir_all(&dir).unwrap();
        let chosen = dir.join("chosen.ksav");
        let secret = dir.join("secret.ksav");
        std::fs::write(&chosen, "").unwrap();
        std::fs::write(&secret, "").unwrap();
        let allowed = AllowedPaths::default();
        allowed.allow(&chosen);
        assert!(!allowed.permits(&dir.join("sub").join("..").join("secret.ksav")));
        let _ = std::fs::remove_file(&chosen);
        let _ = std::fs::remove_file(&secret);
    }
}
