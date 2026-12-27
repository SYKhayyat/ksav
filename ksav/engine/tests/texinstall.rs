//! Getting LaTeX (`BACKENDS.md` §8, §9 step 7): where Ksav finds a TeX, whose
//! it is, the one command that adds what it lacks, and the install the button
//! runs. Nothing here downloads: the install itself is
//! `#[ignore]`d, and run by hand with `--ignored`.

#![cfg(not(target_arch = "wasm32"))]

use std::path::{Path, PathBuf};

use ksav_engine::{tex, texinstall};

/// The flake's `texliveFor` list, which is the TeX CI builds with.
fn flake_packages() -> Vec<String> {
    let flake =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../flake.nix"))
            .unwrap();
    let start = flake
        .find("withPackages (ps: with ps; [")
        .expect("texliveFor");
    let body = &flake[start..];
    let body = &body[body.find('[').unwrap() + 1..body.find("]);").unwrap()];
    body.split_whitespace().map(str::to_owned).collect()
}

#[test]
fn the_button_installs_what_ci_builds_with() {
    let _env = crate::env_lock();
    let mut flake = flake_packages();
    flake.sort();
    let mut ours: Vec<String> = tex::TL_PACKAGES.iter().map(|s| (*s).to_owned()).collect();
    ours.sort();
    assert_eq!(
        ours, flake,
        "tex::TL_PACKAGES and the flake's texliveFor differ"
    );
}

#[test]
fn every_checked_file_comes_in_a_package_the_button_installs() {
    let _env = crate::env_lock();
    for (file, pkg) in tex::PACKAGES {
        assert!(
            tex::TL_PACKAGES.contains(pkg),
            "{file} comes in {pkg}, which the button does not install"
        );
    }
}

