#!/usr/bin/env bash
# lib/silent_failures.sh — Phase 10: Silent failure / partial success (hard fail)
set -euo pipefail

run_silent_failures() {
  local e="${E}"
  local repo_dir="${REPO_DIR}"
  phase_start "10" "Silent Failure / Partial Success Detection"

  local findings_txt="${e}/PHASE_10_silent_failures.txt"
  local findings_json="${e}/PHASE_10_silent_failures.json"
  echo '{"findings":[]}' > "$findings_json"

  echo "[10] Scanning export path for silent failure patterns..." | tee "$findings_txt"

  local failed=0

  # Focus on export-related directories
  local scan_paths=(
    "${repo_dir}/src/export"
    "${repo_dir}/src/exports"
    "${repo_dir}/src/evidence"
    "${repo_dir}/src/governance"
    "${repo_dir}/src/resolvers"
    "${repo_dir}/src/backbone"
    "${repo_dir}/src/milestone1"
    "${repo_dir}/src/access-review"
  )
  
  # Exclusions: client-side/UI code that runs in browser (not server)
  local exclusion_patterns=(
    "htmlReport\.ts"
    "browser\.ts"
    "client\.ts"
  )

  _add_sf_finding() {
    local pattern="$1" file="$2" line="$3" content="$4"
    jq --arg p "$pattern" --arg f "$file" --arg l "$line" --arg c "$content" \
      '.findings += [{"pattern":$p,"file":$f,"line":$l,"content":$c}]' \
      "$findings_json" > "${findings_json}.tmp" && mv "${findings_json}.tmp" "$findings_json"
    echo "  [SILENT_FAIL] ${pattern} | ${file}:${line}" | tee -a "$findings_txt"
    echo "    ${content}" | tee -a "$findings_txt"
    failed=1
  }

  for scan_path in "${scan_paths[@]}"; do
    [[ -d "$scan_path" ]] || [[ -f "$scan_path" ]] || continue
    # ── Pattern 1: catch handler without error propagation (syntax-tree analysis of the HANDLER only) ─────────────
    # The previous text heuristic looked at the 25 lines AFTER each `catch (` and so attributed unrelated `return null` / `return {}` further down the file to the handler
    # (false fail-grade findings). catch_scan.mjs analyses only the catch block / the function passed to .catch(); rules are unchanged (see its header).
    # R76b: the pre-filter was `catch\s*\(`, which skipped every optional-catch-binding `catch {` (and files whose only risk is an async/promise form). It now selects any
    # file with a catch clause or a promise/async construct the scanner classifies (catch_empty / catch_inert / catch_indirect_swallow / then_error_swallow / promise_catch_empty /
    # allsettled_ignored / fire_and_forget); the scanner itself decides what is a finding.
    local catch_files
    catch_files=$(rg -l --glob '!**/node_modules/**' --glob '*.ts' \
      '\bcatch\b|\ballSettled\b|\bvoid\b|\.then\b|\.finally\b|\basync\b' "$scan_path" 2>/dev/null || true)
    local scan_list=()
    for cf in $catch_files; do
      local skip=0
      for pattern in "${exclusion_patterns[@]}"; do
        if echo "$cf" | grep -qE "$pattern"; then skip=1; break; fi
      done
      [[ "$skip" -eq 1 ]] && continue
      scan_list+=("$cf")
    done
    if [[ ${#scan_list[@]} -gt 0 ]]; then
      local scan_out
      scan_out=$(node "$(dirname "${BASH_SOURCE[0]}")/catch_scan.mjs" "${scan_list[@]}") || { echo "CATCH_SCAN_ERROR (fail closed)" | tee -a "$findings_txt"; failed=1; scan_out=""; }
      while IFS=$'\t' read -r _pat _file _line _snippet; do
        [[ -z "${_pat:-}" ]] && continue
        _add_sf_finding "$_pat" "$_file" "$_line" "$_snippet"
      done <<< "$scan_out"
    fi

    # ── Pattern 2: return null / return [] on error path ──────────────────
    local ret_null_hits
    ret_null_hits=$(rg -n --sort path --glob '!**/node_modules/**' --glob '*.ts' \
      'return\s+null\s*;\s*//.*error|return\s+\[\]\s*;\s*//.*error|catch.{0,50}return\s+(null|\[\]|\{\})' \
      "$scan_path" 2>/dev/null || true)
    if [[ -n "$ret_null_hits" ]]; then
      while IFS= read -r hit; do
        [[ -z "$hit" ]] && continue
        local fp; fp=$(echo "$hit" | cut -d: -f1)
        local ln; ln=$(echo "$hit" | cut -d: -f2)
        local ct; ct=$(echo "$hit" | cut -d: -f3-)
        _add_sf_finding "return_null_on_error" "$fp" "$ln" "$ct"
      done <<< "$(echo "$ret_null_hits" | head -20)"
    fi

    # ── Pattern 3: optional chaining on required fields without guard ──────
    local opt_chain_hits
    opt_chain_hits=$(rg -n --sort path --glob '!**/node_modules/**' --glob '*.ts' \
      '\?\.[a-zA-Z]+\s*[,;)]' "$scan_path" 2>/dev/null | \
      grep -v '\/\/' | head -30 || true)
    if [[ -n "$opt_chain_hits" ]]; then
      # Only flag if in context of export/canonical/hash computation
      while IFS= read -r hit; do
        [[ -z "$hit" ]] && continue
        local content; content=$(echo "$hit" | cut -d: -f3-)
        # Flag if the optional chain appears on fields like .data, .items, .issues
        if echo "$content" | grep -qE '\?\.(data|items|issues|results|hash|id|key|tenantId|cloudId|fields)'; then
          local fp; fp=$(echo "$hit" | cut -d: -f1)
          local ln; ln=$(echo "$hit" | cut -d: -f2)
          # This is a FLAG not FAIL (optional chaining is common; FLAG if on required schema fields)
          phase_flag "10" "MEDIUM" "Optional chaining on likely-required field without guard: ${fp#"${repo_dir}"/}:${ln}:${content}" \
            "$findings_txt"
        fi
      done <<< "$opt_chain_hits"
    fi

    # ── Pattern 4: default fallbacks masking missing schema fields ─────────
    local default_fallback_hits
    default_fallback_hits=$(rg -n --sort path --glob '!**/node_modules/**' --glob '*.ts' \
      '\|\|\s*\[\]|\|\|\s*\{\}|\?\?\s*\[\]|\?\?\s*\{\}|\|\|\s*""|\|\|\s*0' \
      "$scan_path" 2>/dev/null | head -30 || true)
    if [[ -n "$default_fallback_hits" ]]; then
      while IFS= read -r hit; do
        [[ -z "$hit" ]] && continue
        local fp; fp=$(echo "$hit" | cut -d: -f1)
        local ln; ln=$(echo "$hit" | cut -d: -f2)
        local ct; ct=$(echo "$hit" | cut -d: -f3-)
        # Flag only in canonicalization/hash paths
        if echo "$fp" | grep -qiE 'canonical|hash|export|pack|ledger'; then
          phase_flag "10" "MEDIUM" "Default fallback on schema field in critical path may mask missing data: ${fp#"${repo_dir}"/}:${ln}:${ct}" \
            "$findings_txt"
        fi
      done <<< "$default_fallback_hits"
    fi

  done

  # ── Pattern 5 (hotfix5, additive): semantic AST scan of the storage-critical chain ─────────────────────────────────────────
  # The text scan above is a 25-line window heuristic: it does not see `catch {`, matches comment text and knows nothing about promise rejection handlers.
  # lib/silent_failure_ast.mjs parses the code and flags a DISCARDED failure (empty / log-only / `return undefined|null|[]|{}` catch; `.catch(()=>{})`, `.then(ok, ()=>undefined)`).
  # Scope = allowlists/silent_failure_ast_scope.txt: the deletion and collection chain. It is a SCOPE list (files that must be clean), not an exception list; nothing is excluded
  # from the scan above, and no file is exempted from this one once listed.
  local ast_scope="${repo_dir}/tools/audit/v3_1/allowlists/silent_failure_ast_scope.txt"
  if [[ -f "$ast_scope" ]] && command -v node >/dev/null 2>&1; then
    local ast_files=() ast_f
    while IFS= read -r ast_f; do
      [[ -z "$ast_f" || "$ast_f" == \#* ]] && continue
      ast_files+=("${repo_dir}/${ast_f}")
    done < "$ast_scope"
    if [[ "${#ast_files[@]}" -gt 0 ]]; then
      local ast_out ast_rc=0
      ast_out=$(node "${BASH_SOURCE[0]%/*}/silent_failure_ast.mjs" "${ast_files[@]}" 2>&1) || ast_rc=$?
      if [[ "$ast_rc" -ne 0 ]]; then
        while IFS= read -r ast_line; do
          [[ "$ast_line" == *"[SILENT_FAIL_AST]"* ]] && _add_sf_finding "ast_silent_failure" "${ast_line#*| }" "0" "$ast_line"
        done <<< "$ast_out"
        failed=1
      fi
      echo "  [10] AST silent-failure scan: ${#ast_files[@]} storage-critical files, exit ${ast_rc}" | tee -a "$findings_txt"
    fi
  fi

  # Write finding count
  local count
  count=$(jq '.findings | length' "$findings_json")
  echo "  Total FAIL-grade silent failure findings: ${count}" | tee -a "$findings_txt"

  if [[ "$failed" -eq 1 ]]; then
    phase_fail "10" \
      "Silent failure patterns found in export path (${count} findings). Catch blocks must rethrow; null returns hide errors." \
      "$findings_json"
  fi

  phase_pass "10" "Silent failure scan: no critical patterns found in export path."
}

export -f run_silent_failures
