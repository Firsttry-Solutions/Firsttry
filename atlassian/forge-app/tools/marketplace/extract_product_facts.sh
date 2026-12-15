#!/usr/bin/env bash
# extract_product_facts.sh
# Extract actual product facts from code and manifest (offline)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# FT_FACTS_APP_ROOT lets tests point the extractor at a fixture app directory; the default is this app.
REPO_ROOT="${FT_FACTS_APP_ROOT:-${FT_FACTS_ROOT:-$(cd "${SCRIPT_DIR}/../.." && pwd)}}"  # FT_FACTS_ROOT: the same seam under main's name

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
    # yq flavours differ (jq-based yq prints JSON strings with quotes, mikefarah yq prints raw scalars): normalise to raw.
    SCOPES_RAW=$(yq '.permissions.scopes[]' "$MANIFEST_PATH" 2>/dev/null | sed -e 's/^"//' -e 's/"$//' || echo "")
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
  # Module presence is decided by the module KEY under "modules:" (two-space indent, not a comment), never by a substring
  # such as "function:" (every Forge app declares functions) or "trigger:". webtrigger = an externally callable URL;
  # scheduledTrigger = a Forge scheduled job. tests/docs/trust_facts_determinism.test.ts cross-checks this with a YAML parser.
  if grep -Eq '^  webtrigger:' "$MANIFEST_PATH"; then
    HAS_WEBTRIGGER=true
  fi
  if grep -Eq '^  scheduledTrigger:' "$MANIFEST_PATH"; then
    HAS_SCHEDULED=true
  fi
fi

# 3. External egress detection
EXTERNAL_URLS=()
EXTERNAL_REFS=()

echo "  Scanning for external egress..."

# Detect outbound calls to absolute external URLs in runtime sources.
# Deterministic: explicit sorted file list (C locale), no dependence on directory
# traversal order, no truncation of matches, and node_modules/dist/tests excluded.
# A bare URL literal (comment, doc string, placeholder) is NOT egress and is
# inventoried separately by inventory_external_urls.sh; only a call that passes an
# absolute http(s) URL to a network primitive counts here.
if [[ -d "src" ]]; then
  while IFS= read -r match; do
    EXTERNAL_REFS+=("$match")
    URL=$(echo "$match" | grep -oP 'https?://[^\s"'\'']+' | head -1 || true)
    [[ -n "$URL" ]] && EXTERNAL_URLS+=("$URL")
  done < <(
    find src -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' \) \
      -not -path '*/node_modules/*' -not -path '*/dist/*' -not -path '*/__tests__/*' \
      -not -name '*.test.*' -not -name '*.spec.*' -print0 \
      | LC_ALL=C sort -z \
      | xargs -0 -r grep -nH -E '(fetch|axios(\.[a-z]+)?|request|XMLHttpRequest[^(]*open)[[:space:]]*\([[:space:]]*[`'"'"'"]https?://' 2>/dev/null || true
  )
fi

# Complementary scan: multiline calls, non-literal destinations, wrappers,
# network-module imports. Absolute URLs found here (including multiline calls) are
# egress and join the list above. Everything else is reported for review and is
# NOT proof of safety or of absence of egress: the manifest permission is the
# primary control.
EGRESS_SCANNER_STATUS="unavailable"
UNVERIFIED_CALLS=()
REVIEWED_CALLS=()
NETWORK_REFS=()
if command -v node &>/dev/null && [[ -d "src" ]]; then
  if SCAN_TSV=$(node "${SCRIPT_DIR}/scan_egress_calls.mjs" "$REPO_ROOT" --allowlist "${SCRIPT_DIR}/egress_review_allowlist.txt" --tsv 2>/dev/null); then
    EGRESS_SCANNER_STATUS="ok"
    while IFS=$'\t' read -r kind detail extra; do
      case "$kind" in
        ABS) EXTERNAL_REFS+=("$detail"); [[ -n "${extra:-}" ]] && EXTERNAL_URLS+=("$extra") ;;
        UNV) UNVERIFIED_CALLS+=("$detail") ;;
        REV) REVIEWED_CALLS+=("$detail") ;;
        REF) NETWORK_REFS+=("$detail") ;;
      esac
    done <<< "$SCAN_TSV"
  fi
elif [[ ! -d "src" ]]; then
  EGRESS_SCANNER_STATUS="ok"
fi

# Manifest-level control: any external or remote access declaration.
MANIFEST_DECLARES_EXTERNAL=false
if [[ -f "$MANIFEST_PATH" ]] && grep -Eq '^[[:space:]]*(external|remotes)[[:space:]]*:' "$MANIFEST_PATH"; then
  MANIFEST_DECLARES_EXTERNAL=true
fi

# Deduplicate URLs
if [[ ${#EXTERNAL_URLS[@]} -gt 0 ]]; then
  UNIQUE_URLS=($(printf '%s\n' "${EXTERNAL_URLS[@]}" | sort -u 2>/dev/null || true))
else
  UNIQUE_URLS=()
fi

echo "  External URL references: ${#UNIQUE_URLS[@]}"
echo "  Egress scanner: $EGRESS_SCANNER_STATUS; unverified destinations: ${#UNVERIFIED_CALLS[@]}; reviewed: ${#REVIEWED_CALLS[@]}; network primitive references: ${#NETWORK_REFS[@]}"
echo "  Manifest declares external/remote access: $MANIFEST_DECLARES_EXTERNAL"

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
  
  # External URLs array
  echo "  \"external_urls\": ["
  if [[ ${#UNIQUE_URLS[@]} -gt 0 ]]; then
    for i in "${!UNIQUE_URLS[@]}"; do
      echo -n "    \"${UNIQUE_URLS[$i]}\""
      [[ $i -lt $((${#UNIQUE_URLS[@]} - 1)) ]] && echo "," || echo ""
    done
  fi
  echo "  ],"
  
  echo "  \"external_url_count\": ${#UNIQUE_URLS[@]},"
  echo "  \"egress_scanner\": \"$EGRESS_SCANNER_STATUS\","
  echo "  \"manifest_declares_external_access\": $MANIFEST_DECLARES_EXTERNAL,"
  echo "  \"unverified_destination_count\": ${#UNVERIFIED_CALLS[@]},"
  echo "  \"unverified_destinations\": ["
  for i in "${!UNVERIFIED_CALLS[@]}"; do
    echo -n "    \"${UNVERIFIED_CALLS[$i]//\"/}\""
    [[ $i -lt $((${#UNVERIFIED_CALLS[@]} - 1)) ]] && echo "," || echo ""
  done
  echo "  ],"
  echo "  \"reviewed_destination_count\": ${#REVIEWED_CALLS[@]},"
  echo "  \"network_primitive_reference_count\": ${#NETWORK_REFS[@]},"
  echo "  \"network_primitive_references\": ["
  for i in "${!NETWORK_REFS[@]}"; do
    echo -n "    \"${NETWORK_REFS[$i]//\"/}\""
    [[ $i -lt $((${#NETWORK_REFS[@]} - 1)) ]] && echo "," || echo ""
  done
  echo "  ],"
  echo "  \"storage_usage_count\": ${#STORAGE_REFS[@]},"
  echo "  \"has_audit_hooks\": $HAS_AUDIT_HOOKS"
  echo "}"
} > "$OUTPUT"

echo "  Output: $OUTPUT"
