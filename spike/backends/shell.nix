# The Phase 0 backends spike (BACKENDS.md §9 step 0): TeX Live (full, so the
# spike measures what a document needs rather than what a partial install has)
# plus ConTeXt LMTX, which TeX Live 2025 ships as `context`/`luametatex`.
{ pkgs ? import <nixpkgs> {} }:
pkgs.mkShell {
  packages = [ pkgs.texliveFull pkgs.poppler-utils pkgs.mupdf pkgs.hyperfine ];
}
