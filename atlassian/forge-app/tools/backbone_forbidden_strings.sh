#!/usr/bin/env bash
# Layer-0 forbidden-value gate (fail closed). Thin wrapper over the syntax-tree checker backbone_forbidden_strings.mjs.
# Resolver responses must never carry UNKNOWN or NOT_AVAILABLE as status values (INITIALIZING is a permitted genuine first-run state); comparisons that READ a status,
# type positions and the separate riskTier / snapshotKind enums are exempt (by field name, in the checker).
# Exit codes: 0 none found | 1 found | 2 gate error | 3 required file missing | 127 node or typescript missing
# usage: backbone_forbidden_strings.sh [file...]   FT_L0_ROOT overrides the app root (negative tests).
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v node >/dev/null 2>&1 || { echo "MISSING_REQUIRED_TOOL: node" >&2; exit 127; }
exec node "$HERE/backbone_forbidden_strings.mjs" "$@"
