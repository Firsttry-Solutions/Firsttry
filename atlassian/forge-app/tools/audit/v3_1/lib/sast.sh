#!/usr/bin/env bash
# lib/sast.sh — Phase 8: SAST (concrete config + local Forge rules)
set -euo pipefail

# The single scan invocation, used by the audit AND by the rule fixture check, so the fixtures prove the real configuration.
# usage: sast_scan <cwd> <offline_rules> <forge_rules> <json_out> <stderr_out> [target]   (stdout and stderr are kept apart)
sast_scan() {
  local cwd="$1" offline="$2" forge="$3" out="$4" err="$5" target="${6:-src/}" limit=1800
  [[ "${FT_AUDIT_SELFTEST:-}" == "1" ]] && limit="${SAST_TIMEOUT_S:-1800}"   # the time limit can be shortened by the self-tests only
  (
    cd "$cwd"
    timeout "$limit" semgrep \
      --config "$offline" \
      --config "$forge" \
      --json \
      --metrics=off \
      --disable-version-check \
      --no-git-ignore \
      --x-ignore-semgrepignore-files \
      --exclude "node_modules" \
      --exclude "dist" \
      --exclude "*.min.js" \
      "$target"
  ) > "$out" 2> "$err"
}

run_sast() {
  local e="${E}"
  local repo_dir="${REPO_DIR}"
  local audit_dir="${repo_dir}/tools/audit/v3_1"
  phase_start "08" "SAST (Semgrep + Local Forge Rules)"

  local semgrep_json="${e}/PHASE_08_semgrep.json"
  local semgrep_txt="${e}/PHASE_08_semgrep_summary.txt"

  # The pinned scanner version, the rule count and the time limit are constants of the audit. The self-tests may substitute them only when FT_AUDIT_SELFTEST=1,
  # a variable the real audit refuses (run_f100_hostile_audit_v3_1.sh); any override outside the self-tests fails the phase.
  # the scanner version has ONE source: tools/audit/v3_1/semgrep/VERSION.txt (the CI workflow, the preflight and the install step read the same file)
  local pinned_version; pinned_version="$(tr -d '[:space:]' < "${audit_dir}/semgrep/VERSION.txt" 2>/dev/null || true)"
  [[ "$pinned_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { phase_fail "08" "tools/audit/v3_1/semgrep/VERSION.txt is missing or is not a version number." "$semgrep_txt"; return 1; }
  local expected_rules=33 expected_forge_rules=9 expected_local_rules=24
  if [[ "${FT_AUDIT_SELFTEST:-}" == "1" ]]; then
    pinned_version="${SAST_SEMGREP_VERSION:-$pinned_version}"; expected_rules="${SAST_EXPECTED_RULES:-$expected_rules}"
  else
    for v in SAST_SEMGREP_VERSION SAST_EXPECTED_RULES SAST_TIMEOUT_S SAST_SKIP_FIXTURES; do
      if [[ -n "${!v:-}" ]]; then phase_fail "08" "${v} is set: the scanner version, rule count, time limit and fixture run cannot be overridden outside the self-tests." "$semgrep_txt"; fi
    done
  fi

  # ── Ensure the pinned semgrep is available ──────────────────────────────
  if ! command -v semgrep &>/dev/null; then
    echo "[08] semgrep not found; attempting install of semgrep==${pinned_version} via pip..." | tee "$semgrep_txt"
    local pip_exit=0
    python3 -m pip install --user "semgrep==${pinned_version}" 2>&1 | tee -a "$semgrep_txt" || pip_exit=$?
    if [[ "$pip_exit" -ne 0 ]]; then
      phase_fail "08" "semgrep install failed (pip exit ${pip_exit}). SAST cannot run." "$semgrep_txt"
    fi
    export PATH="${HOME}/.local/bin:${PATH}"
    if ! command -v semgrep &>/dev/null; then
      phase_fail "08" "semgrep installed but still not on PATH. Add ~/.local/bin to PATH." "$semgrep_txt"
    fi
  fi
  local sg_version
  sg_version=$(semgrep --version 2>/dev/null | head -1 || true)
  echo "  semgrep: ${sg_version:-unknown} (pinned ${pinned_version})" | tee -a "$semgrep_txt"
  if [[ "$sg_version" != "$pinned_version" ]]; then
    phase_fail "08" "semgrep version '${sg_version}' differs from the pinned ${pinned_version}; results are not comparable." "$semgrep_txt"
  fi

  local forge_rules="${audit_dir}/semgrep/forge.yml"
  local offline_rules="${audit_dir}/semgrep/semgrep.local.yml"
  [[ -r "$forge_rules" ]] || phase_fail "08" "Local Forge semgrep rules not readable at ${forge_rules}" "$semgrep_txt"
  [[ -r "$offline_rules" ]] || phase_fail "08" "Offline semgrep rules not readable at ${offline_rules}" "$semgrep_txt"
  local n_forge n_local
  n_forge=$(grep -c '^  - id: ' "$forge_rules" || true)
  n_local=$(grep -c '^  - id: ' "$offline_rules" || true)
  echo "  Rules loaded: forge.yml=${n_forge} semgrep.local.yml=${n_local} total=$((n_forge + n_local)) (expected ${expected_forge_rules}+${expected_local_rules}=${expected_rules})" | tee -a "$semgrep_txt"
  if [[ "$n_forge" -ne "$expected_forge_rules" || "$n_local" -ne "$expected_local_rules" || $((n_forge + n_local)) -ne "$expected_rules" ]]; then
    phase_fail "08" "Rule count is ${n_forge}+${n_local}, expected ${expected_forge_rules}+${expected_local_rules}=${expected_rules}. A removed or added rule needs an owner decision." "$semgrep_txt"
  fi
  # The rule fixtures run INSIDE the phase with the same scanner and the same scan function: every one of the 33 rules must report its positive fixtures exactly and none of its negatives.
  if [[ "${FT_AUDIT_SELFTEST:-}" == "1" && "${SAST_SKIP_FIXTURES:-}" == "1" ]]; then
    echo "  rule fixtures: skipped (self-test substitute scanner)" | tee -a "$semgrep_txt"
  else
    command -v node >/dev/null 2>&1 || phase_fail "08" "node is required to run the rule fixture check." "$semgrep_txt"
    local fx_txt="${e}/PHASE_08_rule_fixtures.txt" fx_exit=0
    ( cd "$repo_dir" && node tools/audit/v3_1/semgrep/fixture_check.mjs ) > "$fx_txt" 2>&1 || fx_exit=$?
    cat "$fx_txt" | head -30 | tee -a "$semgrep_txt"
    if [[ "$fx_exit" -ne 0 ]] || ! grep -q "^semgrep_fixtures=PASS rules=${expected_rules} " "$fx_txt"; then
      phase_fail "08" "The rule fixture check did not pass for all ${expected_rules} rules (exit ${fx_exit}); the rules are not proven to detect what they claim." "$fx_txt"
    fi
  fi
  [[ -d "${repo_dir}/src" ]] || phase_fail "08" "Scan target ${repo_dir}/src does not exist; nothing to analyse." "$semgrep_txt"

  echo "[08] Running semgrep with LOCAL rules only (offline mode)..." | tee -a "$semgrep_txt"
  local semgrep_err="${e}/PHASE_08_semgrep_stderr.txt"
  local sg_exit=0
  sast_scan "$repo_dir" "$offline_rules" "$forge_rules" "$semgrep_json" "$semgrep_err" || sg_exit=$?

  # Fail closed. Exit 0 = clean, exit 1 = findings; ANYTHING else (invalid config 7, crash, timeout 124...) means the scan did not run to completion.
  if [[ "$sg_exit" -gt 1 ]]; then
    echo "  semgrep exited with code ${sg_exit}" | tee -a "$semgrep_txt"
    head -c 2000 "$semgrep_err" | tee -a "$semgrep_txt" || true
    phase_fail "08" "semgrep exited with code ${sg_exit} (invalid configuration, crash, time limit or incomplete scan). No SAST assurance." "$semgrep_err"
  fi
  if [[ ! -s "$semgrep_json" ]]; then
    phase_fail "08" "semgrep produced no output (missing evidence)." "$semgrep_err"
  fi
  if ! jq -e 'type == "object" and (.results | type == "array") and (.errors | type == "array") and (.paths.scanned | type == "array")' "$semgrep_json" >/dev/null 2>&1; then
    phase_fail "08" "semgrep output is not valid JSON of the expected shape (results/errors/paths.scanned). This audit cannot proceed with unusable SAST output." "$semgrep_json"
  fi

  # Scan-completeness: ANY entry in errors[] (rule/config errors, syntax errors = file only partly analysed), an empty scan, skipped files,
  # and every source file that was not scanned (named, with the reason) are failures.
  local skipped_rules
  skipped_rules=$(jq '(.skipped_rules // []) | length' "$semgrep_json")
  if [[ "$skipped_rules" -gt 0 ]]; then
    jq -c '.skipped_rules' "$semgrep_json" | head -c 600 | tee -a "$semgrep_txt" || true
    phase_fail "08" "semgrep reported ${skipped_rules} skipped rule(s) (skipped_rules); not every rule ran, so the scan is not trustworthy." "$semgrep_json"
  fi
  local scanned_count error_entries skipped_count
  scanned_count=$(jq '.paths.scanned | length' "$semgrep_json")
  error_entries=$(jq '.errors | length' "$semgrep_json")
  skipped_count=$(jq '(.paths.skipped // []) | length' "$semgrep_json")
  echo "  Semgrep coverage: scanned=${scanned_count} skipped=${skipped_count} error_entries=${error_entries} exit=${sg_exit}" | tee -a "$semgrep_txt"
  if [[ "$error_entries" -gt 0 ]]; then
    jq -r '.errors[] | "  [\(.level // "?")] \(.type // "error") \(.path // ""): \(.message // "")" | gsub("\n"; " ") | .[0:260]' "$semgrep_json" | head -20 | tee -a "$semgrep_txt" || true
    phase_fail "08" "semgrep reported ${error_entries} entr(ies) in errors[] (invalid rule/configuration, or files that could not be fully parsed). The scan is not trustworthy." "$semgrep_json"
  fi
  if [[ "$scanned_count" -eq 0 ]]; then
    phase_fail "08" "semgrep analysed zero files; a pass here would be vacuous." "$semgrep_json"
  fi
  if [[ "$skipped_count" -gt 0 ]]; then
    jq -r '.paths.skipped[] | "  skipped \(.path): \(.reason // "unknown reason")"' "$semgrep_json" | head -20 | tee -a "$semgrep_txt" || true
    phase_fail "08" "semgrep skipped ${skipped_count} file(s); the scan is incomplete." "$semgrep_json"
  fi
  local missing_list="${e}/PHASE_08_unscanned_source_files.txt"
  # The expected list is what git TRACKS under src/ (not what a directory walk happens to find): a tracked source file that was not scanned, or a scanned file that is not tracked, is named and fails.
  local ls_err="${e}/PHASE_08_git_ls_files.err"
  if ! ( cd "$repo_dir" && git ls-files -z -- src ) 2> "$ls_err" | tr '\0' '\n' | grep -E '\.(ts|tsx|js|jsx|mjs|cjs)$' | LC_ALL=C sort > "${e}/PHASE_08_source_files.txt" || [[ "${PIPESTATUS[0]}" -ne 0 ]]; then
    phase_fail "08" "The list of tracked source files could not be read from git (expected files cannot be established)." "$ls_err"
  fi
  [[ -s "${e}/PHASE_08_source_files.txt" ]] || phase_fail "08" "git lists no tracked source file under src/; a pass here would be vacuous." "$ls_err"
  jq -r '.paths.scanned[]' "$semgrep_json" | grep -E '\.(ts|tsx|js|jsx|mjs|cjs)$' | LC_ALL=C sort > "${e}/PHASE_08_scanned_files.txt" || true
  LC_ALL=C comm -23 "${e}/PHASE_08_source_files.txt" "${e}/PHASE_08_scanned_files.txt" | sed 's/$/\ttracked but not scanned: excluded by semgrep scope (ignore file or --exclude) with no error reported/' > "$missing_list"
  # A scanned source file that git does not track is acceptable only when git IGNORES it (generated build files); any other untracked scanned file is a disagreement.
  LC_ALL=C comm -13 "${e}/PHASE_08_source_files.txt" "${e}/PHASE_08_scanned_files.txt" > "${e}/PHASE_08_scanned_untracked.txt"
  if [[ -s "${e}/PHASE_08_scanned_untracked.txt" ]]; then
    ( cd "$repo_dir" && git check-ignore --stdin < "${e}/PHASE_08_scanned_untracked.txt" 2>/dev/null || true ) | LC_ALL=C sort > "${e}/PHASE_08_scanned_ignored.txt"
    LC_ALL=C comm -23 <(LC_ALL=C sort "${e}/PHASE_08_scanned_untracked.txt") "${e}/PHASE_08_scanned_ignored.txt" | sed 's/$/\tscanned but neither tracked nor git-ignored: the expected list and the scan disagree/' >> "$missing_list"
    echo "  Generated (git-ignored) source files also scanned: $(wc -l < "${e}/PHASE_08_scanned_ignored.txt")" | tee -a "$semgrep_txt"
  fi
  if [[ -s "$missing_list" ]]; then
    head -20 "$missing_list" | tee -a "$semgrep_txt"
    phase_fail "08" "$(wc -l < "$missing_list") source file(s) differ between the tracked list and the scan (listed with reasons in ${missing_list})." "$missing_list"
  fi
  echo "  Source files: $(wc -l < "${e}/PHASE_08_source_files.txt") all scanned" | tee -a "$semgrep_txt"

  local error_count warning_count info_count
  error_count=$(jq '[.results[] | select(.extra.severity == "ERROR")] | length' "$semgrep_json")
  warning_count=$(jq '[.results[] | select(.extra.severity == "WARNING")] | length' "$semgrep_json")
  info_count=$(jq '[.results[] | select(.extra.severity == "INFO")] | length' "$semgrep_json")

  echo "  Semgrep results: ERROR=${error_count} WARNING=${warning_count} INFO=${info_count}" \
    | tee -a "$semgrep_txt"

  # Occurrence-level triage of every warning (never a suppression): one row per finding, compared with the COMMITTED register (triage/phase8_register.json).
  # Exit 1 = findings and register disagree (new, moved, changed, dead row), a reviewed row lacks who/evidence, or the types are incomplete; exit 3 = a shipped finding still has no decision.
  local tri_file="${e}/PHASE_08_triage.jsonl" tri_sum tri_exit=0
  tri_sum=$(node "${audit_dir}/triage/phase8_triage.mjs" "$semgrep_json" "$repo_dir" "${audit_dir}/triage/phase8_register.json" "$tri_file" 2>&1) || tri_exit=$?
  echo "$tri_sum" | head -45 | tee -a "$semgrep_txt"
  if [[ "$tri_exit" -eq 1 ]] || [[ "$tri_exit" -gt 3 ]] || [[ ! -s "$tri_file" && $((warning_count + info_count)) -gt 0 ]]; then
    phase_fail "08" "The warning triage does not match the committed register (exit ${tri_exit}); see the PROBLEM lines above and ${tri_file}." "$tri_file"
  fi
  if [[ "$tri_exit" -eq 3 ]]; then
    phase_fail "08" "Shipped warnings with no decision remain OPEN in the register (exit 3): ${tri_file}." "$tri_file"
  fi

  # Top findings summary
  jq -r '[.results[]] | sort_by(.extra.severity, .path, .start.line) | .[] | "\(.extra.severity // "?")\t\(.path)\t[\(.start.line)] \(.check_id | split(".") | last)"' \
    "$semgrep_json" 2>/dev/null | head -30 | tee -a "$semgrep_txt" || true

  # ── Apply fail rules ───────────────────────────────────────────────────────
  if [[ "$error_count" -gt 0 ]]; then
    phase_fail "08" \
      "Semgrep found ${error_count} ERROR-severity finding(s). See ${semgrep_json}" \
      "$semgrep_json"
  fi

  if [[ "$warning_count" -gt 0 ]] || [[ "$info_count" -gt 0 ]]; then
    # The flag counts as REVIEWED (not blocking the score) only when the triage ended with 0 open, new, moved or dead rows; in every other case it stays blocking.
    local reviewed; reviewed=$(sast_triage_reviewed "$tri_exit" "$tri_sum")
    phase_flag "08" "HIGH" \
      "Semgrep security-audit found ${warning_count} WARNING + ${info_count} INFO findings; triage reviewed=${reviewed} (register rows decided one by one)." \
      "$semgrep_json" "$reviewed"
  fi

  # Fixed storage keys carry no tenant, so two sites could share one record if the platform did not separate them: that separation is a platform premise, proven only on a real site.
  local fixed_keys; fixed_keys=$(jq '[.rows[] | select(.class=="STORAGE_FIXED_KEY" and .shipped!="NOT_REACHABLE_FROM_ANY_ENTRY")] | length' "${audit_dir}/triage/phase8_register.json" 2>/dev/null || echo "?")
  if [[ "$fixed_keys" != "0" ]]; then
    phase_open "08" "${fixed_keys} fixed keys: separation of two sites not yet proven on a real site" "HOSTED"
  fi
  phase_pass "08" "SAST: semgrep passed with no ERROR-severity findings (rows decided one by one in the register; open parts listed in PHASE_OPEN.txt)."
}

# true only when the triage exit code is 0 AND its summary says open=0 problems=0 (any open, new, moved or dead row, or a missing summary, keeps the flag blocking)
sast_triage_reviewed() {
  local code="$1" summary="$2"
  if [[ "$code" == "0" ]] && grep -Eq '^triage rows=[0-9]+ findings=[0-9]+ open=0 problems=0( |$)' <<<"$summary"; then echo true; else echo false; fi
}

export -f run_sast sast_scan sast_triage_reviewed
