#!/usr/bin/env bash
# build_pages.sh - the ONE deterministic publication build.
#
# Authoritative source : atlassian/forge-app/docs/**  (selected and ordered by atlassian/forge-app/tools/pages_pack_manifest.json)
# Builder              : atlassian/forge-app/tools/build_pages_site.mjs -> build_trust_portal.mjs (vendored marked, no network,
#                        no wall-clock value in the output)
# Artifact directory   : site/  (committed DERIVED output; never edited by hand)
#
# Usage (from anywhere):
#   tools/build_pages.sh                 build into site/ and run the publication gates on it
#   tools/build_pages.sh --check         build into a temp dir, run the gates on it, and FAIL if site/ differs by a single byte
#                                        (this is the mode CI and the deploy workflow use)
#   tools/build_pages.sh --out DIR       build into DIR and run the gates on it
#
# Gates run on every build: verify_pages_site_artifact.sh (shape + placeholders + email allowlist), verify_publication.mjs
# (denylisted domains, unverified contacts, internal markers, approved state text, contact sources) and verify_claims_denylist.mjs
# (unsupported claim phrases: service levels, immutability, signing, encryption detail, retention numbers, entity, compliance).
set -euo pipefail
export LC_ALL=C TZ=UTC

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/atlassian/forge-app"
MODE=build
OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE=check ;;
    --out) OUT="${2:?--out needs a directory}"; shift ;;
    *) echo "usage: $0 [--check] [--out DIR]" >&2; exit 2 ;;
  esac
  shift
done

build_into() {
  local dest="$1"
  FT_PAGES_OUT="$dest" node "$APP/tools/build_pages_site.mjs" >/dev/null
  node "$APP/tools/verify_publication.mjs" --artifact "$dest" --repo-root "$ROOT"
  node "$APP/tools/verify_claims_denylist.mjs" --artifact "$dest" --repo-root "$ROOT"
  bash "$APP/tools/verify_pages_site_artifact.sh" "$dest" >/dev/null || {
    bash "$APP/tools/verify_pages_site_artifact.sh" "$dest" 2>&1 | grep -E "MISSING|PLACEHOLDER|DISALLOWED|FORBIDDEN|FAIL" >&2 || true
    echo "FAIL: verify_pages_site_artifact.sh rejected $dest" >&2
    return 1
  }
}

if [ "$MODE" = check ]; then
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  build_into "$TMP/site"
  if [ ! -d "$ROOT/site" ]; then
    echo "FAIL: committed derived artifact directory site/ is missing" >&2
    exit 1
  fi
  if ! diff -r --no-dereference "$TMP/site" "$ROOT/site" >"$TMP/diff.txt" 2>&1; then
    echo "FAIL: site/ is not byte-identical to what the authoritative source produces (generated drift)." >&2
    head -40 "$TMP/diff.txt" >&2
    echo "Fix: edit atlassian/forge-app/docs/** (never site/) and run tools/build_pages.sh" >&2
    exit 1
  fi
  echo "PASS: site/ equals a fresh build of atlassian/forge-app/docs/** ($(find "$ROOT/site" -type f | wc -l) files, byte-identical)"
  exit 0
fi

DEST="${OUT:-$ROOT/site}"
build_into "$DEST"
echo "built: $DEST ($(find "$DEST" -type f | wc -l) files)"
