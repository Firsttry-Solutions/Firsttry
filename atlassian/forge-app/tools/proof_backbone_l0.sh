#!/bin/bash
set -euo pipefail

# Layer-0 Backbone Verification Script
# Runs comprehensive tests and generates proof

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "================================"
echo "BACKBONE LAYER-0 VERIFICATION"
echo "================================"

echo ""
echo "Step 1: Running test suite..."
# CI de-duplication (R77 CI runtime). The strict CI "Run tests" step records a marker (tools/ci/suite_reuse.mjs) after the identical `npm test` passes in THIS job. The suite is skipped HERE only if
# `suite_reuse.mjs check` accepts: same run id/attempt/job/workspace, marker under RUNNER_TEMP, and source tree, lockfiles, installed tree, node/npm, generated files, dist and strict configuration all
# equal to what the suite ran against. A matching commit alone authorises nothing. On any rejection (marker unset, missing, stale, any dimension changed) the full suite runs, exactly as before.
SUITE_MARKER="${FT_L0_SUITE_MARKER:-}"
if [ -n "$SUITE_MARKER" ] && node tools/ci/suite_reuse.mjs check "$SUITE_MARKER"; then
  echo "[L0_SUITE_REUSE] identical strict full-suite pass from this job accepted; not re-running it"
else
  [ -z "$SUITE_MARKER" ] || echo "[L0_SUITE_REUSE] not reused; running the full suite"
  npm test
fi

echo ""
echo "Step 2: Running proof script..."
node tools/proof_backbone_l0.mjs

echo ""
echo "Step 3: Checking for forbidden strings in resolver and backbone sources (fail closed)..."
# Distinguishes: none found (0), found (1), search failed (2), source missing (3), ripgrep missing (127).
bash tools/backbone_forbidden_strings.sh
echo "✓ No forbidden strings emitted"

echo ""
echo "Step 4: Verifying the Layer-0 backbone contract against manifest.yml and source..."
# Replaces the old grep for ftBackboneScheduled/ftRunNow (functions removed from the manifest in 06737ccb).
node tools/verify_backbone_contract.mjs
echo "✓ Backbone contract verified"

echo ""
echo "✓✓✓ BACKBONE LAYER-0 VERIFICATION PASSED ✓✓✓"
