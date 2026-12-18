#!/usr/bin/env bash
# verify_release_mode.sh - fail-closed gate for RELEASE, Marketplace submission and public trust publication.
#
# Usage: verify_release_mode.sh --mode release|publication|engineering [--audit-decision <file>]
#          --pr <number> [--release-sha <40-hex>] [--approval-comment-id <id>] [--repo <owner/name>]
#   The mode is MANDATORY. A missing or unknown mode exits 2: it can never silently select the permissive mode.
#   release      : every contact (support, security, disclosure) must be a real address with a complete owner verification
#                  entry in docs/CONTACTS_VERIFIED.json (a missing or empty artifact blocks); the "contact channel being set up"
#                  state is REJECTED; an audit decision file is required and must be exactly ACCEPT (CONDITIONAL_ACCEPT does not
#                  authorise release).
#                  Release (and publication) evidence is ALSO bound to GitHub records that a repository file cannot forge:
#                    * --release-sha must equal the checked-out HEAD;
#                    * --approval-comment-id names a GitHub issue/PR comment, authored by a human account (type User) that holds
#                      ADMIN permission on the repository, whose body contains the exact line "RELEASE-APPROVE <release-sha>"
#                      and the attestation lines "CONTACT-MONITORING-VERIFIED" and (release only) "FORGE-COLD-INSTALL-VERIFIED"
#                      (prose lines only: code fences and HTML comments ignored);
#                    * --pr names the pull request: it must target main and be open with head == --release-sha, or merged with
#                      merge_commit_sha == --release-sha; the approval comment must belong to THAT pull request;
#                    * an --audit-decision file is OPTIONAL and carries NO authority (a self-attested ACCEPT is not independent
#                      evidence); if supplied it must still read exactly ACCEPT, otherwise it blocks;
#                    * --repo must be Firsttry-Solutions/Firsttry;
#                    * (release only) each required workflow must have a successful run for that exact SHA, queried live.
#                  A self-attested JSON/text file alone can never authorise release. The gate fails closed when gh is unavailable.
#   publication  : public trust-centre / Pages publication: the contact checks and the approval record (contact attestation only).
#   engineering  : legitimate unpublished development. Always prints ENGINEERING_MODE_ONLY and is never release acceptance.
# FT_RELEASE_APP_ROOT overrides the app root; it is honoured ONLY together with FT_RELEASE_SELFTEST=1 (self-test hook).
set -euo pipefail

MODE=""; AUDIT=""; RSHA=""; ACID=""; PRN=""; REPO="${GITHUB_REPOSITORY:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --mode) [ -z "$MODE" ] || { echo "RELEASE_MODE_ERROR: --mode given more than once" >&2; exit 2; }; MODE="${2:-}"; shift 2 ;;
    --audit-decision) [ -z "$AUDIT" ] || { echo "RELEASE_MODE_ERROR: --audit-decision given more than once" >&2; exit 2; }; AUDIT="${2:-}"; shift 2 ;;
    --pr) PRN="${2:-}"; shift 2 ;;
    --release-sha) RSHA="${2:-}"; shift 2 ;;
    --approval-comment-id) ACID="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    *) echo "RELEASE_MODE_ERROR: unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$MODE" in
  release|publication|engineering) ;;
  *) echo "RELEASE_MODE_ERROR: --mode release|publication|engineering is required (got '${MODE}'); no default mode exists" >&2; exit 2 ;;
esac
command -v jq >/dev/null 2>&1 || { echo "MISSING_REQUIRED_TOOL: jq" >&2; exit 127; }

if [ -n "${FT_RELEASE_APP_ROOT:-}" ] && [ "${FT_RELEASE_SELFTEST:-}" != "1" ]; then
  echo "RELEASE_MODE_ERROR: FT_RELEASE_APP_ROOT is a self-test hook and requires FT_RELEASE_SELFTEST=1" >&2; exit 2
fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${FT_RELEASE_APP_ROOT:-$SCRIPT_DIR/../..}" && pwd)"
CONTACTS="$APP_ROOT/docs/trust/CONTACTS.json"
ALLOWLIST="$APP_ROOT/../../docs/CONTACTS_VERIFIED.json"
PENDING="contact channel being set up"

if [ "$MODE" = "engineering" ]; then
  echo "ENGINEERING_MODE_ONLY: this result is NOT release, Marketplace or publication acceptance."
  exit 0
fi

fail=0
note() { echo "RELEASE_BLOCKED: $1" >&2; fail=1; }

