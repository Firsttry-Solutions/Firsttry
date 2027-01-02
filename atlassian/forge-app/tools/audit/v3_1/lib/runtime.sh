#!/usr/bin/env bash
# lib/runtime.sh — Phase 7: Runtime execution gates (no warnings)
set -euo pipefail

run_runtime() {
  local e="${E}"
  local repo_dir="${REPO_DIR}"
  phase_start "07" "Runtime Execution Gates (No Warnings)"

  # Track what ran and what was skipped (deterministic)
  local phase07_ran=()
  local phase07_skipped=()

  # ── npm test ──────────────────────────────────────────────────────────────
  # Skip if FT_SKIP_TESTS_IN_AUDIT=1 (tests already run in CI before audit)
  if [[ "${FT_SKIP_TESTS_IN_AUDIT:-0}" == "1" ]]; then
    echo "[07] npm test skipped (FT_SKIP_TESTS_IN_AUDIT=1 - tests run separately in CI)" | tee "${e}/PHASE_07_test.txt"
    phase07_skipped+=("npm_test:tests_verified_separately_in_ci")
    phase_flag "07" "LOW" "npm test skipped (tests verified separately in CI pipeline)" "${e}/PHASE_07_test.txt"
  else
    echo "[07] Running npm test..." | tee "${e}/PHASE_07_test.txt"
    local test_exit=0
    (
      cd "${repo_dir}"
      npm test 2>&1
    ) > "${e}/PHASE_07_test.txt" 2>&1 || test_exit=$?

    if [[ "$test_exit" -ne 0 ]]; then
      echo "FAIL: npm test exited with code ${test_exit}" | tee -a "${e}/PHASE_07_test.txt"
      phase_fail "07" "npm test failed (exit code ${test_exit}). All tests must pass." \
        "${e}/PHASE_07_test.txt"
    fi

    # Check for warnings in output
    if grep -qiE 'warning|warn' "${e}/PHASE_07_test.txt" 2>/dev/null; then
      local warn_count
      warn_count=$(grep -icE 'warning|warn' "${e}/PHASE_07_test.txt" || echo 0)
      echo "  Warnings in npm test output: ${warn_count}" | tee -a "${e}/PHASE_07_test.txt"
      phase_flag "07" "MEDIUM" "npm test produced ${warn_count} warning line(s)" "${e}/PHASE_07_test.txt"
    fi
    echo "  npm test passed." | tee -a "${e}/PHASE_07_test.txt"
    phase07_ran+=("npm_test")
  fi

  # ── ESLint (--max-warnings=0) ─────────────────────────────────────────────
  echo "[07] Running ESLint..." | tee "${e}/PHASE_07_eslint.txt"
  local lint_exit=0

  # Check if there's a lint script in package.json
  local has_lint_script
  has_lint_script=$(jq -r '.scripts.lint // ""' "${repo_dir}/package.json" 2>/dev/null || echo "")

  # R77: the lint gate is the project's own `npm run lint` (project-pinned eslint from node_modules, flat config eslint.config.mjs, ratchet lint-ratchet.json).
  # A GLOBAL eslint (command -v eslint) is never used: it is unpinned, has no project config (exits 2 with "no config"), and would measure the container, not the project.
  local local_eslint="${repo_dir}/node_modules/.bin/eslint"
  if [[ -n "$has_lint_script" ]] && [[ "$has_lint_script" != "echo"* ]]; then
    if [[ ! -x "$local_eslint" ]]; then
      echo "  project-pinned eslint missing (${local_eslint}); run npm ci" | tee -a "${e}/PHASE_07_eslint.txt"
      lint_exit=127
    else
      (cd "${repo_dir}" && npm run lint 2>&1) > "${e}/PHASE_07_eslint.txt" 2>&1 || lint_exit=$?
    fi
    phase07_ran+=("eslint")
  elif [[ -x "$local_eslint" ]] && compgen -G "${repo_dir}/eslint.config.*" >/dev/null; then
    # Lineage without a real lint script but with a project-pinned eslint AND a project config: run exactly that binary.
    (
      cd "${repo_dir}"
      "$local_eslint" src tools --max-warnings=0 2>&1
    ) > "${e}/PHASE_07_eslint.txt" 2>&1 || lint_exit=$?
    phase07_ran+=("eslint")
  else
    echo "  no project lint configured (no real lint script, or no project-pinned eslint with a project config); a global eslint is intentionally NOT used" \
      | tee -a "${e}/PHASE_07_eslint.txt"
    phase07_skipped+=("eslint:not_configured")
    phase_flag "07" "LOW" "ESLint not configured (no project-pinned eslint/config); lint gate skipped. A global eslint is intentionally not used." \
      "${e}/PHASE_07_eslint.txt"
    lint_exit=0
  fi

  if [[ "$lint_exit" -ne 0 ]]; then
    phase_fail "07" "ESLint failed with warnings/errors (exit ${lint_exit}). Max 0 warnings enforced." \
      "${e}/PHASE_07_eslint.txt"
  fi
  
  if [[ "$lint_exit" -eq 0 ]] && [[ "${phase07_ran[*]}" =~ eslint ]]; then
    echo "  Lint passed." | tee -a "${e}/PHASE_07_eslint.txt"
  fi

  # ── forge lint ────────────────────────────────────────────────────────────
  echo "[07] Running forge lint..." | tee "${e}/PHASE_07_forge_lint.txt"
  local fl_exit=0
  (
    cd "${repo_dir}"
    forge lint 2>&1
  ) > "${e}/PHASE_07_forge_lint.txt" 2>&1 || fl_exit=$?

  if [[ "$fl_exit" -ne 0 ]]; then
    # Check if it's a non-auth error (forge lint requires auth in some versions)
    if grep -qiE "not logged in|you must be logged in|credentials|authenticate|unauthorized|api token|ENOTFOUND" \
        "${e}/PHASE_07_forge_lint.txt" 2>/dev/null; then
      phase07_skipped+=("forge_lint:requires_auth")
      phase_flag "07" "MEDIUM" "forge lint requires authentication; cannot run in cleanroom. Manual verification required." \
        "${e}/PHASE_07_forge_lint.txt"
    else
      phase_fail "07" "forge lint failed (exit ${fl_exit})." "${e}/PHASE_07_forge_lint.txt"
    fi
  else
    echo "  forge lint passed." | tee -a "${e}/PHASE_07_forge_lint.txt"
    phase07_ran+=("forge_lint")
  fi

  # ── remote release operations: NOT part of this credential-free offline audit ─────────────────────────────────────────
  # The legacy `forge deploy --dry-run --verbose` probe (a remote release-path command) is not run here and is not replaced by any other remote Forge command (no deploy, install, build or login).
  # Deployment is verified only by the guarded workflows (signed owner approval, exact candidate binding, replay claim). This is recorded as a skipped, outstanding check; it is never reported as passed.
  {
    echo "[07] remote deployment verification NOT performed by the offline audit."
    echo "  Required route: .github/workflows/forge-guarded-staging-deploy.yml (guard + verified owner signature + replay claim)."
    echo "  Status: OUTSTANDING (hosted deployment verification has not been performed by this audit)."
  } | tee "${e}/PHASE_07_forge_deploy_dry.txt"
  phase07_skipped+=("forge_deploy_dry:remote_release_operation_not_run_by_offline_audit")
  phase_flag "07" "MEDIUM" "hosted deployment verification is outstanding: the offline audit performs no remote release operation (see PHASE_07_forge_deploy_dry.txt)." \
    "${e}/PHASE_07_forge_deploy_dry.txt"

  # Write deterministic tracking files
  printf "%s\n" "${phase07_ran[@]}" | sort > "${e}/PHASE_07_ran.txt" 2>/dev/null || touch "${e}/PHASE_07_ran.txt"
  printf "%s\n" "${phase07_skipped[@]}" | sort > "${e}/PHASE_07_skipped.txt" 2>/dev/null || touch "${e}/PHASE_07_skipped.txt"

  # Final phase result based on what was skipped
  local skip_count=${#phase07_skipped[@]}
  local ran_count=${#phase07_ran[@]}
  
  if [[ $skip_count -gt 0 ]]; then
    # PASS_WITH_SKIPS: some checks were skipped but those that ran passed
    # a skipped check is an OPEN part, never a pass
    local sk; for sk in "${phase07_skipped[@]}"; do
      case "$sk" in
        forge_lint:*) phase_open "07" "forge lint was not run on this commit: the full command needs a sign-in the offline audit does not have; it runs in the protected GitHub workflow once the commit is there (the local half, @forge/lint in local mode, needs no sign-in, but it is not installed in this project: it was NOT RUN either)" "NOT RUN" ;;
        forge_deploy_dry:*) phase_open "07" "hosted deployment check was not performed: the offline audit runs no remote release operation" "HOSTED" ;;
        *) phase_open "07" "check skipped: ${sk}" "NOT RUN" ;;
      esac
    done
    phase_pass "07" "Runtime execution gates: ${ran_count} checks ran, ${skip_count} skipped. See PHASE_07_ran.txt and PHASE_07_skipped.txt."
    echo "[07] Phase 07 result: OPEN (${ran_count} ran, ${skip_count} skipped)"
  else
    # All checks ran and passed
    phase_pass "07" "Runtime execution gates: npm test, lint, forge lint all passed."
  fi
}

export -f run_runtime
