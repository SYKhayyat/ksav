//! `ksav://insert?packet=…`, which is three files agreeing or it is nothing.
//!
//! # The finding
//!
//! With Ksav already open, firing a `ksav://` URL started a **second Ksav**. On
//! Windows and Linux the deep-link plugin only ever hears a *cold* start;
//! handing a URL to a process that is already running is
//! `tauri-plugin-single-instance`'s job, it is documented as deep-link's
//! companion on those platforms, and it was never added.
//!
//! What that cost was not one misdelivered quote. `post::INBOX` is a
//! process-local `static`, so the source waited in a window the writer was not
//! typing in — the send looked like it had done nothing at all. And
//! `Desk::open` binds a fresh port and republishes the endpoint file
//! unconditionally, so the duplicate **took the pairing over**: every later send
//! from Girsa went to it, over the loopback as much as over `ksav://`, and when
//! the duplicate was closed its `Desk` drop withdrew the endpoint file and Girsa
//! reported that Ksav was not running while the writer was looking straight at
//! it.
//!
//! # Why this file and not one assertion in `manifests.rs`
//!
//! Because the bug was not in the manifest. A working deep link needs three
//! separate files to agree, and each of them can be edited alone:
//!
//! | file | what it has to say |
//! |---|---|
//! | `app/src-tauri/Cargo.toml` | both plugins, the second one gated to the platforms that need it |
//! | `app/src-tauri/src/lib.rs` | single-instance registered, and registered *first* |
//! | `app/src-tauri/tauri.conf.json` | the scheme `girsa-post` will actually parse |
//!
//! Two of the three were right the whole time. So the tests below are written
//! against the *class* — "a shell that registers a URL scheme", not "this
//! shell" — and the last of them refuses to pass when it finds nothing to check,
//! because a rule that goes quiet when its subject moves is how the first two
//! stayed right while the third was missing.

mod common;

use common::repo::{named, root, shown, uncommented};
use std::path::Path;

/// The shell's manifest, the one file this repository actually has.
fn shell_manifest(root: &Path) -> std::path::PathBuf {
    root.join("ksav")
        .join("app")
        .join("src-tauri")
        .join("Cargo.toml")
}

/// Every manifest in the tree that pulls in the deep-link plugin.
fn deep_linkers(root: &Path) -> Vec<std::path::PathBuf> {
    named(root, "Cargo.toml")
        .into_iter()
        .filter(|m| {
            uncommented(m)
                .lines()
                .any(|l| l.trim_start().starts_with("tauri-plugin-deep-link"))
        })
        .collect()
}

#[test]
fn a_deep_link_plugin_never_ships_without_single_instance() {
    let root = root();
    let found = deep_linkers(&root);

    // The rule is worth nothing if it has nothing to look at. This repository
    // registers a URL scheme; a run in which no manifest does is a run in which
    // the scan broke, not one in which the danger went away.
    assert!(
        !found.is_empty(),
        "no manifest in the tree declares tauri-plugin-deep-link. Either the \n\
         deep link was removed — in which case delete this file deliberately, and \n\
         `post::arrived` with it — or the scan above stopped seeing it, which is \n\
         the failure this assertion exists to make loud.",
    );

    for manifest in found {
        let text = uncommented(&manifest);
        let name = shown(&root, &manifest);

        let line = text
            .lines()
            .map(str::trim)
            .find(|l| l.starts_with("tauri-plugin-single-instance"))
            .unwrap_or_else(|| {
                panic!(
                    "{name} declares tauri-plugin-deep-link and not \n\
                     tauri-plugin-single-instance.\n\
                     On Windows and Linux the deep-link plugin only hears a cold start, so \n\
                     a URL arriving while the application is open starts a *second* one. \n\
                     For Ksav that means the source waits in the wrong process (the inbox \n\
                     is a `static`) and the duplicate republishes the endpoint file, taking \n\
                     the whole Girsa pairing with it. See the note in that manifest."
                )
            });

        // Without the feature the plugin still stops the duplicate, and the URL
        // the duplicate was carrying is dropped on the floor — which is the same
        // silence, arriving through the fix.
        assert!(
            line.contains("\"deep-link\""),
            "{name}: tauri-plugin-single-instance is declared without its \n\
             `deep-link` feature:\n  {line}\n\
             Without it the second process is stopped and the URL it was launched \n\
             with is thrown away, so a send still does nothing — the same silence, \n\
             arriving through the fix for it.",
        );

        // Gated, and gated to the platforms that need it: macOS routes URLs
        // through the app delegate and wants neither plugin. An ungated
        // dependency would compile a Windows workaround into the macOS bundle.
        let block = text
            .lines()
            .filter(|l| l.trim_start().starts_with("[target."))
            .find(|l| l.contains("windows") && l.contains("linux"))
            .unwrap_or_else(|| {
                panic!(
                    "{name}: tauri-plugin-single-instance is not under a \n\
                     `[target.'cfg(any(windows, target_os = \"linux\"))'.dependencies]` \n\
                     block. macOS delivers URLs through the app delegate and needs \n\
                     neither plugin."
                )
            });
        assert!(
            block.contains("dependencies"),
            "{name}: {block} is not a dependencies table",
        );
    }
}

