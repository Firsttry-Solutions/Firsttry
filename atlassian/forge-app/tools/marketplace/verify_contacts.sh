#!/usr/bin/env bash
# verify_contacts.sh
# Verify CONTACTS.json is in a valid, truthful state (fail-closed). Two states pass:
#   (a) every address is a well-formed e-mail AND appears in the owner-verified allowlist docs/CONTACTS_VERIFIED.json
#       with a complete verification entry (verified_by, verified_at, inbound_test, outbound_test, evidence_ref);
#   (b) the approved temporary state: "status" is exactly "contact channel being set up" and the address fields are JSON null
#       (no address is verified, none is published).
# Anything else fails: an empty/missing field, a placeholder, a malformed address, an address that is not in the allowlist
# (an unverified or fabricated address), or a null address without the approved status.
# Usage: verify_contacts.sh [evidence-dir] [app-root]   (app-root override is for the self-test: the allowlist is read from
#        <app-root>/../../docs/CONTACTS_VERIFIED.json)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${2:-${SCRIPT_DIR}/../..}" && pwd)"
APPROVED_STATE="contact channel being set up"

# Evidence directory
E="${1:-/tmp/ft_marketplace_phase3_5_latest}"
if [[ ! -d "$E" ]]; then
  E="/tmp/ft_marketplace_phase3_5_latest"
fi
E=$(readlink -f "$E" 2>/dev/null || echo "$E")

CONTACTS_FILE="$REPO_ROOT/docs/trust/CONTACTS.json"
ALLOWLIST_FILE="$REPO_ROOT/../../docs/CONTACTS_VERIFIED.json"
OUTPUT="$E/02_contacts/contacts.json"
VERDICT="$E/02_contacts/VERDICT.txt"

echo "[CONTACTS] Verifying contact information..."

if [[ ! -f "$CONTACTS_FILE" ]]; then
  echo "FAIL" > "$VERDICT"
  echo ""
  echo "❌ FAIL: CONTACTS.json not found"
  echo ""
  echo "Remediation:"
  echo "  Create docs/trust/CONTACTS.json in the approved state (no address is verified):"
  echo '  {'
  echo '    "status": "contact channel being set up",'
  echo '    "support_email": null,'
  echo '    "security_email": null,'
  echo '    "privacy_email": null,'
  echo '    "disclosure_email": null'
  echo '  }'
  echo "  An address may replace null only after the owner has verified it and added it to docs/CONTACTS_VERIFIED.json."
  exit 1
fi

# Read contacts. A JSON null is kept distinct from an empty string and from a missing key.
STATUS=$(jq -r 'if (.status | type) == "string" then .status else "" end' "$CONTACTS_FILE")
contact_value() {
  jq -r --arg k "$1" 'if has($k) then (if .[$k] == null then "__NULL__" else (.[$k] | tostring) end) else "__MISSING__" end' "$CONTACTS_FILE"
}

# Email regex: ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$
EMAIL_REGEX='^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'

# An address is verified only if the allowlist carries a complete entry for it (case-insensitive match) on a non-denylisted domain.
is_verified_address() {
  [[ -f "$ALLOWLIST_FILE" ]] || return 1
  jq -e --arg a "$1" '
    ((.verified_contacts // []) | if type == "array" then . else [] end)
    | any(.[];
        (.address | type) == "string" and ((.address | ascii_downcase) == ($a | ascii_downcase))
        and (.address | test("@firsttry\\.(run|solutions|io|app|dev|com)$"; "i") | not)
        and ([.verified_by, .verified_at, .inbound_test, .outbound_test, .evidence_ref]
             | all(type == "string" and (gsub("\\s"; "") | length) > 0))
        and (.verified_at | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}$")))' "$ALLOWLIST_FILE" >/dev/null 2>&1
}

FAILURES=()
SUMMARY=()

# Check each email
for KEY in support_email security_email privacy_email disclosure_email; do
  VALUE=$(contact_value "$KEY")

  if [[ "$VALUE" == "__NULL__" ]]; then
    if [[ "$STATUS" == "$APPROVED_STATE" ]]; then
      SUMMARY+=("$KEY: $APPROVED_STATE (no verified address)")
    else
      FAILURES+=("$KEY is null but status is not exactly \"$APPROVED_STATE\"")
    fi
  elif [[ "$VALUE" == "__MISSING__" || -z "$VALUE" ]]; then
    FAILURES+=("$KEY is empty")
  elif [[ "$VALUE" =~ (example\.com|TODO|TBD|FIXME) ]]; then
    FAILURES+=("$KEY contains placeholder: $VALUE")
  elif [[ ! "$VALUE" =~ $EMAIL_REGEX ]]; then
    FAILURES+=("$KEY has invalid format: $VALUE")
  elif ! is_verified_address "$VALUE"; then
    FAILURES+=("$KEY is not a verified address (no complete entry in docs/CONTACTS_VERIFIED.json): $VALUE")
  else
    SUMMARY+=("$KEY: $VALUE (verified)")
  fi
done

# Copy contacts to evidence
cp "$CONTACTS_FILE" "$OUTPUT"

if [[ ${#FAILURES[@]} -gt 0 ]]; then
  echo "FAIL" > "$VERDICT"
  echo ""
  echo "❌ FAIL: Contact validation errors"
  echo ""
  for failure in "${FAILURES[@]}"; do
    echo "  - $failure"
  done
  echo ""
  echo "Remediation:"
  echo "  An address may be set only after the owner has verified it and added a complete entry to docs/CONTACTS_VERIFIED.json."
  echo "  Until then keep the approved state: status \"$APPROVED_STATE\" and null address fields."
  echo "  Remove placeholders (example.com, TODO, TBD)."
  exit 1
fi

echo "PASS" > "$VERDICT"
echo ""
echo "✅ PASS: contacts are verified or in the approved \"$APPROVED_STATE\" state"
for line in "${SUMMARY[@]}"; do
  echo "  - $line"
done
exit 0
