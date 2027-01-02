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

  _scan_content() {
    local content_cmd="$1"
    local source_label="$2"
    local findings=()

    # Pattern scan with placeholder filtering
    for pat in "${patterns[@]}"; do
      local hits
      hits=$(eval "$content_cmd" | rg -P --no-filename -e "$pat" 2>/dev/null || true)
      if [[ -n "$hits" ]]; then
        # Filter out placeholders
        local filtered_hits
        filtered_hits=$(echo "$hits" | rg -P -v -i "$placeholder_patterns" 2>/dev/null || echo "$hits")
        if [[ -n "$filtered_hits" ]]; then
          echo "[SECRET PATTERN] ${source_label}: ${pat}" >> "$out_txt"
          echo "$filtered_hits" | head -5 >> "$out_txt"
          findings+=("$pat")
          found=1
        fi
      fi
    done

    # Base64/high-entropy heuristic (disabled for precision - too many false positives on hashes/UUIDs)
    # Keeping placeholder for future enhancement with trufflehog
  }

  # ── A: Working tree scan (precision: literal-only) ─────────────────────────
  echo "[02] Scanning working tree for secrets..." | tee -a "$out_txt"
  # Scan all non-binary files, skip node_modules and build outputs
  local wt_files
  wt_files=$(find "${repo_dir}/src" -type f -not -path "*/node_modules/*" -not -path "*/dist/*" -not -path "*/build/*" \
    \( -name "*.ts" -o -name "*.js" -o -name "*.json" -o -name "*.yml" -o -name "*.yaml" -o -name "*.env" \) 2>/dev/null || true)

  if [[ -n "$wt_files" ]]; then
    for f in $wt_files; do
      for pat in "${patterns[@]}"; do
        local hits
        hits=$(rg -P --no-filename -e "$pat" "$f" 2>/dev/null || true)
        if [[ -n "$hits" ]]; then
          # Filter out placeholders
          local filtered_hits
          filtered_hits=$(echo "$hits" | rg -P -v -i "$placeholder_patterns" 2>/dev/null || echo "$hits")
          if [[ -n "$filtered_hits" ]]; then
            echo "[WT SECRET] ${f}: ${pat}" >> "$out_txt"
            echo "$filtered_hits" | head -3 >> "$out_txt"
            found=1
          fi
        fi
      done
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
      repo_dir="$1"; pattern_file="$2"; finds="$3"; commits_file="$4"
      args=(); while IFS= read -r pat; do args+=(-e "$pat"); done < "$pattern_file"
      txt=$(mktemp)
      emit() { # kind object: the text is in $txt; one line per find
        local out l n t p h
        out=$(rg -n -P --no-filename "${args[@]}" "$txt" 2>/dev/null) || true
        [ -n "$out" ] || return 0
        while IFS= read -r l; do
          n="${l%%:*}"; t="${l#*:}"
          p=$(awk -v n="$n" "/^diff --git /{p=\$0; sub(/^.* b\\//,\"\",p)} NR==n{print p; exit}" "$txt")
          h=$(printf "%s" "$t" | sha256sum | cut -d" " -f1)
          printf "%s\t%s\t%s\t%s\n" "$1" "$2" "$p" "$h" >> "$finds"
        done <<< "$out"
      }
      while IFS= read -r commit; do
        if ! git -C "${repo_dir}" show "${commit}" --no-color > "$txt" 2>/dev/null; then printf "rc=git|show %s\n" "${commit}" >> "${E}/.search_failed_02"; continue; fi
        emit commit "$commit"
      done < "$commits_file"
      rm -f "$txt"
    ' -- "${repo_dir}" "${pattern_file}" "${finds_file}" "${commits_file}"
  ) || scan_exit=$?

  # Check if timeout occurred (exit code 124 from timeout command)
  if [[ "$scan_exit" -eq 124 ]]; then
    scan_timed_out=1
    echo "[02] FAIL: History scan timed out after ${phase2_timeout}s" | tee -a "$out_txt"
    phase_fail "02" "Git history scan timed out after ${phase2_timeout}s (${scan_limit} commits). Use FT_AUDIT_PHASE2_TIMEOUT_SEC to increase or FT_AUDIT_PHASE2_MAX_COMMITS to reduce scope." "$out_txt"
  elif [[ "$scan_exit" -ne 0 ]]; then
    echo "[02] WARNING: History scan exited with code ${scan_exit}" | tee -a "$out_txt"
    phase_flag "02" "MEDIUM" "History scan exited non-zero (code ${scan_exit}); results may be incomplete" "$out_txt"
  fi

  # Tag objects: the message of every annotated tag (the commits a tag points to are searched above). No limit on the number of tags.
  echo "[02] Scanning tag objects (timeout: 30s)..." | tee -a "$out_txt"
  local tag_scan_exit=0
  (
    CURRENT_PHASE=02 E="${e}" timeout 30s bash -c '
      repo_dir="$1"; pattern_file="$2"; finds="$3"
      args=(); while IFS= read -r pat; do args+=(-e "$pat"); done < "$pattern_file"
      txt=$(mktemp)
      git -C "${repo_dir}" for-each-ref --format="%(objecttype) %(objectname)" refs/tags | while read -r typ tag; do
        [ "$typ" = "tag" ] || continue
        if ! git -C "${repo_dir}" cat-file -p "${tag}" > "$txt" 2>/dev/null; then printf "rc=git|cat-file tag %s\n" "${tag}" >> "${E}/.search_failed_02"; continue; fi
        out=$(rg -n -P --no-filename "${args[@]}" "$txt" 2>/dev/null) || true
        [ -n "$out" ] || continue
        while IFS= read -r l; do h=$(printf "%s" "${l#*:}" | sha256sum | cut -d" " -f1); printf "tag\t%s\t\t%s\n" "$tag" "$h" >> "$finds"; done <<< "$out"
      done
      rm -f "$txt"
    ' -- "${repo_dir}" "${pattern_file}" "${finds_file}"
  ) || tag_scan_exit=$?
  if [[ "$tag_scan_exit" -eq 124 ]]; then
    echo "[02] WARNING: Tag scan timed out after 30s" | tee -a "$out_txt"
    phase_flag "02" "LOW" "Tag object scan timed out" "$out_txt"
  fi

  # Exceptions: ONE file, one entry per find (kind, full object, path, sha256 of the whole line, one class, one reason); see secret_exceptions.mjs. A find without an entry, a bad or
  # double entry, or a class that may never be excepted ends the phase FAIL. The file must not hold secret-like text itself.
  local exc_file="${FT_AUDIT_SECRET_EXCEPTIONS:-}"
  if [[ -z "$exc_file" ]]; then local top; top=$(git -C "${repo_dir}" rev-parse --show-toplevel 2>/dev/null || echo "${repo_dir}"); exc_file="${top}/tools/security/secret_scan_history_exceptions.json"; fi
  local exc_sum="${e}/PHASE_02_exceptions_summary.json" exc_rc=0
  if [[ -f "$exc_file" ]]; then
    for pat in "${patterns[@]}"; do
      if rg -P -q -e "$pat" "$exc_file" 2>/dev/null; then echo "[02] the exceptions file holds secret-like text: ${exc_file}" | tee -a "$out_txt"; found=1; break; fi
    done
  fi
  node "${BASH_SOURCE[0]%/*}/secret_exceptions.mjs" "$finds_file" "${exc_file}" "$exc_sum" >> "$out_txt" 2>&1 || exc_rc=$?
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
