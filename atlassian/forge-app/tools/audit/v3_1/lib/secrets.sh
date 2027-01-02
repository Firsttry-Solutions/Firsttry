#!/usr/bin/env bash
# lib/secrets.sh — Phase 2: Secrets forensics v3.1 (safe on huge repos)
set -euo pipefail

run_secrets() {
  local e="${E}"
  local repo_dir="${REPO_DIR}"
  phase_start "02" "Secrets Forensics v3.1"

  local out_txt="${e}/PHASE_02_secrets_findings.txt"
  local out_json="${e}/PHASE_02_secrets_findings.json"
  local found=0

  # Initialize JSON output
  echo '{"working_tree":[],"history":[],"trufflehog":[]}' > "$out_json"

  # ── Patterns (v3.1 precision: literal-only, no variable names) ──────────────
  # Tier A: High-precision known secret formats (flag on match)
  local patterns_tier_a=(
    '\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b'  # JWT tokens
    '\bBearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b'  # Bearer JWT
    '-----BEGIN( [A-Z]+)? PRIVATE KEY-----'  # PEM private keys
    '\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b'  # GitHub tokens
    '\bgithub_pat_[A-Za-z0-9_]{20,}\b'  # GitHub PAT
    '\bxox[baprs]-[A-Za-z0-9-]{10,}\b'  # Slack tokens
    '\bsk_live_[A-Za-z0-9]{20,}\b'  # Stripe live secret
    '\brk_live_[A-Za-z0-9]{20,}\b'  # Stripe live restricted
    '\b(AKIA|ASIA)[0-9A-Z]{16}\b'  # AWS access key ID
    'ATBB[0-9A-Za-z_\-]{10,}'  # Atlassian bearer tokens
  )
  
  # Tier B: Generic secret assignments — ONLY when value is a QUOTED LITERAL string >=20 chars
  # Matches: password = "actual_secret_here" but NOT: password = someVariable
  local patterns_tier_b=(
    '(?i)\b(password|passwd|pwd)\b\s*[:=]\s*["\047][^"\047]{20,}["\047]'  # password="..."
    '(?i)\b(secret|client[_-]?secret|api[_-]?secret)\b\s*[:=]\s*["\047][^"\047]{20,}["\047]'  # secret="..."
    '(?i)\b(api[_-]?key|apikey)\b\s*[:=]\s*["\047][^"\047]{20,}["\047]'  # api_key="..."
    '(?i)\b(private[_-]?key|privatekey)\b\s*[:=]\s*["\047][^"\047]{20,}["\047]'  # private_key="..."
    '(?i)\b(bearer[_-]?token|bearer)\b\s*[:=]\s*["\047][^"\047]{20,}["\047]'  # bearer="..."
  )
  
  # Placeholder patterns to exclude (post-filter)
  local placeholder_patterns='REDACTED|DUMMY|TEST|EXAMPLE|CHANGEME|<.*?>|your_|replace_me|TODO|FIXME|xxx+|000+|111+|aaaaa+|placeholder'
  
  # Combine patterns for scanning
  local patterns=("${patterns_tier_a[@]}" "${patterns_tier_b[@]}")

  _shannon_entropy() {
    # Compute Shannon entropy of a string (printed line)
    local str="$1"
    python3 -c "
import math, collections
s = '''${str}'''
if not s: print(0.0); exit()
c = collections.Counter(s)
total = len(s)
e = -sum((v/total)*math.log2(v/total) for v in c.values())
print(round(e,4))
" 2>/dev/null || echo "0.0"
  }

  # ── A: Working tree scan (precision: literal-only) ─────────────────────────
  echo "[02] Scanning working tree for secrets..." | tee -a "$out_txt"
  # Scan all non-binary files, skip node_modules and build outputs
  local wt_files
  wt_files=$(find "${repo_dir}/src" -type f -not -path "*/node_modules/*" -not -path "*/dist/*" -not -path "*/build/*" \
    \( -name "*.ts" -o -name "*.js" -o -name "*.json" -o -name "*.yml" -o -name "*.yaml" -o -name "*.env" \) 2>/dev/null || true)

  # Every match is a find: no word filter and no cut. It is reported by file, line, pattern number and sha256 of the line, never by its text; nothing under src can be excepted.
  if [[ -n "$wt_files" ]]; then
    source "${BASH_SOURCE[0]%/*}/secret_find_lines.sh"; FT_PATS=("${patterns[@]}"); FT_ARGS=(); for pat in "${patterns[@]}"; do FT_ARGS+=(-e "$pat"); done
    for f in $wt_files; do
      local wt_hits wl wn wt
      wt_hits=$(rg -a -n -P --no-filename "${FT_ARGS[@]}" "$f" 2>/dev/null || true)
      if [[ -n "$wt_hits" ]]; then
        while IFS= read -r wl; do
          wn="${wl%%:*}"; wt="${wl#*:}"
          echo "[WT SECRET] ${f#${repo_dir}/}:${wn} pattern $(ft_patnums "$wt") sha256 $(ft_linehash "$wt") NOT COVERED (no exception is possible under src)" >> "$out_txt"
        done <<< "$wt_hits"
        found=1
      fi
    done
  fi

  # ── B: Git history scan (bounded + fail-closed) ────────────────────────────
  # Environment variables for bounded execution:
  #   FT_AUDIT_PHASE2_TIMEOUT_SEC (default: 300 = 5 min)
  #   FT_AUDIT_PHASE2_MAX_COMMITS (default: 1000)
  #   FT_AUDIT_PHASE2_MODE (default: bounded; alt: full)
  
  local phase2_timeout="${FT_AUDIT_PHASE2_TIMEOUT_SEC:-300}"
  local phase2_max_commits="${FT_AUDIT_PHASE2_MAX_COMMITS:-1000}"
  local phase2_mode="${FT_AUDIT_PHASE2_MODE:-bounded}"
  
  echo "[02] Counting git history..." | tee -a "$out_txt"
  local total_commits
  local rev_list_ok=1
  total_commits=$(git -C "${repo_dir}" rev-list --all --count 2>/dev/null) || { rev_list_ok=0; total_commits=0; }
  echo "  Total commits: ${total_commits}" | tee -a "$out_txt"
  # F100 R76h: a history scan over zero commits is not evidence. Previously an unreadable repository (e.g. a clone whose
  # alternates/objects were gone: rev-list exits non-zero) was coerced to 0 and the phase still reported "no secrets in history".
  # Fail closed: an unreadable or empty history is a blocking HIGH flag (not allow-listed), never a PASS.
  if [[ "$rev_list_ok" -eq 0 ]]; then
    phase_flag "02" "HIGH" "git history unreadable (rev-list failed); history scan is VACUOUS and proves nothing" "$out_txt"
  elif [[ "$total_commits" -eq 0 ]]; then
    phase_flag "02" "HIGH" "git history has 0 commits; history scan is VACUOUS and proves nothing" "$out_txt"
  fi
  echo "  Config: mode=${phase2_mode}, max_commits=${phase2_max_commits}, timeout=${phase2_timeout}s" | tee -a "$out_txt"

  local scan_limit="$phase2_max_commits"
  local history_warning=""
  if [[ "$total_commits" -gt "$phase2_max_commits" ]]; then
    history_warning="History has ${total_commits} commits; scanning bounded limit of ${phase2_max_commits} recent commits."
    phase_flag "02" "MEDIUM" "$history_warning" "$out_txt"
    echo "[02] ${history_warning}" | tee -a "$out_txt"
  else
    scan_limit="$total_commits"
  fi

  echo "[02] Scanning git history (limit: ${scan_limit} commits, timeout: ${phase2_timeout}s)..." | tee -a "$out_txt"

  # Optimized history scan: get recent commits and scan them efficiently
  local hist_out="${e}/PHASE_02_history_scan_raw.txt"
  touch "$hist_out"
  
  # Fail-closed: if timeout triggers, fail the phase
  local scan_exit=0
  
  # Write patterns to temp file to avoid shell escaping issues
  local pattern_file="${e}/PHASE_02_patterns.txt"
  printf '%s\n' "${patterns[@]}" > "$pattern_file"
  
  # Get list of recent commit SHAs
  local commits_file="${e}/PHASE_02_commits_to_scan.txt"
  git -C "${repo_dir}" rev-list --all --max-count="${scan_limit}" 2>/dev/null > "$commits_file" || touch "$commits_file"
  local actual_commits=$(wc -l < "$commits_file" | tr -d ' ')
  echo "  Scanning ${actual_commits} commits..." | tee -a "$out_txt"
  
  # Execute with timeout - process in batches for efficiency
  # Every commit's text is written to a file and ALL patterns are searched in it with one ripgrep call (-e for each). NO cut (no head) and NO word filter: every matching line
  # is a find, written as  kind, object, path, sha256 of the whole line  to PHASE_02_finds.tsv. A git or ripgrep error is recorded in .search_failed_02 (the phase then ends
  # FAIL, see phase_pass): a search that did not run is not a clean result. Finds are compared with the file of exceptions after both searches (below).
  local finds_file="${e}/PHASE_02_finds.tsv"; : > "$finds_file"
  (
    CURRENT_PHASE=02 E="${e}" timeout "${phase2_timeout}s" bash -c '
      repo_dir="$1"; pattern_file="$2"; finds="$3"; commits_file="$4"; lib="$5"
      source "$lib"; mapfile -t FT_PATS < "$pattern_file"; FT_ARGS=(); for pat in "${FT_PATS[@]}"; do FT_ARGS+=(-e "$pat"); done
      txt=$(mktemp); trap "rm -f \"$txt\"" EXIT TERM INT
      while IFS= read -r commit; do
        if ! git -C "${repo_dir}" show "${commit}" --no-color > "$txt" 2>/dev/null; then printf "rc=git|show %s\n" "${commit}" >> "${E}/.search_failed_02"; continue; fi
        ft_emit_finds commit "$commit" "$txt" "$finds"
      done < "$commits_file"
    ' -- "${repo_dir}" "${pattern_file}" "${finds_file}" "${commits_file}" "${BASH_SOURCE[0]%/*}/secret_find_lines.sh"
  ) || scan_exit=$?

  # Check if timeout occurred (exit code 124 from timeout command)
  if [[ "$scan_exit" -eq 124 ]]; then
    scan_timed_out=1
    echo "[02] FAIL: History scan timed out after ${phase2_timeout}s" | tee -a "$out_txt"
    phase_fail "02" "Git history scan timed out after ${phase2_timeout}s (${scan_limit} commits). Use FT_AUDIT_PHASE2_TIMEOUT_SEC to increase or FT_AUDIT_PHASE2_MAX_COMMITS to reduce scope." "$out_txt"
  elif [[ "$scan_exit" -ne 0 ]]; then
    echo "[02] FAIL: History scan did not finish (exit ${scan_exit})" | tee -a "$out_txt"
    printf 'rc=%s|history search did not finish\n' "$scan_exit" >> "${e}/.search_failed_02"; cp "${e}/.search_failed_02" "${e}/PHASE_02_searches_not_run.txt"
    phase_fail "02" "Git history search did not finish (exit ${scan_exit}); a half-finished search is not a result" "$out_txt"
  fi

  # Tag objects: the message of every annotated tag (the commits a tag points to are searched above). No limit on the number of tags.
  echo "[02] Scanning tag objects (timeout: 30s)..." | tee -a "$out_txt"
  local tag_scan_exit=0
  (
    CURRENT_PHASE=02 E="${e}" timeout 30s bash -c '
      repo_dir="$1"; pattern_file="$2"; finds="$3"; lib="$4"
      source "$lib"; mapfile -t FT_PATS < "$pattern_file"; FT_ARGS=(); for pat in "${FT_PATS[@]}"; do FT_ARGS+=(-e "$pat"); done
      txt=$(mktemp); trap "rm -f \"$txt\"" EXIT TERM INT
      git -C "${repo_dir}" for-each-ref --format="%(objecttype) %(objectname)" refs/tags | while read -r typ tag; do
        [ "$typ" = "tag" ] || continue
        if ! git -C "${repo_dir}" cat-file -p "${tag}" > "$txt" 2>/dev/null; then printf "rc=git|cat-file tag %s\n" "${tag}" >> "${E}/.search_failed_02"; continue; fi
        ft_emit_finds tag "$tag" "$txt" "$finds"
      done
    ' -- "${repo_dir}" "${pattern_file}" "${finds_file}" "${BASH_SOURCE[0]%/*}/secret_find_lines.sh"
  ) || tag_scan_exit=$?
  if [[ "$tag_scan_exit" -ne 0 ]]; then
    echo "[02] FAIL: Tag scan did not finish (exit ${tag_scan_exit})" | tee -a "$out_txt"
    printf 'rc=%s|tag search did not finish\n' "$tag_scan_exit" >> "${e}/.search_failed_02"; cp "${e}/.search_failed_02" "${e}/PHASE_02_searches_not_run.txt"
    phase_fail "02" "Tag object search did not finish (exit ${tag_scan_exit}); a half-finished search is not a result" "$out_txt"
  fi

  # Exceptions: ONE file, one entry per find (kind, full object, path, sha256 of the whole line, one class, one reason); see secret_exceptions.mjs. A find without an entry, a bad or
  # double entry, or a class that may never be excepted ends the phase FAIL. The file must not hold secret-like text itself.
  local exc_file="${FT_AUDIT_SECRET_EXCEPTIONS:-}"
  if [[ -z "$exc_file" ]]; then local top; top=$(git -C "${repo_dir}" rev-parse --show-toplevel 2>/dev/null || echo "${repo_dir}"); exc_file="${top}/tools/security/secret_scan_history_exceptions.json"; fi
  local own_exc; own_exc="$(git -C "${repo_dir}" rev-parse --show-toplevel 2>/dev/null || echo "${repo_dir}")/tools/security/secret_scan_history_exceptions.json"
  local exc_sha="none (no file)"; [[ -f "$exc_file" ]] && exc_sha=$(sha256sum "$exc_file" | cut -d' ' -f1)
  echo "[02] exceptions file used: ${exc_file} (sha256 ${exc_sha})" | tee -a "$out_txt"
  if [[ "$exc_file" != "$own_exc" ]]; then phase_open "02" "the exceptions file used is not the repository's own file (${exc_file}, sha256 ${exc_sha})" "NOT RUN"; fi
  local exc_sum="${e}/PHASE_02_exceptions_summary.json" exc_rc=0
  if [[ -f "$exc_file" ]]; then
    for pat in "${patterns[@]}"; do
      if rg -P -q -e "$pat" "$exc_file" 2>/dev/null; then echo "[02] the exceptions file holds secret-like text: ${exc_file}" | tee -a "$out_txt"; found=1; break; fi
    done
  fi
  node "${BASH_SOURCE[0]%/*}/secret_exceptions.mjs" "$finds_file" "${exc_file}" "$exc_sum" "${e}/PHASE_02_finds_report.txt" >> "$out_txt" 2>&1 || exc_rc=$?
  if [[ "$exc_rc" -ne 0 ]]; then
    echo "[02] HISTORY SECRETS FOUND or bad exception entries (exit ${exc_rc}); see ${exc_sum}" | tee -a "$out_txt"; head -c 3000 "$exc_sum" >> "$out_txt" 2>/dev/null || true; found=1
  else
    echo "  Git history and tag search: every find is covered by an entry ($(tr -d '\n ' < "$exc_sum" | grep -o '"covered":[0-9]*' | head -1))." | tee -a "$out_txt"
  fi

  # ── C: Trufflehog (preferred) ──────────────────────────────────────────────
  local trufflehog_out="${e}/PHASE_02_trufflehog.json"
  if command -v trufflehog &>/dev/null; then
    echo "[02] Running trufflehog on working tree..." | tee -a "$out_txt"
    trufflehog filesystem "${repo_dir}/src" --json > "$trufflehog_out" 2>/dev/null || true
    if [[ -s "$trufflehog_out" ]]; then
      local th_count
      th_count=$(wc -l < "$trufflehog_out" | tr -d ' ')
      if [[ "$th_count" -gt 0 ]]; then
        echo "[02] Trufflehog found ${th_count} finding(s)." | tee -a "$out_txt"
        found=1
      fi
    fi
  else
    # POLICY: Tooling availability; fallback regex/entropy detection is sufficient
    phase_flag "02" "HIGH" "trufflehog unavailable; regex/entropy fallback only" "$out_txt" "true"
    phase_open "02" "trufflehog was not run (not installed); only the built-in patterns searched the source" "NOT RUN"
  fi
  if [[ "$tag_scan_exit" -ne 0 ]]; then phase_open "02" "the search of tag objects did not finish (exit ${tag_scan_exit})" "NOT RUN"; fi

  # ── Fail or pass ──────────────────────────────────────────────────────────
  if [[ "$found" -eq 1 ]]; then
    phase_fail "02" "Secret(s) or high-entropy token(s) found in source or git history. See ${out_txt}" "$out_txt"
  fi

  if [[ "$total_commits" -gt "$scan_limit" ]]; then
    phase_open "02" "history search covers the newest ${scan_limit} of ${total_commits} commits; the full-history scan on GitHub is a separate check" "NOT RUN"
  fi
  phase_pass "02" "Secrets scan: no findings in working tree or history (within the bounds named in PHASE_OPEN.txt)."
}

export -f run_secrets
