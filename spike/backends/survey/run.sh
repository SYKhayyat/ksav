#!/usr/bin/env bash
# Compiles the small Hebrew survey files. A `*-fails` file is expected to fail:
# it records a limit of the engine or of the TeX Live Ksav ships. A
# `*-loses-text` file compiles and silently drops text, which pdftotext proves.
set -u
shopt -s nullglob
cd "$(dirname "$0")"
export PATH=/home/shaul/.cache/ksav-crew/texlive/bin:$PATH
export OSFONTDIR="$(cd ../../../ksav/engine/assets/fonts && pwd)"
status=0
clean() {
  rm -f ./*.aux ./*.log ./*.out ./*.pdf ./*.tuc ./*.tmp ./*.fls ./*.fdb_latexmk
  rm -f latex-*.Aend latex-*.Bend latex-*.Cend latex-*.Dend latex-*.Eend latex-*.Fend latex-*.Gend
  rm -f latex-*.eledsec* latex-*.[0-9] latex-*.[0-9]R
}
for f in latex-*.tex; do
  case "$f" in *-fails*|preamble-*) continue;; esac
  if lualatex -interaction=nonstopmode -halt-on-error "$f" >/dev/null 2>&1; then
    # reledmac/reledpar need a second pass for their notes to print
    lualatex -interaction=nonstopmode -halt-on-error "$f" >/dev/null 2>&1 || true
    echo "ok   $f"
  else
    echo "FAIL $f"; status=1
  fi
done
for f in latex-*-fails.tex; do
  # nested \edtext inside a footnote can fail on the second pass, not the first
  lualatex -interaction=nonstopmode -halt-on-error "$f" >/dev/null 2>&1 || true
  if lualatex -interaction=nonstopmode -halt-on-error "$f" >/dev/null 2>&1; then
    echo "UNEXPECTED OK $f"; status=1
  else
    echo "failed as expected $f"
  fi
done
for f in context-*.tex; do
  case "$f" in context-preamble.tex|*-fails*|*-loses-text*) continue;; esac
  if context --batchmode "$f" >/dev/null 2>&1; then echo "ok   $f"; else echo "FAIL $f"; status=1; fi
done
for f in context-*-loses-text.tex; do
  if context --batchmode --once "$f" >/dev/null 2>&1; then
    txt=$(pdftotext "${f%.tex}.pdf" - 2>/dev/null || true)
    if echo "$txt" | grep -q "חיצוני" && ! echo "$txt" | grep -q "פנימי"; then
      echo "compiles but loses a nested note: $f"
    else
      echo "UNEXPECTED TEXT $f: $txt"; status=1
    fi
  else
    echo "FAIL $f"; status=1
  fi
done
for f in context-*-fails.tex; do
  if context --batchmode --once "$f" >/dev/null 2>&1; then echo "UNEXPECTED OK $f"; status=1; else echo "failed as expected $f"; fi
done
for f in typst-*.typ; do
  if typst compile "$f" "${f%.typ}.pdf" >/dev/null 2>&1; then echo "ok   $f"; else echo "FAIL $f"; status=1; fi
done
clean
exit $status
