#!/usr/bin/env bash
# verify_release_mode.sh - fail-closed gate for RELEASE, Marketplace submission and public trust publication.
#
# Usage: verify_release_mode.sh --mode release|publication|engineering [--audit-decision <file>]
#   The mode is MANDATORY. A missing or unknown mode exits 2: it can never silently select the permissive mode.
#   release      : every contact (support, security, disclosure) must be a real address with a complete owner verification
#                  entry in docs/CONTACTS_VERIFIED.json (a missing or empty artifact blocks); the "contact channel being set up"
#                  state is REJECTED; an audit decision file is required and must be exactly ACCEPT (CONDITIONAL_ACCEPT does not
#                  authorise release).
#   publication  : public trust-centre / Pages publication: the contact checks of release mode, without the audit decision.
#   engineering  : legitimate unpublished development. Always prints ENGINEERING_MODE_ONLY and is never release acceptance.
# FT_RELEASE_APP_ROOT overrides the app root (used by the self-test only).
set -euo pipefail

MODE=""; AUDIT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --mode) MODE="${2:-}"; shift 2 ;;
    --audit-decision) AUDIT="${2:-}"; shift 2 ;;
    *) echo "RELEASE_MODE_ERROR: unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$MODE" in
  release|publication|engineering) ;;
  *) echo "RELEASE_MODE_ERROR: --mode release|publication|engineering is required (got '${MODE}'); no default mode exists" >&2; exit 2 ;;
esac
command -v jq >/dev/null 2>&1 || { echo "MISSING_REQUIRED_TOOL: jq" >&2; exit 127; }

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
  status=$(jq -r '.status // ""' "$CONTACTS" 2>/dev/null || echo "")
  [ "$status" = "$PENDING" ] && note "contacts are in the pending state (\"$PENDING\"): unverified"
  for k in support_email security_email disclosure_email; do
    v=$(jq -r --arg k "$k" 'if has($k) and .[$k] != null then .[$k] else "" end' "$CONTACTS" 2>/dev/null || echo "")
    if [ -z "$v" ]; then note "$k is null or missing"; continue; fi
    if [ -s "$ALLOWLIST" ] && ! jq -e --arg a "$v" '
        ((.verified_contacts // []) | if type == "array" then . else [] end)
        | any(.[]; (.address | type) == "string" and ((.address | ascii_downcase) == ($a | ascii_downcase))
            and ([.verified_by, .verified_at, .inbound_test, .outbound_test, .evidence_ref]
                 | all(type == "string" and (gsub("\\s"; "") | length) > 0)))' "$ALLOWLIST" >/dev/null 2>&1; then
      note "$k ($v) has no complete verification entry"
    fi
  done
fi

if [ "$MODE" = "publication" ]; then :
elif [ -z "$AUDIT" ] || [ ! -f "$AUDIT" ]; then
  note "audit decision file required in release mode (--audit-decision) and not found"
else
  decision=$(tr -d '[:space:]' < "$AUDIT")
  [ "$decision" = "ACCEPT" ] || note "audit decision is '$decision': only ACCEPT authorises release (CONDITIONAL_ACCEPT does not)"
fi

if [ "$fail" -ne 0 ]; then
  echo "RELEASE_MODE_RESULT=FAIL" >&2
  exit 1
fi
echo "RELEASE_MODE_RESULT=PASS"
