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
)
PROVISIONAL="contact.us@opsiq.solutions"   # the only address permitted anywhere; provisional, pending owner verification
ADDR_RE='[A-Za-z0-9._%+-]+@firsttry(\.[A-Za-z0-9-]+)+|firsttry\.(run|io|solutions)|contactus@opsiq|no-reply@opsiq'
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

# Rule 2: CONTACTS.md contains no address other than the provisional one, no mailto:, and labels it provisional
OTHER=$(grep -oiE "$ANY_ADDR_RE" "$CONTACTS" | grep -viFx "$PROVISIONAL" || true)
if [ -n "$OTHER" ] || grep -qi "mailto:" "$CONTACTS"; then
  echo "FAIL: $CONTACTS publishes an address other than the provisional $PROVISIONAL, or a mailto: link"
  exit 1
fi
if grep -qiE "$ANY_ADDR_RE" "$CONTACTS" && ! strip_comments "$CONTACTS" | grep -qi "provisional"; then
  echo "FAIL: $CONTACTS lists an address without labelling it provisional"
  exit 1
fi

# Rule 3: no FirstTry-domain address and no mailto: link anywhere in the checked sources / documents
SCAN=(src docs enterprise marketplace README.md SECURITY.md)
EXISTING=()
for p in "${SCAN[@]}"; do [ -e "$p" ] && EXISTING+=("$p"); done

# Remove every occurrence of the provisional address (with or without mailto:) before testing, so only OTHER addresses remain.
SCRUB_RE="(mailto:)?$(printf '%s' "$PROVISIONAL" | sed 's/\./\\./g')"
BAD=$(grep -rniE "$ADDR_RE|mailto:[A-Za-z0-9._%+-]+@" "${EXISTING[@]}" \
  --exclude-dir=node_modules --exclude-dir=.git --exclude=package-lock.json 2>/dev/null \
  | while IFS= read -r line; do
      rest=$(printf '%s' "$line" | sed -E "s/$SCRUB_RE//Ig")
      if printf '%s' "$rest" | grep -qiE "$ADDR_RE|mailto:[A-Za-z0-9._%+-]+@"; then printf '%s\n' "$line"; fi
    done || true)
for ex in "${EXCLUDED_PATHS[@]}"; do
  BAD=$(printf '%s\n' "$BAD" | awk -v p="$ex:" 'index($0, p) != 1')
done
BAD=$(printf '%s\n' "$BAD" | sed '/^$/d')

if [ -n "$BAD" ]; then
  echo "FAIL: unverified contact address published (no address is verified for FirstTry Evidence):"
  printf '%s\n' "$BAD"
  exit 1
fi

echo "PASS: contact channel is stated as being set up; only the provisional address is present"
exit 0
