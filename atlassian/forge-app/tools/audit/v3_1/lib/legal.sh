#!/usr/bin/env bash
# lib/legal.sh — Phase 11: Legal/governance + external link validation
set -euo pipefail

run_legal() {
  local e="${E}"
  local repo_dir="${REPO_DIR}"
  phase_start "11" "Legal/Governance + External Link Validation"

  local inventory_json="${e}/PHASE_11_legal_inventory.json"
  local links_txt="${e}/PHASE_11_external_link_validation.txt"

  echo '{"documents":{}}' > "$inventory_json"

  # ── Document inventory ─────────────────────────────────────────────────────
  echo "[11] Inventorying governance documents..." | tee "$links_txt"

  declare -A doc_patterns=(
    [privacy]='privacy|PRIVACY'
    [terms]='TERMS|terms.of|terms_of|tos'
    [dpa]='DPA|data.processing|data_processing'
    [subprocessors]='subprocessor|SUBPROCESSOR'
    [incident_response]='incident.response|INCIDENT|incident_response'
    [bcp]='BCP|business.continuity|disaster.recovery'
    [access_control]='access.control|ACCESS_CONTROL|access_policy'
    [retention]='retention|RETENTION|data.retention'
  )

  local missing_docs=""
  for doc_key in "${!doc_patterns[@]}"; do
    local pat="${doc_patterns[$doc_key]}"
    local found_file
    found_file=$(find "${repo_dir}" -maxdepth 4 -type f \( -name "*.md" -o -name "*.txt" -o -name "*.pdf" \) \
      -not -path "*/node_modules/*" 2>/dev/null | \
      xargs grep -rlE "$pat" 2>/dev/null | head -1 || true)
    if [[ -z "$found_file" ]]; then
      # Also check by filename
      found_file=$(find "${repo_dir}" -maxdepth 4 -iname "*${doc_key//_/-}*" \
        -not -path "*/node_modules/*" 2>/dev/null | head -1 || true)
    fi
    local status="FOUND"
    [[ -z "$found_file" ]] && { status="MISSING"; missing_docs+="${doc_key} "; }
    echo "  [${status}] ${doc_key}: ${found_file:-'(not found)'}" | tee -a "$links_txt"
    jq --arg k "$doc_key" --arg s "$status" --arg f "${found_file:-}" \
      '.documents[$k] = {"status":$s,"file":$f}' \
      "$inventory_json" > "${inventory_json}.tmp" && mv "${inventory_json}.tmp" "$inventory_json"
  done

  if [[ -n "$missing_docs" ]]; then
    phase_flag "11" "HIGH" "Missing governance documents: ${missing_docs}. Required for Fortune-50 procurement." "$inventory_json"
  fi

  # ── External link validation ───────────────────────────────────────────────
  # Skip if FT_SKIP_EXTERNAL_LINKS=1 (deterministic mode)
  if [[ "${FT_SKIP_EXTERNAL_LINKS:-0}" == "1" ]]; then
    echo "[11] External link validation skipped (FT_SKIP_EXTERNAL_LINKS=1)" | tee -a "$links_txt"
    phase_flag "11" "LOW" "External link validation skipped (deterministic mode)" "$links_txt"
    phase_open "11" "outside links were not opened (switched off in the audit: FT_SKIP_EXTERNAL_LINKS=1)" "NOT RUN"
  else
    echo "[11] Extracting external links from README/docs..." | tee -a "$links_txt"

    local readme_files
    readme_files=$(find "${repo_dir}" -maxdepth 3 -type f \( -iname "README*" -o -iname "*.md" \) \
      -not -path "*/node_modules/*" 2>/dev/null | head -20 || true)

    local all_urls
    all_urls=$(echo "$readme_files" | xargs grep -hoE 'https?://[^)>" ]+' 2>/dev/null | \
      grep -v 'localhost\|127\.0\.0\|example\.com\|placeholder' | sort -u | head -30 || true)

    # Filter out malformed URLs (must have valid domain)
    all_urls=$(echo "$all_urls" | grep -E '^https?://[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}' || true)

    if [[ -z "$all_urls" ]]; then
      echo "  No external URLs found in README/docs." | tee -a "$links_txt"
    fi

    # Check if curl available
    if ! command -v curl &>/dev/null; then
      phase_flag "11" "HIGH" "curl not available; cannot validate external documentation links." "$links_txt"
      phase_open "11" "outside links were not opened (curl is not available)" "NOT RUN"
    else
      # Try a quick network check (with aggressive timeout)
      local net_available=1
      timeout 3 curl -fLsS --max-time 2 "https://www.atlassian.com" -o /dev/null 2>/dev/null || net_available=0

      if [[ "$net_available" -eq 0 ]]; then
        phase_flag "11" "HIGH" \
          "Cleanroom network blocked; cannot validate external docs. External link validation skipped." \
          "$links_txt"
        phase_open "11" "outside links were not opened (no network in the audit)" "NOT RUN"
      else
        local gdpr_ok=0
        local retention_ok=0

        while IFS= read -r url; do
          [[ -z "$url" ]] && continue
          echo "  Checking: ${url}" | tee -a "$links_txt"
          local http_body
          http_body=$(timeout 8 curl -fLsS --max-time 7 "$url" 2>/dev/null || echo "CURL_FAIL")
          if [[ "$http_body" == "CURL_FAIL" ]]; then
            echo "    [FAIL] Could not reach ${url}" | tee -a "$links_txt"
            phase_flag "11" "LOW" "External link unreachable: ${url}" "$links_txt"
            continue
          fi
          # Check for GDPR/data protection
          if echo "$http_body" | grep -qi 'gdpr\|data protection\|GDPR'; then
            gdpr_ok=1
            echo "    [PASS] GDPR/data protection language found at ${url}" | tee -a "$links_txt"
          fi
          # Check for retention
          if echo "$http_body" | grep -qi 'retention\|data retention'; then
            retention_ok=1
            echo "    [PASS] Retention language found at ${url}" | tee -a "$links_txt"
          fi
        done <<< "$all_urls"

        if [[ "$gdpr_ok" -eq 0 ]]; then
          phase_flag "11" "MEDIUM" "No GDPR/data-protection language found in any linked external docs." "$links_txt"
        fi
        if [[ "$retention_ok" -eq 0 ]]; then
          phase_flag "11" "MEDIUM" "No data retention language found in any linked external docs." "$links_txt"
        fi
      fi
    fi
  fi

  phase_pass "11" "Legal/governance inventory completed; outside links: see PHASE_11_external_link_validation.txt."
}

export -f run_legal
