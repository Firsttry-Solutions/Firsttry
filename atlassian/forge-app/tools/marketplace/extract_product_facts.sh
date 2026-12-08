#!/usr/bin/env bash
# extract_product_facts.sh
# Extract actual product facts from code and manifest (offline)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

# Evidence directory
E="${1:-/tmp/ft_marketplace_gap_closure_latest}"
if [[ ! -d "$E" ]]; then
  E="/tmp/ft_marketplace_gap_closure_latest"
fi
E=$(readlink -f "$E" 2>/dev/null || echo "$E")

OUTPUT="$E/02_claims/product_facts.json"

echo "[PRODUCT FACTS] Extracting from code and manifest..."

cd "$REPO_ROOT"

# 1. Extract manifest scopes
MANIFEST_PATH="manifest.yml"
SCOPES=()
if [[ -f "$MANIFEST_PATH" ]]; then
  # Extract scopes using yq or grep
  if command -v yq &>/dev/null; then
    SCOPES_RAW=$(yq '.permissions.scopes[]' "$MANIFEST_PATH" 2>/dev/null | tr -d '"' || echo "")
  else
    # Fallback: grep-based extraction (stop at next top-level key)
    SCOPES_RAW=$(grep -A 20 'permissions:' "$MANIFEST_PATH" | grep -A 10 'scopes:' | grep '^\s*-' | grep -v 'key:' | sed 's/^\s*-\s*//' || echo "")
  fi
  while IFS= read -r line; do
    [[ -n "$line" ]] && SCOPES+=("$line")
  done <<< "$SCOPES_RAW"
fi

echo "  Scopes found: ${#SCOPES[@]}"

# 2. Check for write-implying modules (webtrigger, scheduled)
HAS_WEBTRIGGER=false
HAS_SCHEDULED=false
if [[ -f "$MANIFEST_PATH" ]]; then
  if grep -q 'webtrigger:' "$MANIFEST_PATH"; then
    HAS_WEBTRIGGER=true
  fi
  if grep -q 'scheduled:' "$MANIFEST_PATH" || grep -q 'trigger:' "$MANIFEST_PATH"; then
    HAS_SCHEDULED=true
  fi
fi

# 3. External egress evidence (deterministic, complete, fail closed). A URL literal is not communication: the scanner separates
#    manifest egress, syntax-tree network call sites, URL literals and scanner errors (see tools/marketplace/egress_scan.mjs).
echo "  Scanning for external egress (syntax-tree scan, no truncation)..."
EGRESS_JSON_FILE="$(mktemp)"
if ! node "$SCRIPT_DIR/egress_scan.mjs" --app-root "$REPO_ROOT" > "$EGRESS_JSON_FILE"; then
  echo "FAIL: egress scanner error (input missing or source could not be analysed); refusing to produce facts" >&2
  cat "$EGRESS_JSON_FILE" 2>/dev/null | head -c 2000 >&2 || true
  rm -f "$EGRESS_JSON_FILE"
  exit 1
fi
EXTERNAL_NETWORK_CALLS=$(jq -r '.reachable_external_network_calls' "$EGRESS_JSON_FILE")
URL_LITERAL_COUNT=$(jq -r '.url_literal_count' "$EGRESS_JSON_FILE")
EGRESS_DETAIL=$(jq -c '{manifest_egress, network_call_site_counts, external_call_sites: [.network_call_sites[] | select(.target=="external-literal" or .target=="dynamic-unclassified")], files_scanned, policy}' "$EGRESS_JSON_FILE")
rm -f "$EGRESS_JSON_FILE"
echo "  Reachable external network calls (incl. manifest egress): ${EXTERNAL_NETWORK_CALLS}"
echo "  URL literals (informational, not communication): ${URL_LITERAL_COUNT}"
UNIQUE_URLS=()

# 4. Storage usage inventory
echo "  Scanning for storage API usage..."
STORAGE_REFS=()
if [[ -d "src" ]]; then
  while IFS= read -r match; do
    STORAGE_REFS+=("$match")
  done < <(grep -rn --include="*.ts" --include="*.js" -E 'storage\.(get|set|delete|query)' src/ 2>/dev/null | head -100 || true)
fi

echo "  Storage API calls: ${#STORAGE_REFS[@]}"

# 5. Check for existing audit artifacts
HAS_AUDIT_HOOKS=false
if [[ -d "tools/audit" ]]; then
  HAS_AUDIT_HOOKS=true
fi

# Generate JSON output (simple approach)
{
  echo "{"
  echo "  \"manifest_path\": \"$MANIFEST_PATH\","
  
  # Scopes array
  echo "  \"scopes\": ["
  if [[ ${#SCOPES[@]} -gt 0 ]]; then
    for i in "${!SCOPES[@]}"; do
      echo -n "    \"${SCOPES[$i]}\""
      [[ $i -lt $((${#SCOPES[@]} - 1)) ]] && echo "," || echo ""
    done
  fi
  echo "  ],"
  
  echo "  \"has_webtrigger\": $HAS_WEBTRIGGER,"
  echo "  \"has_scheduled\": $HAS_SCHEDULED,"
  
  # External communication evidence (counts reachable external network calls and manifest egress; NOT URL literals)
  echo "  \"external_urls\": [],"
  echo "  \"external_url_count\": ${EXTERNAL_NETWORK_CALLS},"
  echo "  \"url_literal_count\": ${URL_LITERAL_COUNT},"
  echo "  \"egress_evidence\": ${EGRESS_DETAIL},"
  echo "  \"storage_usage_count\": ${#STORAGE_REFS[@]},"
  echo "  \"has_audit_hooks\": $HAS_AUDIT_HOOKS"
  echo "}"
} > "$OUTPUT"

echo "  Output: $OUTPUT"
