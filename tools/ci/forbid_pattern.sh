#!/usr/bin/env bash
# Fail the gate if PATTERN matches; fail explicitly (not silently pass) if ripgrep itself fails.
# usage: forbid_pattern.sh <label> <pattern> [rg args...]
# rg exit codes: 0 = match (gate FAILS), 1 = no match (gate passes), anything else = error (gate FAILS).
set -u
[ "$#" -ge 2 ] || { echo "usage: forbid_pattern.sh <label> <pattern> [rg args...]" >&2; exit 2; }
label=$1; pattern=$2; shift 2
command -v rg >/dev/null 2>&1 || { echo "MISSING_REQUIRED_TOOL: rg" >&2; exit 127; }
rc=0
rg -n -e "$pattern" "$@" || rc=$?
case "$rc" in
  0) echo "FORBIDDEN_PATTERN_FOUND: $label" >&2; exit 1 ;;
  1) echo "ok: $label not found"; exit 0 ;;
  *) echo "GATE_ERROR: rg exited $rc while checking $label" >&2; exit 2 ;;
esac