#[test]
fn single_instance_is_registered_before_every_other_plugin() {
    let root = root();
    let lib = root
        .join("ksav")
        .join("app")
        .join("src-tauri")
        .join("src")
        .join("lib.rs");
    let text = std::fs::read_to_string(&lib).expect("the shell's lib.rs is readable");

    // Comment prose in that file is *about* this plugin at length, so the search
    // is for the call and not the name.
    let single = text
        .find("tauri_plugin_single_instance::init")
        .unwrap_or_else(|| {
            panic!(
                "{}: the shell does not call tauri_plugin_single_instance::init. \n\
                 The dependency being present is not the fix; registering it is.",
                shown(&root, &lib)
            )
        });

    // Every *other* plugin registration in the file. The exclusion reads the
    // text at the match and not the matched pattern: `match_indices` hands back
    // the needle it was given, so a filter over that would have excluded nothing
    // and this test would have compared the plugin against itself. It did, and
    // said so — eight bytes apart, which is the length of `.plugin(`.
    const CALL: &str = ".plugin(tauri_plugin_";
    let ours = format!("{CALL}single_instance");
    let first_other = text
        .match_indices(CALL)
        .map(|(at, _)| at)
        .find(|at| !text[*at..].starts_with(&ours))
        .expect("the shell registers other plugins too");

    assert!(
        single < first_other,
        "{}: another plugin is registered before tauri-plugin-single-instance \n\
         (at byte {first_other}, against {single}).\n\
         This is the plugin that decides whether the process is going to be an \n\
         application at all — the second instance forwards its argv and exits from \n\
         inside this plugin's setup, so everything registered above it runs in a \n\
         process that is about to disappear.",
        shown(&root, &lib),
    );
}

#[test]
fn the_registered_scheme_is_the_one_the_parser_reads() {
    let root = root();
    let conf = root
        .join("ksav")
        .join("app")
        .join("src-tauri")
        .join("tauri.conf.json");
    let text = std::fs::read_to_string(&conf).expect("tauri.conf.json is readable");
    let value: serde_json::Value =
        serde_json::from_str(&text).expect("tauri.conf.json is valid JSON");

    let schemes = value
        .pointer("/plugins/deep-link/desktop/schemes")
        .and_then(serde_json::Value::as_array)
        .unwrap_or_else(|| {
            panic!(
                "{}: no plugins.deep-link.desktop.schemes. The installer registers \n\
                 nothing with the operating system, so `ksav://` is an unknown \n\
                 protocol and every citation in every exported PDF is dead.",
                shown(&root, &conf)
            )
        });

    let schemes: Vec<&str> = schemes
        .iter()
        .filter_map(serde_json::Value::as_str)
        .collect();
    assert_eq!(
        schemes,
        vec![ksav_engine::post::scheme()],
        "{}: the scheme registered with the operating system is not the scheme \n\
         `girsa-post` parses ({:?}). A rename on either side gives a deep link that \n\
         opens Ksav and then does nothing with the URL that opened it.",
        shown(&root, &conf),
        ksav_engine::post::scheme(),
    );
}

