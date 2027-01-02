#!/usr/bin/env bash
# lib/common.sh — F100 Hostile Audit v3.1 common utilities
# Provides: need_cmd, phase_start/pass/flag/fail, write_json_result
# Requires: E (evidence dir), RESULTS_JSON, SCORE_FILE

set -euo pipefail

BOLD='\033[1m'
RED='\033[0;31m'
YLW='\033[0;33m'
GRN='\033[0;32m'
RST='\033[0m'

# ── Absolute requirements ───────────────────────────────────────────────────
need_cmd() {
  local cmd="$1"
  if ! command -v "$cmd" &>/dev/null; then
    echo -e "${RED}FATAL: required command '${cmd}' not found. Cannot continue.${RST}" >&2
    echo "FAIL: required command '${cmd}' missing" >> "${E}/PHASE_00_environment.txt" 2>/dev/null || true
    # Write partial results.json if it exists
    _finalize_fail "MISSING_CMD_${cmd}" "Required command '${cmd}' not found on PATH" "PHASE_00"
    exit 1
  fi
}

# ── Phase lifecycle helpers ─────────────────────────────────────────────────
phase_start() {
  local phase="$1" label="$2"
  echo -e "\n${BOLD}[PHASE ${phase}]${RST} ${label}"
  CURRENT_PHASE="$phase"
  CURRENT_PHASE_LABEL="$label"
}

# A part of a phase that is not tested, or tested only against a double, is recorded with phase_open (KIND: SIMULATED, HOSTED or "NOT RUN"). A phase with an open part ends
# with status OPEN, never PASS; OPEN is not a FAIL and changes no score and no pass mark. The list is ${E}/PHASE_OPEN.txt, one line "phase|what|KIND" for each open part.
phase_open() {
  local phase="$1" what="$2" kind="$3"
  case "$kind" in SIMULATED|HOSTED|"NOT RUN") ;; *) phase_fail "$phase" "phase_open: the kind of an open part must be SIMULATED, HOSTED or NOT RUN (got '${kind}')." "";; esac
  [[ -n "$what" && "$what" != *"|"* && "$what" != *$'\n'* ]] || phase_fail "$phase" "phase_open: the text of an open part must be one line without '|'." ""
  printf '%s|%s|%s\n' "$phase" "$what" "$kind" >> "${E}/PHASE_OPEN.txt"
  echo "$kind" >> "${E}/.open_${phase}"
  echo -e "  ${YLW}OPEN${RST}  [${phase}] (${kind}) ${what}"
}

# ripgrep answers 0 (found), 1 (nothing found) or 2 and more (the search did NOT run: bad pattern, missing path, broken tool). The phases write `rg ... 2>/dev/null || true`, which turned
# a search that did not run into "nothing found". This function records every such search of the running phase; phase_pass then refuses. A failed search is never a clean result.
rg() {
  local rc=0; command rg "$@" || rc=$?
  if [[ "$rc" -ge 2 && -n "${E:-}" ]]; then printf 'rc=%s|%s\n' "$rc" "$(printf '%q ' "$@" | cut -c1-300)" >> "${E}/.search_failed_${CURRENT_PHASE:-none}"; fi
  return "$rc"
}

phase_pass() {
  local phase="$1" msg="$2"
  if [[ -s "${E}/.search_failed_${phase}" ]]; then
    cp "${E}/.search_failed_${phase}" "${E}/PHASE_${phase}_searches_not_run.txt"
    phase_fail "$phase" "$(wc -l < "${E}/.search_failed_${phase}" | tr -d ' ') search(es) of this phase did not run (ripgrep error). No result is not a clean result." "${E}/PHASE_${phase}_searches_not_run.txt"
  fi
  if [[ -s "${E}/.open_${phase}" ]]; then
    local n; n=$(wc -l < "${E}/.open_${phase}" | tr -d ' ')
    echo -e "  ${YLW}OPEN${RST}  [${phase}] ${msg} -- ${n} part(s) still OPEN (see PHASE_OPEN.txt); this is not a PASS."
    write_json_result "$phase" "OPEN" "${msg} -- ${n} part(s) still OPEN, see PHASE_OPEN.txt" "" ""
    return 0
  fi
  echo -e "  ${GRN}PASS${RST}  [${phase}] ${msg}"
  write_json_result "$phase" "PASS" "$msg" "" ""
}

