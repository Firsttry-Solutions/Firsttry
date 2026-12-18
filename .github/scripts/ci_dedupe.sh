#!/usr/bin/env bash
# R77 CI cost control: decide whether an expensive PUSH validation of an identical commit can be skipped because the SAME workflow already
# succeeded for this exact head SHA on a push (for example after a fast-forward of an integration branch to an already validated commit).
# Writes skip=true|false to $GITHUB_OUTPUT. Fail-open: any doubt (not a push, candidate branch, API error, no matching success) means skip=false, so validation runs.
# It NEVER skips pull_request events (those validate the merge result, which a head-SHA run does not substitute) and never skips release candidate branches (exact-SHA run required).
# Usage: ci_dedupe.sh <workflow-file-name>   env: GH_TOKEN GITHUB_REPOSITORY GITHUB_SHA GITHUB_EVENT_NAME GITHUB_REF_NAME GITHUB_RUN_ID GITHUB_OUTPUT
set -uo pipefail
wf="${1:-}"; out="${GITHUB_OUTPUT:-/dev/stdout}"
emit() { echo "skip=$1" >> "$out"; echo "ci_dedupe: skip=$1 ($2)"; exit 0; }
[ -n "$wf" ] || emit false "no workflow file given"
[ "${GITHUB_EVENT_NAME:-}" = "push" ] || emit false "event is not push"
case "${GITHUB_REF_NAME:-}" in release/candidate-*|prep/candidate*|main|develop) emit false "protected or candidate ref";; esac
[ -n "${GITHUB_SHA:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ] || emit false "missing context"
n="$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/${wf}/runs?head_sha=${GITHUB_SHA}&event=push&status=success&per_page=50" --jq "[.workflow_runs[] | select((.id|tostring) != \"${GITHUB_RUN_ID:-0}\" and .head_sha == \"${GITHUB_SHA}\")] | length" 2>/dev/null)" || emit false "API error"
case "$n" in ''|*[!0-9]*) emit false "unreadable answer";; esac
[ "$n" -gt 0 ] && emit true "same workflow already succeeded for ${GITHUB_SHA} on a push (${n} run(s))"
emit false "no earlier successful push run for this SHA"