#[test]
fn the_shell_still_hands_arrivals_to_the_engine() {
    let root = root();
    let lib = root
        .join("ksav")
        .join("app")
        .join("src-tauri")
        .join("src")
        .join("lib.rs");
    let text = std::fs::read_to_string(&lib).expect("the shell's lib.rs is readable");

    // The single-instance plugin forwards argv *into the deep-link listener*, so
    // there is deliberately no second delivery path here. That is the whole
    // reason the `deep-link` feature is asked for above, and it only holds while
    // the listener below is the one place a URL is turned into an arrival.
    for call in ["on_open_url", "girsa_post::deep_link", "post::arrived"] {
        assert!(
            text.contains(call),
            "{}: the shell no longer calls `{call}`. A URL that reaches the right \n\
             process and is not parsed into the inbox is the same silence as one \n\
             that reached the wrong process.",
            shown(&root, &lib),
        );
    }

    // One route, not two: a second `post::arrived` call site would be a second
    // way for a source to arrive, and the two would drift the way the two
    // delivery paths this file exists to collapse already did.
    assert_eq!(
        text.matches("post::arrived").count(),
        1,
        "{}: `post::arrived` is called more than once. The forwarded argv and the \n\
         cold start deliberately share one listener.",
        shown(&root, &lib),
    );

    // Desktop is pushed to rather than polling: the engine's arrival hook is
    // wired to a Tauri event, so both the loopback and `ksav://` reach the page
    // without a second polling loop.
    assert!(
        text.contains("on_arrival") && text.contains("girsa-arrival"),
        "{}: the shell no longer wires the engine's arrival notice to the page",
        shown(&root, &lib),
    );

    // And the manifest that carries the reasoning is the one the reader is sent
    // to from three other places.
    let manifest = shell_manifest(&root);
    let raw = std::fs::read_to_string(&manifest).expect("the shell manifest is readable");
    assert!(
        raw.contains("cold") && raw.contains("endpoint file"),
        "{}: the note explaining why single-instance is here is gone. It is a \n\
         platform workaround with no visible symptom on the machine of whoever \n\
         next decides it looks unused.",
        shown(&root, &manifest),
    );
}

/// G9. Whichever copy ran last must not own the scheme.
///
/// `register_all()` used to run in `setup` unconditionally, and on Windows that
/// rewrites `HKCU\Software\Classes\ksav\shell\open\command` to the running
/// executable every single start. The most recently launched build wins, and on
/// the machine of anybody working on this that is a `cargo run` out of
/// `target/debug` — so a source sent from Girsa opens a development build, or a
/// build that has since been deleted, and nothing says so.
///
/// The plugin does not intend that use: its own doc calls `register_all` a
/// repair for *"an AppImage that was not properly registered"*. So the shell
/// asks first, and `scheme.rs` holds the rule. This test is what stops the
/// unconditional call coming back — it is one line to write and it looks
/// harmless.
#[test]
fn the_scheme_is_not_claimed_on_every_start() {
    let root = root();
    let dir = root.join("ksav").join("app").join("src-tauri").join("src");
    let lib = dir.join("lib.rs");
    // Comments stripped, because the paragraph above `scheme::decide` explains
    // what `register_all()` used to do and names it while doing so.
    let text = uncommented(&lib);

    assert!(
        text.contains("register_all"),
        "{}: the shell no longer registers `ksav://` at all. An AppImage, or any \n\
         copy the installer never touched, then answers no URL and the pairing is \n\
         a feature nobody can reach.",
        shown(&root, &lib)
    );
    // With the parenthesis. Without it a renamed `scheme::decideX` satisfies the
    // check by containing the old name as a substring — which is how the first
    // spelling of this passed its own mutation test.
    assert!(
        text.contains("scheme::decide("),
        "{}: `register_all()` is being called without asking who owns the scheme \n\
         first. It rewrites the registration to the running executable, so the most \n\
         recently launched build takes it — which is a development build, on every \n\
         machine where one exists. `src/scheme.rs` holds the rule.",
        shown(&root, &lib)
    );

    let scheme = dir.join("scheme.rs");
    let rule = std::fs::read_to_string(&scheme)
        .unwrap_or_else(|_| panic!("{}: the rule is gone", shown(&root, &scheme)));
    // The four answers. A rule that loses one of them has lost a finding: without
    // `Theirs` the development build takes it back, and without `Stale` an
    // uninstall leaves the scheme pointing at nothing for good.
    for arm in ["Ours", "Vacant", "Stale", "Theirs"] {
        assert!(
            rule.contains(arm),
            "{}: the ownership rule no longer has a `{arm}` answer.",
            shown(&root, &scheme)
        );
    }
}

