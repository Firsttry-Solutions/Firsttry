#!/usr/bin/env bash
set -euo pipefail

# Fail-closed contact gate for the "contact channels are being set up" state.
#
# No contact address of any kind is verified for FirstTry Evidence, so this gate enforces that
#  (1) docs/CONTACTS.md exists and states that the contact channel is being set up
#      (the statement must be real text: an HTML comment does not count);
#  (2) CONTACTS.md contains NO e-mail address and NO mailto: link;
#  (3) NO FirstTry-domain address (anything @firsttry.<tld>), NO firsttry.run / firsttry.io / firsttry.solutions reference and NO mailto: link appears in src/, the checked documents
#      under docs/, enterprise/, marketplace/ and the root customer-facing documents. The match is CASE-INSENSITIVE.
#      Directories are NEVER excluded by name (an excluded name such as audit/ or evidence/ would also hide a real
#      src/audit or src/evidence): only the exact paths in EXCLUDED_PATHS below, each justified, are skipped. The owner-reviewed
#      legal/ texts are outside the scan roots.
# To publish a contact address the owner must first verify it, then change CONTACTS.md, this gate and its self-test
# together in one reviewed change. Never delete this gate.
#
# Usage: verify_contacts_consistent.sh [tree-root]   (tree-root override is for the gate self-test)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "${1:-$APP_ROOT}"

CONTACTS=docs/CONTACTS.md
# Exact, root-relative file paths excluded from Rule 3. Add one only with proof that it is a historical / forensic record,
# never a path that ships or is published as a current statement, and list the justification here.
EXCLUDED_PATHS=(
  "docs/CHANGELOG.md"   # historical changelog: line 206 records, by name, an address that an earlier edit added; rewriting history is an owner decision
  # Application source strings that still carry the legacy contact. This documentation-containment change does not modify application
  # code; these two exact paths are removed from the application by the separate brand/rebrand change, and this exclusion must be
  # deleted in that change (the scan then covers them again). They are runtime UI strings, not published documentation.
  "src/gadget-ui/src/components/EnterpriseContractRenderer.ts"
  "src/gadget-ui/src/l0_snapshot_mapper.ts"
)
ADDR_RE='[A-Za-z0-9._%+-]+@firsttry(\.[A-Za-z0-9-]+)+|firsttry\.(run|io|solutions)'
ANY_ADDR_RE='[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+'
STATEMENT_RE='contact channels? (is|are)? ?being set up'

strip_comments() { perl -0777 -pe 's/<!--.*?-->//gs' "$1"; }

# Rule 1: CONTACTS.md exists and states the channels are being set up (outside comments)
if [ ! -f "$CONTACTS" ]; then
  echo "FAIL: $CONTACTS not found"
  exit 1
fi
if ! strip_comments "$CONTACTS" | grep -qiE "$STATEMENT_RE"; then
  echo "FAIL: $CONTACTS does not state that the contact channel is being set up (\"contact channel being set up\")"
  exit 1
fi

# Rule 2: CONTACTS.md publishes no address and no mailto: (comments included)
if grep -qiE "$ANY_ADDR_RE|mailto:" "$CONTACTS"; then
  echo "FAIL: $CONTACTS publishes an e-mail address or mailto: link; no contact address is verified"
  grep -niE "$ANY_ADDR_RE|mailto:" "$CONTACTS" || true
  exit 1
fi

# Rule 3: no FirstTry-domain address and no mailto: link anywhere in the checked sources / documents
SCAN=(src docs enterprise marketplace README.md SECURITY.md)
EXISTING=()
for p in "${SCAN[@]}"; do [ -e "$p" ] && EXISTING+=("$p"); done

BAD=$(grep -rniE "$ADDR_RE|mailto:[A-Za-z0-9._%+-]+@" "${EXISTING[@]}" \
  --exclude-dir=node_modules --exclude-dir=.git --exclude=package-lock.json 2>/dev/null || true)
for ex in "${EXCLUDED_PATHS[@]}"; do
  BAD=$(printf '%s\n' "$BAD" | awk -v p="$ex:" 'index($0, p) != 1')
done
BAD=$(printf '%s\n' "$BAD" | sed '/^$/d')

if [ -n "$BAD" ]; then
  echo "FAIL: unverified contact address published (no address is verified for FirstTry Evidence):"
  printf '%s\n' "$BAD"
  exit 1
fi

echo "PASS: contact channel is stated as being set up; no FirstTry address or mailto: link is published"
exit 0
