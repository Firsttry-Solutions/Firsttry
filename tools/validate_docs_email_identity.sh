#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
REQ="contact.us@opsiq.solutions"

# Validator: enforce contact.us@opsiq.solutions (provisional common contact, owner decision
# 2026-12-11) as the sole non-example email in the PUBLISHED docs.
# Scope: the markdown files named in docs/public-docs-allowlist.json (the only docs/ files that
# the Pages workflow publishes). Engineering records under docs/ and repository root files are not
# live user-facing documents and are not checked here.

PUBLISHED="$(node -e "
const m=JSON.parse(require('fs').readFileSync('docs/public-docs-allowlist.json','utf8'));
m.publish.filter(f=>f.endsWith('.md')).forEach(f=>console.log('docs/'+f));
")"
DOC_FILES="$(printf '%s\n' "$PUBLISHED" | sort -u | grep -v '^$')"

if [ -z "$DOC_FILES" ]; then
  echo "PASS DOC EMAIL IDENTITY: no live docs to check"
  exit 0
fi

# Find all emails in live docs
hits=$(printf "%s\n" "$DOC_FILES" | xargs -r grep -nE "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}" 2>/dev/null || true)

# Extract unique emails
emails=$(echo "$hits" | grep -oE "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}" | sort | uniq || true)

if [ -z "$emails" ]; then
  echo "PASS DOC EMAIL IDENTITY: no emails found"
  exit 0
fi

# Allow only:
# - canonical contact@firsttry.run
# - *.example.com (test placeholders)
bad=$(echo "$emails" | grep -vE "^${REQ}$" | grep -vE "example\.com$" || true)

if [ -n "$bad" ]; then
  echo "FAIL DOC EMAIL IDENTITY: forbidden emails in live docs"
  echo ""
  echo "Non-canonical emails found:"
  echo "$bad"
  echo ""
  echo "Files:"
  echo "$hits" | grep -E "$(echo "$bad" | paste -sd'|' -)" || true
  exit 1
fi

echo "PASS DOC EMAIL IDENTITY"