/// G10. An uninstall has to take the registration with it.
///
/// The installer registers the scheme from `tauri.conf.json` and the uninstaller
/// removes what the installer wrote — but the application also wrote one, at
/// runtime, into `HKCU`, and nothing has ever removed *that*. So `ksav://`
/// survived the uninstall pointing at an executable that was gone, and the next
/// source sent from Girsa opened nothing with no error anywhere.
#[test]
fn uninstalling_takes_the_registration_away() {
    let root = root();
    let base = root.join("ksav").join("app").join("src-tauri");
    let conf = base.join("tauri.conf.json");
    let value: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&conf).expect("tauri.conf.json is readable"))
            .expect("tauri.conf.json is valid JSON");

    let hooks = value
        .pointer("/bundle/windows/nsis/installerHooks")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_else(|| {
            panic!(
                "{}: no bundle.windows.nsis.installerHooks. The uninstaller removes \n\
                 the keys the installer wrote and knows nothing about the one the \n\
                 application wrote at runtime, so `ksav://` outlives the uninstall.",
                shown(&root, &conf)
            )
        });

    let hook = base.join(hooks.replace('/', std::path::MAIN_SEPARATOR_STR));
    let text = std::fs::read_to_string(&hook)
        .unwrap_or_else(|_| panic!("{}: the hook it names is not there", shown(&root, &hook)));
    assert!(
        text.contains("NSIS_HOOK_PREUNINSTALL"),
        "{}: the hook file defines no uninstall macro, so it runs at no point.",
        shown(&root, &hook)
    );
    // Both, and the second is the one that is easy to forget: the marker records
    // which copy holds the scheme, and a marker outliving the executable it names
    // is a claim nothing can answer for.
    for line in [r"Software\Classes\ksav", "scheme-owner.txt"] {
        assert!(
            text.contains(line),
            "{}: the uninstall hook no longer removes `{line}`.",
            shown(&root, &hook)
        );
    }
}

/// #104. The shell asked the operating system about a scheme it spelled itself.
///
/// `app.deep_link().is_registered("ksav")` was a third carrier of the scheme —
/// `tauri.conf.json` and `girsa-post` held the other two, and both were fenced
/// against each other. Rename the app, and the config's copy and the parser
/// move together while this one keeps asking about `ksav`: it receives `false`,
/// `scheme.rs` calls that "nobody has claimed it", and `register_all()` runs on
/// every start — the exact behaviour G9 exists to stop, restored by a rename
/// that every test in this file would have called green.
#[test]
fn the_shell_asks_about_the_scheme_the_parser_names() {
    let root = root();
    let lib = root
        .join("ksav")
        .join("app")
        .join("src-tauri")
        .join("src")
        .join("lib.rs");
    let text = uncommented(&lib);

    assert!(
        text.contains("ksav_engine::post::scheme()"),
        "{}: the shell no longer asks the engine what the scheme is. The value \n\
         has to come from `post::scheme()`, which is what the deep link parser \n\
         reads, rather than from a literal beside `is_registered`.",
        shown(&root, &lib)
    );

    // The ask itself. A literal here is the finding, even when it currently
    // happens to be the right literal.
    for (n, line) in text.lines().enumerate() {
        if line.contains("is_registered") && !line.trim_start().starts_with("//") {
            assert!(
                !line.contains('"'),
                "{}:{}: `is_registered` is asked about a written-down scheme. A \n\
                 rename would update the config and the parser and leave this \n\
                 question about a scheme nobody uses. Ask `post::scheme()`.\n  {line}",
                shown(&root, &lib),
                n + 1
            );
        }
    }
}

