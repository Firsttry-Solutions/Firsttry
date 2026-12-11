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
npm test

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
