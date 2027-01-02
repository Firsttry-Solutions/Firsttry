#!/usr/bin/env bash
# lib/quota.sh — Phase 9: Quota/DoS/memory simulation (isolated mock install)
set -euo pipefail

run_quota() {
  local e="${E}"
  local repo_dir="${REPO_DIR}"
  phase_start "09" "Quota/DoS/Memory (the app's registered handlers: hourly run, collection worker, export)"
  # Phase 9 used to install nock and sinon from the network without a version and run a copy of an export function. It now runs the app's own registered entry points
  # (tests/phase9/registered_handlers.test.ts) with the repository's pinned vitest; nothing is downloaded. The fixed case list is tools/audit/v3_1/phase9/cases.json.
  echo "[09] Running the fixed Phase 9 cases through the registered handlers..." | tee "${e}/PHASE_09_quota_simulation.txt"
  local rc=0
  node "${repo_dir}/tools/audit/v3_1/phase9/run_phase9.mjs" "${e}" 2>&1 | tee -a "${e}/PHASE_09_quota_simulation.txt" || rc=${PIPESTATUS[0]}
  if [[ "$rc" -ne 0 ]]; then
    phase_fail "09" "Phase 9 is red: see PHASE_09_quota_simulation.txt (a missing, skipped, extra or failed case, or a memory limit)." "${e}/PHASE_09_quota_simulation.txt"
  fi
  # A phase that leaves a requirement untested says OPEN, never PASS: the counted cases passed, the open ones are named, and the world is simulated.
  if grep -q "^SIMULATED: phase 9: OPEN" "${e}/PHASE_09_quota_simulation.txt"; then
    local line; while IFS= read -r line; do phase_open "09" "${line//|/ }" "NOT RUN"; done < <(grep -h '^SIMULATED:   OPEN, not counted' "${e}/PHASE_09_quota_simulation.txt" | sed 's/^SIMULATED:   OPEN, not counted: //')
  fi
  # every counted case runs against doubles (SIMULATED: Jira, storage, queue and clock; the app's handlers are real); no case runs on a hosted site
  phase_open "09" "every counted case is SIMULATED: Jira, storage, queue and clock are doubles (the app's handlers are real)" "SIMULATED"
  phase_open "09" "hosted cases: 0 (no case ran on a real Jira site or the Forge platform)" "HOSTED"
  phase_pass "09" "Phase 9: every fixed case ran through the registered handlers and passed against a SIMULATED Jira and Forge (not hosted proof); memory measured in the process that runs the app."
}

export -f run_quota