# Checks the list against results.json: a phase with status OPEN needs at least one line, every line must belong to a phase with status OPEN, and the list must be readable.
# Prints the list; returns 1 (and prints why) when the list is missing, unreadable or does not match. A FAIL, not an OPEN.
open_check() {
  local res="${E}/results.json" list="${E}/PHASE_OPEN.txt" bad=0
  local open_phases; open_phases=$(jq -r '[.results[] | select(.status=="OPEN") | .phase] | unique | .[]' "$res" 2>/dev/null) || { echo "OPEN CHECK: results.json unreadable"; return 1; }
  if [[ -z "$open_phases" ]]; then
    [[ -s "$list" ]] && { echo "OPEN CHECK: PHASE_OPEN.txt has lines but no phase ends OPEN"; return 1; }
    echo "OPEN parts: 0"; return 0
  fi
  [[ -r "$list" ]] || { echo "OPEN CHECK: phases end OPEN but PHASE_OPEN.txt is missing or unreadable"; return 1; }
  local ph; for ph in $open_phases; do grep -q "^${ph}|" "$list" || { echo "OPEN CHECK: phase ${ph} ends OPEN with no line in PHASE_OPEN.txt"; bad=1; }; done
  local lp; while IFS='|' read -r lp _; do grep -qx "$lp" <<<"$open_phases" || { echo "OPEN CHECK: PHASE_OPEN.txt names phase ${lp}, which does not end OPEN"; bad=1; }; done < "$list"
  [[ "$bad" -eq 0 ]] || return 1
  echo "OPEN parts: $(wc -l < "$list" | tr -d ' ')"; sed 's/^/  OPEN  /' "$list"; echo "CONDITIONAL_ACCEPT is not production acceptance."
}

phase_flag() {
  local phase="$1" severity="$2" msg="$3" evidence="${4:-}" allowlisted="${5:-false}"
  echo -e "  ${YLW}FLAG${RST}  [${phase}] (${severity}) ${msg}"
  write_json_result "$phase" "FLAG" "$msg" "$severity" "$evidence" "$allowlisted"
  # Accumulate flag into scoring state
  echo "${severity}" >> "${E}/.flags_${phase}" 2>/dev/null || true
  echo "${severity}" >> "${E}/.all_flags" 2>/dev/null || true
}

phase_fail() {
  local phase="$1" msg="$2" evidence="${3:-}"
  echo -e "  ${RED}FAIL${RST}  [${phase}] ${msg}"
  write_json_result "$phase" "FAIL" "$msg" "CRITICAL" "$evidence"
  echo "CRITICAL" >> "${E}/.all_fails" 2>/dev/null || true
  _finalize_fail "$phase" "$msg" "$phase"
  exit 1
}

# ── JSON result writer ──────────────────────────────────────────────────────
# Merges one phase result into $E/results.json
write_json_result() {
  local phase="$1" status="$2" msg="$3" severity="${4:-}" evidence="${5:-}" allowlisted="${6:-false}"
  local ts
  ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)

  # Convert string "true"/"false" to JSON boolean
  local allow_json
  if [[ "$allowlisted" == "true" ]]; then
    allow_json="true"
  else
    allow_json="false"
  fi

  # Build entry
  local entry
  entry=$(jq -n \
    --arg phase  "$phase" \
    --arg status "$status" \
    --arg msg    "$msg" \
    --arg sev    "$severity" \
    --arg ev     "$evidence" \
    --argjson allow "$allow_json" \
    --arg ts     "$ts" \
    '{phase:$phase, status:$status, message:$msg, severity:$sev, evidence:$ev, allowlisted:$allow, timestamp:$ts}')

  # Merge into results.json
  local rj="${E}/results.json"
  if [[ -f "$rj" ]]; then
    jq --argjson entry "$entry" '.results += [$entry]' "$rj" > "${rj}.tmp" && mv "${rj}.tmp" "$rj"
  else
    jq -n --argjson entry "$entry" '{"results":[$entry]}' > "$rj"
  fi
}

# ── Private: write FINAL_REPORT and exit non-zero ───────────────────────────
_finalize_fail() {
  local phase="$1" reason="$2" _phase="$3"
  _write_final_report "REJECT" "FAIL in phase ${phase}: ${reason}"
}

_write_final_report() {
  local decision="$1" summary="$2"
  local rpt="${E}/FINAL_REPORT.md"
  {
    echo "# F100 Hostile Audit v3.1 — FINAL REPORT"
    echo ""
    echo "**Decision:** ${decision}"
    echo "**Summary:** ${summary}"
    echo ""
    echo "## Results"
    if [[ -f "${E}/results.json" ]]; then
      jq -r '.results[] | "- [\(.status)] Phase \(.phase): \(.message) \(if .severity != "" then "(\(.severity))" else "" end)"' \
        "${E}/results.json" 2>/dev/null || echo "(results.json not readable)"
    else
      echo "(No results captured)"
    fi
    echo ""
    echo "## What this does NOT prove"
    echo "- True runtime quota exhaustion on Atlassian infrastructure cannot be fully proven offline."
    echo "- Network-gated egress checks cannot verify live Atlassian sandbox behaviour."
    echo "- Semgrep rules represent a best-effort static approximation; runtime dynamic analysis is out of scope."
    echo "- License compliance for transitive dependencies beyond npm audit scope."
    echo ""
    echo "_Generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)_"
  } > "$rpt"
}

# Export for sub-shells
export -f rg need_cmd phase_start phase_pass phase_open open_check phase_flag phase_fail write_json_result _finalize_fail _write_final_report
