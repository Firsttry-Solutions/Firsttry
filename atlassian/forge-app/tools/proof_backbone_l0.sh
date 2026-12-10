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
# CI de-duplication (R77 CI runtime). CI runs the identical `npm test` immediately before this gate, in strict mode (FT_REQUIRE_DIST=1, which only turns skips into failures), and records the
# commit it passed on in the file named by FT_L0_SUITE_MARKER. The suite is skipped HERE only when ALL hold: the marker file exists, it names exactly the current HEAD, and the working tree is
# clean (so the tree that passed is byte-for-byte the tree being gated). Anything else (marker unset, missing, stale, dirty tree) runs the full suite, as before. Local runs never set the marker.
SUITE_MARKER="${FT_L0_SUITE_MARKER:-}"
if [ -n "$SUITE_MARKER" ] && [ -f "$SUITE_MARKER" ] \
   && [ "$(cat "$SUITE_MARKER")" = "$(git rev-parse HEAD)" ] && [ -z "$(git status --porcelain)" ]; then
  echo "[L0_SUITE_REUSE] full suite already passed on this exact commit and clean tree ($(git rev-parse HEAD)) in the strict CI test step; not re-running it"
else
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
