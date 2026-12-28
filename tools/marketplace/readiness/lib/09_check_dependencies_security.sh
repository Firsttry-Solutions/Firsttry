#!/bin/bash
# Phase 09: Dependency Security Check
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$SCRIPT_DIR/lib/00_common.sh"
PHASE_ID="PHASE_09_dependencies"

PHASE_DIR="$EVIDENCE_DIR/PHASE_09_deps"
mkdir -p "$PHASE_DIR"

info "Phase 09: Dependency Security"

cd "$FORGE_APP_DIR"

# Run npm ci
info "Running npm ci..."
if ! npm ci --prefer-offline --no-audit > "$PHASE_DIR/npm_ci.log" 2>&1; then
  die "npm ci failed - see $PHASE_DIR/npm_ci.log"
fi
ok "npm ci completed"

# Run npm audit. The JSON is read as JSON (npm prints "severity": "high" WITH a space, which a text grep never matched), and a failed audit fails the phase.
info "Running npm audit..."
npm audit --omit=dev --json > "$PHASE_DIR/npm_audit.json" 2> "$PHASE_DIR/npm_audit.err" || true
npm audit --omit=dev > "$PHASE_DIR/npm_audit_summary.txt" 2>&1 || true

VERDICT=$(node -e '
const fs=require("fs"); let j;
try { j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); } catch { console.log("UNREADABLE"); process.exit(0); }
if (j.error) { console.log("AUDIT_ERROR"); process.exit(0); }
const v=j.metadata&&j.metadata.vulnerabilities; if(!v||typeof v.high!=="number"||typeof v.critical!=="number"){ console.log("NO_METADATA"); process.exit(0); }
console.log("OK "+v.high+" "+v.critical);' "$PHASE_DIR/npm_audit.json")
case "$VERDICT" in
  OK\ *) read -r _ HIGH_COUNT CRITICAL_COUNT <<< "$VERDICT" ;;
  *) die "npm audit did not produce a usable result ($VERDICT) - see $PHASE_DIR/npm_audit.json" ;;
esac
if [ $((HIGH_COUNT + CRITICAL_COUNT)) -gt 0 ]; then
  die "npm audit found $((HIGH_COUNT + CRITICAL_COUNT)) HIGH or CRITICAL vulnerabilities (HIGH:$HIGH_COUNT, CRITICAL:$CRITICAL_COUNT)"
fi
ok "No HIGH or CRITICAL vulnerabilities"

# List production dependencies
npm ls --production --depth=0 > "$PHASE_DIR/npm_ls_production.txt" 2>&1 || true

write_section "$REPORT_PATH" "Phase 09: Dependency Security - PASS"
echo "- npm ci: successful" >> "$REPORT_PATH"
echo "- Vulnerabilities: none (HIGH/CRITICAL)" >> "$REPORT_PATH"
echo "- Production dependencies: captured" >> "$REPORT_PATH"
echo "- Evidence: \`$PHASE_DIR\`" >> "$REPORT_PATH"

ok "Phase 09: Dependency Security - PASS"
