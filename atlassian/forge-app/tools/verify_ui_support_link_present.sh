#!/bin/bash
# Gate: Verify UI support link is present in source (checked before build)
set -euo pipefail

echo "Gate: verify:ui-support-link"
echo "==============================="

# The support link is rendered by l0_snapshot_mapper.ts; mailto: must be present THERE (not merely somewhere in the UI source).
MAPPER="src/gadget-ui/src/l0_snapshot_mapper.ts"
if [ ! -f "$MAPPER" ] || ! grep -q "mailto:" "$MAPPER"; then
  echo "✗ GATE FAILED: No mailto: found in $MAPPER"
  exit 1
fi
echo "✓ Source has mailto: marker"

echo "✓ OK: Support link present in source"
exit 0