fn install(lualatex: &str, source: tex::Source, missing: &[&'static str]) -> tex::Install {
    tex::Install {
        lualatex: PathBuf::from(lualatex),
        source,
        missing: missing.to_vec(),
    }
}

#[test]
fn the_fix_is_one_command_for_the_tex_there_is() {
    let _env = crate::env_lock();
    let missing = ["reledmac.sty", "suffix.sty", "xargs.sty"];
    let tl = install(
        "/usr/local/texlive/2025/bin/x86_64-linux/lualatex",
        tex::Source::TexLive,
        &missing,
    );
    assert_eq!(tl.missing_packages(), ["reledmac", "xargs", "bigfoot"]);
    // The `tlmgr` beside the TeX that was found, spelled the way this platform
    // runs it: `tlmgr.bat` on Windows.
    let tlmgr = std::path::Path::new("/usr/local/texlive/2025/bin/x86_64-linux")
        .join(if cfg!(windows) { "tlmgr.bat" } else { "tlmgr" });
    assert_eq!(
        tl.fix().unwrap(),
        format!("{} install reledmac xargs bigfoot", tlmgr.display())
    );
    let mik = install(
        "C:/MiKTeX/miktex/bin/x64/lualatex",
        tex::Source::MikTex,
        &missing,
    );
    assert_eq!(
        mik.fix().unwrap(),
        "miktex packages install reledmac xargs bigfoot"
    );
    let nix = install(
        "/nix/store/x-texlive/bin/lualatex",
        tex::Source::Nix,
        &missing,
    );
    assert!(nix.fix().unwrap().contains("#texlive"));
    let none = install("/usr/bin/lualatex", tex::Source::System, &[]);
    assert_eq!(none.fix(), None);
}

#[test]
fn whose_tex_it_is_is_read_off_where_it_lives() {
    let _env = crate::env_lock();
    assert_eq!(
        tex::source_of(Path::new("/nix/store/abc-texlive/bin/lualatex"), false),
        tex::Source::Nix
    );
    assert_eq!(
        tex::source_of(Path::new("/opt/MiKTeX/bin/lualatex"), false),
        tex::Source::MikTex
    );
    assert_eq!(
        tex::source_of(Path::new("/nowhere/bin/lualatex"), false),
        tex::Source::System
    );
    assert_eq!(
        tex::source_of(Path::new("/nix/store/abc-texlive/bin/lualatex"), true),
        tex::Source::Ksav
    );
}

#[test]
fn the_profile_keeps_everything_in_ksavs_folder() {
    let _env = crate::env_lock();
    let home = Path::new("/data/ksav/tex");
    let profile = texinstall::profile(home);
    assert!(
        profile.contains("selected_scheme scheme-basic\n"),
        "{profile}"
    );
    assert!(profile.contains("TEXDIR /data/ksav/tex\n"), "{profile}");
    assert!(profile.contains("instopt_adjustpath 0\n"), "{profile}");
    assert!(
        profile.contains("tlpdbopt_install_docfiles 0\n"),
        "{profile}"
    );
    for line in profile.lines().filter(|l| l.starts_with("TEXMF")) {
        assert!(
            line.contains("/data/ksav/tex/"),
            "{line} is outside Ksav's folder"
        );
    }
}

/// Ksav's own TeX wins over the PATH, and its `kpsewhich` is the one asked.
/// One test sets `KSAV_TEX_HOME`, so nothing else here reads it.
#[cfg(unix)]
#[test]
fn ksavs_own_tex_is_found_first() {
    let _env = crate::env_lock();
    use std::os::unix::fs::PermissionsExt;
    let home = std::env::temp_dir().join(format!("ksav-tex-home-{}", std::process::id()));
    let bin = home.join("bin").join("x86_64-linux");
    std::fs::create_dir_all(&bin).unwrap();
    let script = |name: &str, body: &str| {
        let p = bin.join(name);
        std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    script("lualatex", "exit 0");
    // Every package but wrapfig.
    let found: String = tex::PACKAGES
        .iter()
        .filter(|(f, _)| *f != "wrapfig.sty")
        .map(|(f, _)| format!("echo /t/{f}\n"))
        .collect();
    script("kpsewhich", &found);
    std::env::set_var("KSAV_TEX_HOME", &home);
    let got = tex::detect().expect("Ksav's own lualatex");
    assert_eq!(got.lualatex, bin.join("lualatex"));
    assert_eq!(got.source, tex::Source::Ksav);
    assert_eq!(got.missing, ["wrapfig.sty"]);
    assert_eq!(
        got.fix().unwrap(),
        format!("{} install wrapfig", bin.join("tlmgr").display())
    );
    let status = texinstall::status();
    assert_eq!(status["own"], true);
    assert_eq!(status["source"], "ksav");
    assert_eq!(status["install"]["state"], "idle");
    // Remove takes it away, and the status says so.
    let after = texinstall::tex_request(r#"{"do":"remove"}"#).unwrap();
    assert_eq!(after["own"], false);
    assert!(!home.exists());
    std::env::remove_var("KSAV_TEX_HOME");
}

#[test]
fn an_unknown_action_is_refused() {
    let _env = crate::env_lock();
    assert!(texinstall::tex_request(r#"{"do":"explode"}"#).is_err());
}

/// #323: a mirror redirect must not land the executable installer on HTTP.
#[test]
fn the_installer_downloads_only_over_https() {
    let _env = crate::env_lock();
    let args: Vec<String> = texinstall::curl_args(
        "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final/install-tl-unx.tar.gz",
        Path::new("/tmp/install-tl-unx.tar.gz"),
    )
    .into_iter()
    .map(|a| a.to_string_lossy().into_owned())
    .collect();
    let at = args
        .iter()
        .position(|a| a == "--proto-redir")
        .expect("curl is told which protocols a redirect may use");
    assert_eq!(args.get(at + 1).map(String::as_str), Some("=https"));
    let at = args
        .iter()
        .position(|a| a == "--proto")
        .expect("curl is told which protocols the first request may use");
    assert_eq!(args.get(at + 1).map(String::as_str), Some("=https"));
}

/// #323: the release installed is a frozen one, named in the source, not
/// whatever the rolling `tlnet` is serving today.
#[test]
fn the_release_is_pinned_to_a_frozen_tlnet_final() {
    let _env = crate::env_lock();
    assert!(
        texinstall::MIRROR.starts_with("https://"),
        "{}",
        texinstall::MIRROR
    );
    assert!(
        texinstall::MIRROR.ends_with(&format!("/texlive/{}/tlnet-final", texinstall::TL_RELEASE)),
        "{} is not TeX Live {}'s frozen release",
        texinstall::MIRROR,
        texinstall::TL_RELEASE
    );
    assert!(
        !texinstall::MIRROR.ends_with("/tlnet"),
        "the rolling tlnet serves different bytes next month"
    );
    assert_eq!(
        texinstall::installer_url(),
        format!("{}/{}", texinstall::MIRROR, texinstall::archive())
    );
}

/// #323: the digest believed is a constant in the source, and the mirror's
/// sibling `.sha512` is never fetched.
#[test]
fn the_digest_is_the_one_pinned_in_the_source_not_the_mirrors_word() {
    let _env = crate::env_lock();
    // One download, the archive itself: nothing asks the channel that served the
    // file what the file's checksum is.
    let plan = texinstall::downloads(Path::new("/tmp/work"));
    assert_eq!(plan.len(), 1, "{plan:?}");
    assert_eq!(plan[0].0, texinstall::installer_url());
    assert!(
        !plan.iter().any(|(u, _)| u.contains("sha512")),
        "a checksum is fetched from the mirror: {plan:?}"
    );

    // What it is checked against is the compile-time constant for this platform.
    let constant = if cfg!(windows) {
        texinstall::ARCHIVE_SHA512_WINDOWS
    } else {
        texinstall::ARCHIVE_SHA512_UNX
    };
    assert_eq!(texinstall::pinned_sha512(), constant);

    // Bytes that are not the installer are refused, either for having no pin in
    // this build or for not matching the pin; the message names the archive.
    let err = texinstall::verify_installer(b"not the installer").unwrap_err();
    assert!(err.contains("checksum") || err.contains("pinned"), "{err}");
    assert!(err.contains(texinstall::archive()), "{err}");
}

/// #323: the sha512 comparison is against a value this file holds, checked
/// against a vector computed here (sha512 of `abc`), with no network.
#[test]
fn the_digest_comparison_is_sha512_of_the_whole_file() {
    let _env = crate::env_lock();
    let abc = "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a\
               2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f";
    assert!(texinstall::digest_matches(b"abc", abc));
    assert!(texinstall::digest_matches(b"abc", &abc.to_uppercase()));
    assert!(!texinstall::digest_matches(b"abcd", abc));
    assert!(!texinstall::digest_matches(b"abc", ""));
}

/// The real install, from CTAN. Minutes and a few hundred megabytes, so only
/// when asked for.
/// The real thing: a download of TeX Live, so it is run by hand, not by the
/// suite — `cargo test --test main -- texinstall:: -- --ignored`.
#[test]
#[ignore = "downloads TeX Live; run it by hand with --ignored"]
fn the_button_installs_a_tex_that_builds() {
    let _env = crate::env_lock();
    // Under KSAV_TEX_HOME if set, else the real data folder.
    texinstall::start();
    loop {
        match texinstall::state() {
            texinstall::State::Running { .. } => {
                std::thread::sleep(std::time::Duration::from_secs(5));
            }
            texinstall::State::Done => break,
            other => panic!("{other:?}"),
        }
    }
    let found = tex::detect().unwrap();
    assert_eq!(found.source, tex::Source::Ksav);
    assert!(found.missing.is_empty(), "{:?}", found.missing);
}

/// #324: a home with a space or a Hebrew letter still makes a profile whose
/// every path line is one field, and the safe path itself is untouched.
#[test]
fn a_profile_survives_a_home_with_a_space_or_a_hebrew_letter() {
    let _env = crate::env_lock();
    for home in [
        Path::new("/home/a user/.local/share/ksav/tex"),
        Path::new("/home/משה/.local/share/ksav/tex"),
        Path::new("/home/a#b/.local/share/ksav/tex"),
    ] {
        let profile = texinstall::profile(home);
        for line in profile.lines().filter(|l| l.starts_with("TEX")) {
            assert_eq!(
                line.split_whitespace().count(),
                2,
                "line is not key and one field: {line}"
            );
        }
        assert!(
            profile.contains("TEXDIR "),
            "the profile still installs into a directory:\n{profile}"
        );
    }
    let safe = Path::new("/data/ksav/tex");
    assert!(texinstall::profile(safe).contains("TEXDIR /data/ksav/tex\n"));
    assert_eq!(tex::safe_home(safe.to_path_buf()), safe);
}