[ -f "$CONTACTS" ] || note "docs/trust/CONTACTS.json missing"
[ -s "$ALLOWLIST" ] || note "verification artifact docs/CONTACTS_VERIFIED.json missing or empty"
if [ -f "$CONTACTS" ]; then
  jq -e 'type == "object"' "$CONTACTS" >/dev/null 2>&1 || note "docs/trust/CONTACTS.json is not a JSON object"
  status=$(jq -r '(.status // "") | ascii_downcase' "$CONTACTS" 2>/dev/null || echo "")
  case "$status" in
    *"being set up"*|*pending*|*unverified*|*provisional*) note "contacts are in a pending state (\"$status\"): unverified" ;;
  esac
  # Every *_email key present (privacy_email included) must be verified; the three core contacts must be present.
  keys=$(jq -r 'keys[] | select(endswith("_email"))' "$CONTACTS" 2>/dev/null || true)
  seen=""
  for k in support_email security_email disclosure_email $keys; do
    case " $seen " in *" $k "*) continue ;; esac
    seen="${seen:-} $k"
    present=$(jq -r --arg k "$k" 'has($k) and .[$k] != null' "$CONTACTS" 2>/dev/null || echo false)
    case "$k" in support_email|security_email|disclosure_email) ;; *) [ "$present" = "true" ] || continue ;; esac
    v=$(jq -r --arg k "$k" 'if has($k) and .[$k] != null then .[$k] else "" end' "$CONTACTS" 2>/dev/null || echo "")
    if [ -z "$v" ]; then note "$k is null or missing"; continue; fi
    if ! printf '%s' "$v" | grep -Eq '^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'; then note "$k ($v) is not an e-mail address"; continue; fi
    if [ -s "$ALLOWLIST" ] && ! jq -e --arg a "$v" '
        ((.verified_contacts // []) | if type == "array" then . else [] end)
        | any(.[]; (.address | type) == "string" and ((.address | ascii_downcase) == ($a | ascii_downcase))
            and ([.verified_by, .inbound_test, .outbound_test, .evidence_ref]
                 | all(type == "string" and (gsub("\\s"; "") | length) > 0))
            and ((.verified_at // "") | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9:.]+Z?)?$")))' "$ALLOWLIST" >/dev/null 2>&1; then
      note "$k ($v) has no complete verification entry"
    fi
  done
fi

# ---- Evidence bound to GitHub records and the exact SHA (not to repository text) ----
REQUIRED_WORKFLOWS=("CI Core - Forge App Tests" "Marketplace Readiness Audit" "CI Marketplace Pack (Privacy & Security)" "Reviewer Demo Guard" "Validate Pages Publication")
evidence_ok=1
if ! printf '%s' "$RSHA" | grep -Eq '^[0-9a-f]{40}$'; then note "--release-sha (40 hex) is required"; evidence_ok=0; fi
if ! printf '%s' "$PRN" | grep -Eq '^[0-9]{1,9}$'; then note "--pr (numeric pull request number) is required"; evidence_ok=0; fi
if ! printf '%s' "$ACID" | grep -Eq '^[0-9]{1,15}$'; then note "--approval-comment-id (numeric GitHub comment id) is required"; evidence_ok=0; fi
if ! printf '%s' "$REPO" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'; then note "--repo owner/name (or GITHUB_REPOSITORY) is required"; evidence_ok=0; fi
ALLOWED_REPO="Firsttry-Solutions/Firsttry"
if [ "$evidence_ok" = 1 ] && [ "${FT_RELEASE_SELFTEST:-}" != "1" ] && [ "$REPO" != "$ALLOWED_REPO" ]; then note "--repo must be $ALLOWED_REPO (got $REPO)"; evidence_ok=0; fi
if [ "$evidence_ok" = 1 ]; then
  if [ "${FT_RELEASE_SELFTEST:-}" = "1" ]; then HEAD_SHA="${FT_RELEASE_HEAD_SHA:-}"; else HEAD_SHA=$(git -C "$APP_ROOT" rev-parse HEAD 2>/dev/null || echo ""); fi
  [ "$HEAD_SHA" = "$RSHA" ] || note "release sha $RSHA is not the checked-out HEAD (${HEAD_SHA:-unknown})"
  if ! command -v gh >/dev/null 2>&1; then note "gh is required to verify the approval record and CI results"; else
    pr=$(gh api "repos/$REPO/pulls/$PRN" 2>/dev/null || echo "")
    if ! printf '%s' "$pr" | jq -e 'type == "object" and (.head.sha | type == "string")' >/dev/null 2>&1; then
      note "pull request #$PRN could not be read from $REPO"
    else
      ok_open=$(printf '%s' "$pr" | jq -r --arg s "$RSHA" '(.state == "open") and (.merged != true) and (.base.ref == "main") and (.head.sha == $s)')
      ok_merged=$(printf '%s' "$pr" | jq -r --arg s "$RSHA" '(.merged == true) and (.base.ref == "main") and (.merge_commit_sha == $s)')
      { [ "$ok_open" = "true" ] || [ "$ok_merged" = "true" ]; } || note "pull request #$PRN is not (open, base main, head $RSHA) nor (merged into main as $RSHA)"
    fi
    comment=$(gh api "repos/$REPO/issues/comments/$ACID" 2>/dev/null || echo "")
    if ! printf '%s' "$comment" | jq -e 'type == "object" and (.user.login | type == "string")' >/dev/null 2>&1; then
      note "approval comment $ACID could not be read from $REPO"
    else
      printf '%s' "$comment" | jq -e --arg p "/issues/$PRN" '(.issue_url // "") | endswith($p)' >/dev/null 2>&1 || note "approval comment $ACID does not belong to pull request #$PRN"
      login=$(printf '%s' "$comment" | jq -r '.user.login')
      echo "APPROVAL_IDENTITY: login=$login pr=$PRN sha=$RSHA" >&2
      printf '%s' "$comment" | jq -e '.user.type == "User"' >/dev/null 2>&1 || note "approval comment author $login is not a human User account"
      perm=$(gh api "repos/$REPO/collaborators/$login/permission" --jq .permission 2>/dev/null || echo "")
      [ "$perm" = "admin" ] || note "approval comment author $login does not hold admin permission on $REPO (got '${perm:-none}')"
      # Only prose lines count: fenced code blocks and HTML comments are removed first, so a quoted template cannot approve.
      body=$(printf '%s' "$comment" | jq -r '.body // ""' | tr -d '\r' | awk 'BEGIN{c=0;fm="";fl=0;depth=0}
  { line=$0 }
  fl { t=line; sub(/^[ \t]*/,"",t); m=substr(t,1,1); n=0; while (substr(t,n+1,1)==m) n++; if (m==fm && n>=fl && t ~ /^(```+|~~~+)[ \t]*$/) { fl=0; fm="" } ; next }
  { t=line; sub(/^[ \t]*/,"",t); m=substr(t,1,1); if ((m=="`" || m=="~")) { n=0; while (substr(t,n+1,1)==m) n++; if (n>=3) { fm=m; fl=n; next } } }
  { low=tolower(line); o=gsub(/<(pre|details|code|blockquote|samp|textarea|kbd|script|style)([ \t>]|$)/,"&",low); cl=gsub(/<\/(pre|details|code|blockquote|samp|textarea|kbd|script|style)>/,"&",low);
    if (depth>0 || o>0) { depth += o - cl; if (depth<0) depth=0; next } }
  { while (1) { if (c) { i=index(line,"-->"); if (i==0) { line=""; break } line=substr(line,i+3); c=0 } else { i=index(line,"<!--"); if (i==0) break; j=index(substr(line,i+4),"-->"); if (j==0) { line=substr(line,1,i-1); c=1; break } line=substr(line,1,i-1) substr(line,i+4+j+2) } } print line }' )
      printf '%s\n' "$body" | grep -Fxq "RELEASE-APPROVE $RSHA" || note "approval comment lacks the exact line 'RELEASE-APPROVE $RSHA'"
      printf '%s\n' "$body" | grep -Fxq "CONTACT-MONITORING-VERIFIED" || note "approval comment lacks 'CONTACT-MONITORING-VERIFIED'"
      if [ "$MODE" = "release" ]; then
        printf '%s\n' "$body" | grep -Fxq "FORGE-COLD-INSTALL-VERIFIED" || note "approval comment lacks 'FORGE-COLD-INSTALL-VERIFIED'"
      fi
    fi
    if [ "$MODE" = "release" ]; then
      runs=$(gh api "repos/$REPO/actions/runs?head_sha=$RSHA&per_page=100" 2>/dev/null || echo "")
      if ! printf '%s' "$runs" | jq -e '.workflow_runs | type == "array"' >/dev/null 2>&1; then note "CI runs for $RSHA could not be read"; else
        printf '%s' "$runs" | jq -e '(.total_count // 0) <= 100' >/dev/null 2>&1 || note "more than 100 workflow runs exist for $RSHA: cannot be evaluated completely"
        for wf in "${REQUIRED_WORKFLOWS[@]}"; do
          printf '%s' "$runs" | jq -e --arg n "$wf" --arg s "$RSHA" '[.workflow_runs[] | select(.name == $n and .head_sha == $s and .status == "completed" and .conclusion == "success")] | length > 0' >/dev/null 2>&1 \
            || note "no successful run of '$wf' for $RSHA"
          printf '%s' "$runs" | jq -e --arg n "$wf" --arg s "$RSHA" '[.workflow_runs[] | select(.name == $n and .head_sha == $s and (.status != "completed" or (.conclusion | IN("success","skipped","neutral") | not)))] | length == 0' >/dev/null 2>&1 \
            || note "a run of '$wf' for $RSHA is unfinished or did not succeed"
        done
      fi
    fi
  fi
fi

# The audit decision file is NOT evidence. If one is supplied it must be readable and read exactly ACCEPT.
if [ -n "$AUDIT" ]; then
  if [ ! -f "$AUDIT" ]; then note "--audit-decision file not found"; else
    decision=$(cat "$AUDIT")
    [ "$decision" = "ACCEPT" ] || note "audit decision is '$decision': only ACCEPT is acceptable (and it is not release evidence by itself)"
  fi
fi

if [ "$fail" -ne 0 ]; then
  echo "RELEASE_MODE_RESULT=FAIL" >&2
  exit 1
fi
echo "RELEASE_MODE_RESULT=PASS"
