#!/usr/bin/env bash
# inventory_external_urls.sh
# Scan repo for external URLs, categorize as runtime vs non-runtime (fail-closed)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${FT_URL_ROOT:-${SCRIPT_DIR}/../..}" && pwd)"   # FT_URL_ROOT: test override

# Evidence directory
E="${1:-/tmp/ft_marketplace_phase3_5_latest}"
if [[ ! -d "$E" ]]; then
  E="/tmp/ft_marketplace_phase3_5_latest"
fi
E=$(readlink -f "$E" 2>/dev/null || echo "$E")

OUTPUT_JSON="$E/01_scan/external_urls.json"
RUNTIME_TXT="$E/01_scan/runtime_urls.txt"
NONRUNTIME_TXT="$E/01_scan/non_runtime_urls.txt"
VERDICT="$E/01_scan/VERDICT.txt"

echo "[EXTERNAL URLS] Scanning repository for external URL literals..."

cd "$REPO_ROOT"

# Patterns to search
PATTERNS='https?://|hooks\.slack\.com|example\.com'

# Exclude paths (directories)
EXCLUDE_PATHS=(
  "node_modules"
  "dist"
  "coverage"
  ".git"
  "artifacts"
)

# Exclude files (patterns)
EXCLUDE_FILES=(
  "package-lock.json"
  "*.lock"
  "yarn.lock"
  "pnpm-lock.yaml"
)

# Build exclude pattern
EXCLUDE_ARGS=""
for path in "${EXCLUDE_PATHS[@]}"; do
  EXCLUDE_ARGS="$EXCLUDE_ARGS --exclude-dir=$path"
done
for file in "${EXCLUDE_FILES[@]}"; do
  EXCLUDE_ARGS="$EXCLUDE_ARGS --exclude=$file"
done

# Find all occurrences
RUNTIME_URLS=()
NONRUNTIME_URLS=()

echo "  Scanning src/ (runtime)..."
if [[ -d "src" ]]; then
  while IFS= read -r line; do
    if [[ -n "$line" ]]; then
      FILE=$(echo "$line" | cut -d: -f1)
      
      # Skip test files (classify as non-runtime)
      if [[ "$FILE" =~ /__tests__/|\.test\.|\.spec\. ]]; then
        continue
      fi
      
      LINE_NUM=$(echo "$line" | cut -d: -f2)
      CONTENT=$(echo "$line" | cut -d: -f3-)
      
      # Extract URL
      URL=$(echo "$CONTENT" | grep -oP 'https?://[^\s"'\''`]+' | head -1 || true)
      [[ -z "$URL" ]] && URL=$(echo "$CONTENT" | grep -oP 'hooks\.slack\.com[^\s"'\'']*' | head -1 || true)
      [[ -z "$URL" ]] && URL=$(echo "$CONTENT" | grep -oP 'example\.com[^\s"'\'']*' | head -1 || true)
      
      if [[ -n "$URL" ]]; then
        RUNTIME_URLS+=("$FILE:$LINE_NUM:$URL")
      fi
    fi
  done < <(grep -rn $EXCLUDE_ARGS -E "$PATTERNS" src/ 2>/dev/null | LC_ALL=C sort -t: -k1,1 -k2,2n || true)  # no head cap: a cap made the count depend on filesystem traversal order
fi

echo "  Scanning non-runtime paths (tests, docs, tools, .github)..."

# Scan test files in src/
if [[ -d "src" ]]; then
  while IFS= read -r line; do
    if [[ -n "$line" ]]; then
      FILE=$(echo "$line" | cut -d: -f1)
      
      # Only include test files
      if [[ ! "$FILE" =~ /__tests__/|\.test\.|\.spec\. ]]; then
        continue
      fi
      
      LINE_NUM=$(echo "$line" | cut -d: -f2)
      CONTENT=$(echo "$line" | cut -d: -f3-)
      
      # Extract URL
      URL=$(echo "$CONTENT" | grep -oP 'https?://[^\s"'\''`]+' | head -1 || true)
      [[ -z "$URL" ]] && URL=$(echo "$CONTENT" | grep -oP 'hooks\.slack\.com[^\s"'\'']*' | head -1 || true)
      [[ -z "$URL" ]] && URL=$(echo "$CONTENT" | grep -oP 'example\.com[^\s"'\'']*' | head -1 || true)
      
      if [[ -n "$URL" ]]; then
        NONRUNTIME_URLS+=("$FILE:$LINE_NUM:$URL")
      fi
    fi
  done < <(grep -rn $EXCLUDE_ARGS -E "$PATTERNS" src/ 2>/dev/null | LC_ALL=C sort -t: -k1,1 -k2,2n || true)  # no head cap: a cap made the count depend on filesystem traversal order
