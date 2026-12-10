#!/usr/bin/env bash
# Fail closed when a required verifier is not installed.
# usage: require_tools.sh <tool> [<tool>...]
# Exit 0 only if every tool is on PATH; otherwise print each missing tool and exit 127.
set -u
[ "$#" -gt 0 ] || { echo "require_tools: no tools given" >&2; exit 2; }
missing=0
for tool in "$@"; do
  if command -v "$tool" >/dev/null 2>&1; then
    echo "require_tools: found $tool ($(command -v "$tool"))"
  else
    echo "MISSING_REQUIRED_TOOL: $tool" >&2
    missing=1
  fi
done
[ "$missing" -eq 0 ] || exit 127
