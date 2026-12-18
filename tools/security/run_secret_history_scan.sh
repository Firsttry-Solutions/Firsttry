#!/usr/bin/env bash
# Full-history secret scan (gitleaks) with reviewed per-fingerprint allowlist.
# Output is redacted: findings are reported by rule / file / commit / fingerprint only.
# Exit 0: no non-allow-listed finding. Exit 1: findings or invalid allowlist. Exit 2: tooling error.
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
OUT="${1:-${RUNNER_TEMP:-/tmp}/secret-history}"
mkdir -p "$OUT"
GL="${GITLEAKS_BIN:-gitleaks}"
command -v "$GL" >/dev/null || { echo "gitleaks not found (set GITLEAKS_BIN)"; exit 2; }

node tools/security/allowlist_to_ignore.mjs tools/security/secret_allowlist.json "$OUT/gitleaksignore" || exit 1

rc=0
"$GL" detect --source . --config .gitleaks.toml --log-opts="--all" --redact \
  --gitleaks-ignore-path "$OUT/gitleaksignore" \
  --report-format json --report-path "$OUT/findings.json" --no-banner --exit-code 7 >"$OUT/gitleaks.log" 2>&1 || rc=$?
tail -n 3 "$OUT/gitleaks.log" || true
if [ "$rc" -ne 0 ] && [ "$rc" -ne 7 ]; then echo "gitleaks tooling error rc=$rc"; exit 2; fi

node tools/security/summarize_findings.mjs "$OUT/findings.json" "$OUT/summary.md" || exit 1