fi

# Scan other non-runtime directories
for dir in tests docs tools .github; do
  if [[ -d "$dir" ]]; then
    while IFS= read -r line; do
      if [[ -n "$line" ]]; then
        FILE=$(echo "$line" | cut -d: -f1)
        LINE_NUM=$(echo "$line" | cut -d: -f2)
        CONTENT=$(echo "$line" | cut -d: -f3-)
        
        # Extract URL
        URL=$(echo "$CONTENT" | grep -oP 'https?://[^\s"'\''`]+' | head -1 || true)
        [[ -z "$URL" ]] && URL=$(echo "$CONTENT" | grep -oP 'hooks\.slack\.com[^\s"'\'']*' | head -1 || true)
        [[ -z "$URL" ]] && URL=$(echo "$CONTENT" | grep -oP 'example\.com[^\s"'\'']*' | head -1 || true)
        
        if [[ -n "$URL" ]]; then
          NONRUNTIME_URLS+=("$FILE:$LINE_NUM:$URL")
        fi
      fi
    done < <(grep -rn $EXCLUDE_ARGS -E "$PATTERNS" "$dir/" 2>/dev/null | LC_ALL=C sort -t: -k1,1 -k2,2n || true)  # no head cap: a cap made the count depend on filesystem traversal order
  fi
done

echo "  Runtime URLs found: ${#RUNTIME_URLS[@]}"
echo "  Non-runtime URLs found: ${#NONRUNTIME_URLS[@]}"

# Write runtime URLs to text file
{
  echo "# Runtime External URLs (src/**)"
  echo "# Generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo ""
  if [[ ${#RUNTIME_URLS[@]} -eq 0 ]]; then
    echo "No runtime external URL literals detected."
  else
    for entry in "${RUNTIME_URLS[@]}"; do
      echo "$entry"
    done
  fi
} > "$RUNTIME_TXT"

# Write non-runtime URLs to text file
{
  echo "# Non-Runtime External URLs (tests, docs, tools, .github)"
  echo "# Generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo ""
  if [[ ${#NONRUNTIME_URLS[@]} -eq 0 ]]; then
    echo "No non-runtime external URL literals detected."
  else
    for entry in "${NONRUNTIME_URLS[@]}"; do
      echo "$entry"
    done
  fi
} > "$NONRUNTIME_TXT"

# Build JSON arrays
RUNTIME_JSON="[]"
if [[ ${#RUNTIME_URLS[@]} -gt 0 ]]; then
  RUNTIME_JSON=$(printf '%s\n' "${RUNTIME_URLS[@]}" | awk -F: '{print "{\"file\":\""$1"\",\"line\":"$2",\"url\":\""$3"\"}"}' | jq -s .)
fi

NONRUNTIME_JSON="[]"
if [[ ${#NONRUNTIME_URLS[@]} -gt 0 ]]; then
  NONRUNTIME_JSON=$(printf '%s\n' "${NONRUNTIME_URLS[@]}" | awk -F: '{print "{\"file\":\""$1"\",\"line\":"$2",\"url\":\""$3"\"}"}' | jq -s .)
fi

# Write JSON
jq -n \
  --argjson runtime "$RUNTIME_JSON" \
  --argjson nonruntime "$NONRUNTIME_JSON" \
  '{
    generated_at: (now | strftime("%Y-%m-%dT%H:%M:%SZ")),
    runtime_src: $runtime,
    non_runtime: $nonruntime,
    runtime_count: ($runtime | length),
    non_runtime_count: ($nonruntime | length)
  }' > "$OUTPUT_JSON"

# Fail-closed policy: every runtime URL literal must match an exact entry in the reviewed allowlist, and every allowlist entry
# must still be present (stale entries fail so the list cannot silently widen or rot).
ALLOWLIST="${FT_URL_ALLOWLIST:-$SCRIPT_DIR/runtime_url_allowlist.json}"
PROBLEMS=()
if [[ ! -f "$ALLOWLIST" ]]; then
  PROBLEMS+=("allowlist missing: $ALLOWLIST")
elif ! jq -e '.entries | type == "array"' "$ALLOWLIST" >/dev/null 2>&1; then
  PROBLEMS+=("allowlist is not valid JSON with an entries array: $ALLOWLIST")
else
  # Structural validation: allowed class, non-empty reason, no wildcard, no firsttry.* host.
  BAD_ENTRIES=$(jq -r '. as $r | .entries[] | select(
      ((.class // "") as $c | ($r.allowed_classes | index($c)) == null)
      or ((.reason // "") | length) < 20
      or ((.url // "") | test("[*]"))
      or ((.url // "") | test("firsttry\\.(run|io|solutions)"; "i"))
      or ((.file // "") | length) == 0
    ) | "\(.file) \(.url)"' "$ALLOWLIST")
  [[ -n "$BAD_ENTRIES" ]] && while IFS= read -r l; do PROBLEMS+=("invalid allowlist entry: $l"); done <<<"$BAD_ENTRIES"
  for entry in "${RUNTIME_URLS[@]+"${RUNTIME_URLS[@]}"}"; do
    f="${entry%%:*}"; rest="${entry#*:}"; u="${rest#*:}"
    n=$(jq --arg f "$f" --arg u "$u" '[.entries[] | select(.file == $f and .url == $u)] | length' "$ALLOWLIST")
    [[ "$n" -eq 0 ]] && PROBLEMS+=("UNLISTED runtime URL: $entry")
  done
  while IFS=$'\t' read -r af au; do
    [[ -z "$af" ]] && continue
    found=0
    for entry in "${RUNTIME_URLS[@]+"${RUNTIME_URLS[@]}"}"; do
      f="${entry%%:*}"; rest="${entry#*:}"; u="${rest#*:}"
      [[ "$f" == "$af" && "$u" == "$au" ]] && found=1
    done
    [[ $found -eq 0 ]] && PROBLEMS+=("STALE allowlist entry (no longer in source): $af $au")
  done < <(jq -r '.entries[] | [.file, .url] | @tsv' "$ALLOWLIST")
fi

if [[ ${#PROBLEMS[@]} -gt 0 ]]; then
  echo "FAIL" > "$VERDICT"
  echo ""
  echo "❌ FAIL: Runtime external URL literals are not covered by the reviewed allowlist"
  echo ""
  for p in "${PROBLEMS[@]}"; do
    echo "  - $p"
  done
  echo ""
  echo "Remediation:"
  echo "  1. Remove the literal from src/ (preferred), or"
  echo "  2. Add an exact, reviewed entry to tools/marketplace/runtime_url_allowlist.json (non-network identifier only)"
  echo ""
  echo "Evidence: $RUNTIME_TXT"
  exit 1
fi

echo "PASS" > "$VERDICT"
echo ""
echo "✅ PASS: All runtime URL literals in src/ are reviewed non-network identifiers (${#RUNTIME_URLS[@]} allowlisted)"
echo "  Evidence: $RUNTIME_TXT"
echo "  Non-runtime refs: $NONRUNTIME_TXT"
exit 0
