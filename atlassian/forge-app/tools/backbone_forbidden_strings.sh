#!/usr/bin/env bash
# Layer-0 forbidden-string gate (fail closed).
# Resolver responses must never carry the strings UNKNOWN, INITIALIZING or NOT_AVAILABLE as values.
# Comparisons that READ an inbound status (=== / !==) are not emissions and are not counted.
# Covered forms: "X", `X`, quoted with inner whitespace (" X "), and unquoted object keys (X: ...).
# KNOWN LIMITATION (by design, recorded in the R18 ledger): single-quoted literals are out of scope because the resolver legitimately
# uses 'UNKNOWN' for the separate riskTier / snapshotKind enums, and string concatenation or computed values cannot be found by a
# textual scan. Runtime behaviour is covered by tests/backbone_layer0_handler_correlation.test.ts and verify_backbone_contract.mjs.
#
# Exit codes:
#   0   search ran and found no emitted forbidden string
#   1   forbidden string found
#   2   search failed (ripgrep returned an error)
#   3   a required source file is missing
#   127 ripgrep is not installed
# usage: backbone_forbidden_strings.sh [file...]   (default: the L0 resolver sources)
# FT_L0_ROOT overrides the app root (used by the negative tests).
set -u
ROOT="${FT_L0_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
if [ "$#" -gt 0 ]; then FILES=("$@"); else FILES=(src/gadget-resolver.ts src/backbone/scheduler.ts src/backbone/forge-entry.ts src/resolvers/refreshNow.ts); fi

command -v rg >/dev/null 2>&1 || { echo "MISSING_REQUIRED_TOOL: rg" >&2; exit 127; }

status=0
for f in "${FILES[@]}"; do
  path="$ROOT/$f"
  if [ ! -f "$path" ]; then
    echo "GATE_ERROR: required source file missing: $f" >&2
    exit 3
  fi
  rc=0
  hits=$(rg -n -e '["`]\s*(UNKNOWN|INITIALIZING|NOT_AVAILABLE)\s*["`]' -e '\b(UNKNOWN|INITIALIZING|NOT_AVAILABLE)\s*:' "$path") || rc=$?
  case "$rc" in
    0) ;;                      # matches present: filter below
    1) continue ;;             # no matches in this file
    *) echo "GATE_ERROR: rg exited $rc while scanning $f" >&2; exit 2 ;;
  esac
  # A comparison (=== / !==) that directly touches the quoted string only READS a status and is not an emission.
  # Remove exactly those comparison operands, then anything still quoted is an emission. (A line merely containing === is
  # NOT exempt: `x === y ? "UNKNOWN" : z` emits the value.)
  command -v perl >/dev/null 2>&1 || { echo "MISSING_REQUIRED_TOOL: perl" >&2; exit 127; }
  emitted=$(printf '%s\n' "$hits" | perl -ne 's/(?:===|!==)\s*["`]\s*(?:UNKNOWN|INITIALIZING|NOT_AVAILABLE)\s*["`]//g; s/["`]\s*(?:UNKNOWN|INITIALIZING|NOT_AVAILABLE)\s*["`]\s*(?:===|!==)//g; print if /["`]\s*(?:UNKNOWN|INITIALIZING|NOT_AVAILABLE)\s*["`]|\b(?:UNKNOWN|INITIALIZING|NOT_AVAILABLE)\s*:/') || { echo "GATE_ERROR: filter failed on $f" >&2; exit 2; }
  if [ -n "$emitted" ]; then
    echo "FORBIDDEN_STRING_FOUND in $f:" >&2
    printf '%s\n' "$emitted" >&2
    status=1
  fi
done
[ "$status" -eq 0 ] && echo "ok: no forbidden strings emitted in ${#FILES[@]} file(s)"
exit "$status"