/// #104. No tool is assumed to live at an absolute path under `/usr/bin`.
///
/// The AppImage bundler and the runtime's MIME registration both failed on
/// NixOS because a tool was resolved as `/usr/bin/xdg-mime` rather than through
/// `PATH`. The bundler is not ours to fix; what is ours is that no source file
/// repeats the assumption, and that the failure names the tool when the
/// descriptor is missing (`scheme::registration_advice`).
#[test]
fn no_source_file_assumes_a_tool_lives_in_usr_bin() {
    let root = root();
    let dir = root.join("ksav").join("app").join("src-tauri").join("src");
    let mut found = Vec::new();
    let mut checked = 0;
    for entry in std::fs::read_dir(&dir).expect("the shell's src/ is readable") {
        let path = entry.expect("a readable entry").path();
        if path.extension().and_then(|e| e.to_str()) != Some("rs") {
            continue;
        }
        checked += 1;
        let text = std::fs::read_to_string(&path).expect("a readable source file");
        for (n, line) in text.lines().enumerate() {
            // A shebang is `#!/usr/bin/env`, which names no tool.
            let code = line.trim_start();
            if code.starts_with("//") || code.starts_with("#!") {
                continue;
            }
            if line.contains("/usr/bin/") || line.contains("/usr/local/bin/") {
                found.push(format!(
                    "{}:{}: {}",
                    shown(&root, &path),
                    n + 1,
                    line.trim()
                ));
            }
        }
    }
    assert!(checked > 0, "{}: swept no files at all", shown(&root, &dir));
    assert!(
        found.is_empty(),
        "a tool is looked for at a hardcoded absolute path, which is false on \n\
         NixOS and any distribution that does not put userland in /usr/bin \n\
         (#104). Resolve it through PATH, or say which tool is missing:\n  {}",
        found.join("\n  ")
    );
}

/// The desktop shell hands the page the compile budget it is actually using.
///
/// #109: the client held its own `COMPILE_TIMEOUT_MS = 20_000` and a comment
/// saying it mirrored the server's — true only at the default, because
/// `KSAV_COMPILE_TIMEOUT_MS` moved one half and not the other. The desktop
/// build talks in-process, so no HTTP reply can carry the value to it; the
/// shell sets `window.__ksavCompileTimeoutMs` from `compile_deadline()` before
/// the writer can start a compile, and the page reads it
/// (`app/src/compiletime.ts`).
///
/// Asserted here rather than in the TypeScript suite because it is Rust and the
/// JavaScript tests do not parse Rust. A shell that stopped calling
/// `compile_deadline()` — or that grew a second literal — would silently
/// restore the issue on the desktop build alone, which is the build the issue
/// was reported against.
#[test]
fn the_desktop_shell_tells_the_page_the_budget_it_uses() {
    let root = root();
    let shell = std::fs::read_to_string(
        root.join("ksav")
            .join("app")
            .join("src-tauri")
            .join("src")
            .join("lib.rs"),
    )
    .expect("the shell's lib.rs is readable");
    assert!(
        shell.contains("__ksavCompileTimeoutMs"),
        "the shell still hands the compile budget to the page (#109): \n\
         app/src/compiletime.ts reads window.__ksavCompileTimeoutMs, and a \n\
         shell that stopped setting it would leave the desktop on its own \n\
         hardcoded default"
    );
    assert!(
        shell.contains("compile_deadline()"),
        "and it reads the engine's own deadline rather than restating a number"
    );
    assert!(
        !shell.contains("20_000"),
        "no second copy of the default: the budget comes from compile_deadline()"
    );
}
