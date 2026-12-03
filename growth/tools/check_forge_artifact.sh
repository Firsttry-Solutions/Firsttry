#!/usr/bin/env bash
# Acceptance check for an Evidence Pack downloaded from the real Forge development installation.
# Usage: check_forge_artifact.sh <downloaded.zip> [since, default 24h]
# 1. offline verification of the actual file; 2. match the file's SHA-256 and per-file hashes against what the Forge runtime logged when it built the pack;
# 3. print scan duration, Jira call count and grants status from the same Forge logs. Needs the Forge CLI logged in (FORGE_EMAIL/FORGE_API_TOKEN).
set -euo pipefail
ZIP="${1:?usage: $0 <zip> [since]}"; SINCE="${2:-24h}"
HERE="$(cd "$(dirname "$0")" && pwd)"; VERIFY="$HERE/../../atlassian/forge-app/tools/verify_evidence_pack.mjs"
echo "== 1. offline verification of the downloaded file"; node "$VERIFY" "$ZIP" | head -3
SHA=$(sha256sum "$ZIP" | cut -d' ' -f1); echo "zip sha256: $SHA"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT; unzip -q -o "$ZIP" -d "$TMP"
echo "== 2. Forge runtime log match"
# forge logs must run inside the app directory (manifest.yml) and needs an explicit line limit
APPDIR="$HERE/../../atlassian/forge-app"
LOGS=$(cd "$APPDIR" && forge logs -e development -n 1000 --since "$SINCE" --non-interactive 2>/dev/null || true)
echo "$LOGS" | grep -F "FT_EVIDENCE_PACK_GENERATED" | grep -F "$SHA" >/dev/null && echo "MATCH: zip sha256 was logged by the Forge runtime" || echo "NO MATCH for the whole-zip hash in the Forge logs (file not produced by this runtime, or logs older than $SINCE)"
for f in evidence.json report.pdf findings.csv project_access.csv group_project_access.csv README.txt; do
  [ -f "$TMP/$f" ] || continue; h=$(sha256sum "$TMP/$f" | cut -d' ' -f1)
  echo "$LOGS" | grep -qF "$h" && echo "  file hash logged: $f" || echo "  file hash NOT in logs: $f"
done
echo "== 3. execution evidence from Forge logs"
echo "$LOGS" | grep -E "FT_ACCESS_GRANTS|FT_ACCESS_SCAN_COMPLETE|FT_ACCESS_SCAN_START|FT_PROOF_PHASE1_STORAGE_KEYS_WRITTEN|FT_SCAN_LOCK|FT_SNAPSHOT_INDEX" | tail -12 | cut -c1-240
python3 - "$TMP/evidence.json" <<'PY'
import json,sys
e=json.load(open(sys.argv[1])); c=e['collection']; g=e['accessGrants']
print('collection: durationMs',c['collectionDurationMs'],'jiraCalls',c['jiraCalls'],'usersPages',c['pagination']['usersPages'],'| grants',g['status'],g.get('reason'),'projects',g['projectsEvaluated'],'failed',g['projectsFailed'],'findings',len(g['findings']))
PY
