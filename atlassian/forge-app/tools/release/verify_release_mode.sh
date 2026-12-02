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
# FT_RELEASE_APP_ROOT overrides the app root; it is honoured ONLY together with FT_RELEASE_SELFTEST=1 (self-test hook).
set -euo pipefail

MODE=""; AUDIT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --mode) [ -z "$MODE" ] || { echo "RELEASE_MODE_ERROR: --mode given more than once" >&2; exit 2; }; MODE="${2:-}"; shift 2 ;;
    --audit-decision) [ -z "$AUDIT" ] || { echo "RELEASE_MODE_ERROR: --audit-decision given more than once" >&2; exit 2; }; AUDIT="${2:-}"; shift 2 ;;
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

if [ "$MODE" = "publication" ]; then :
elif [ -z "$AUDIT" ] || [ ! -f "$AUDIT" ]; then
  note "audit decision file required in release mode (--audit-decision) and not found"
else
  decision=$(cat "$AUDIT")   # command substitution drops trailing newlines only; any other whitespace or case change fails
  [ "$decision" = "ACCEPT" ] || note "audit decision is '$decision': only ACCEPT authorises release (CONDITIONAL_ACCEPT does not)"
fi

if [ "$fail" -ne 0 ]; then
  echo "RELEASE_MODE_RESULT=FAIL" >&2
  exit 1
fi
echo "RELEASE_MODE_RESULT=PASS"
