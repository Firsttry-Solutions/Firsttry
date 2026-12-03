#!/usr/bin/env bash
# Static verification of the publication set. Exit 1 on any violation.
set -euo pipefail
cd "$(dirname "$0")"
fail=0; bad(){ echo "VIOLATION: $*"; fail=1; }
# 1. forbidden content
find . -type f \( -name '*bomb*' -o -name '*malformed*' -o -name '*tampered*' -o -name '*before-remediation*' -o -name 'fixtures.json' -o -path '*/fixtures/*' -o -name '*.cjs' \) | while read -r f; do echo "VIOLATION: forbidden file $f"; done | grep . && fail=1 || true
# 2. no network-capable APIs or external resources in the standalone tools
for f in tools/offline-verifier/index.html tools/permission-explainer/index.html; do
  grep -nE 'fetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|navigator\.serviceWorker' "$f" && bad "$f uses a network API" || true
  grep -nE '<(script|link|img|iframe|source)[^>]+(src|href)=["'"'"']https?:' "$f" && bad "$f loads an external resource" || true
  grep -q "connect-src 'none'" "$f" || bad "$f lacks connect-src 'none'"
  grep -q "default-src 'none'" "$f" || bad "$f lacks default-src 'none'"
done
# 3. demo must be labelled synthetic
grep -q 'SYNTHETIC DEMO' demo/index.html || bad "demo lacks the synthetic banner"
# 4. guides carry the disclosure and the limits section
for g in guides/*.md; do grep -q 'Disclosure' "$g" || bad "$g lacks the disclosure"; grep -q '## Limits' "$g" || bad "$g lacks a Limits section"; done
# 5. required files present
for f in tools/offline-verifier/index.html tools/permission-explainer/index.html downloads/Jira-Access-Review-Workbook.xlsx downloads/synthetic-sample-evidence-pack.zip demo/index.html; do [ -s "$f" ] || bad "missing $f"; done
# 6. sample pack verifies
V=../../atlassian/forge-app/tools/verify_evidence_pack.mjs
if command -v node >/dev/null && [ -f "$V" ]; then node "$V" downloads/synthetic-sample-evidence-pack.zip | head -1 | grep -q INTEGRITY_VERIFIED || bad "sample pack does not verify"; fi
[ "$fail" = 0 ] && echo "PUBLISH_SET_OK" || { echo "PUBLISH_SET_FAILED"; exit 1; }
