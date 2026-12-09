#!/usr/bin/env bash
# verify_live_pages.sh - READ-ONLY post-publication read-back (curl GET only; writes nothing outside a temp dir).
# Checks, for each page corrected by dev/r77-pubdocs: corrected strings present, old overclaims absent, internal links resolve,
# css/js assets return 200 and match the built site by sha256, and each corrected page is byte-identical to the built page.
# Usage: tools/verify_live_pages.sh [--base URL] [--built DIR]
#   --base  default https://firsttry-solutions.github.io/Firsttry   (no trailing slash)
#   --built default <repo>/site (the committed, generated site/ to compare against)
# Exit 0 only if every check passes.
set -uo pipefail
BASE="https://firsttry-solutions.github.io/Firsttry"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILT="$ROOT/site"
while [ $# -gt 0 ]; do case "$1" in --base) BASE="${2%/}"; shift;; --built) BUILT="$2"; shift;; *) echo "usage: $0 [--base URL] [--built DIR]" >&2; exit 2;; esac; shift; done
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FAIL=0; PASS=0
ok(){ PASS=$((PASS+1)); }
bad(){ FAIL=$((FAIL+1)); echo "FAIL: $*"; }
fetch(){ curl -sS -m 30 -L -o "$2" -w '%{http_code}' "$1" 2>/dev/null || echo 000; }
text(){ sed -e 's/<script[^>]*>.*<\/script>//g' -e 's/<[^>]*>/ /g' -e 's/&#39;/'"'"'/g; s/&quot;/"/g; s/&amp;/\&/g; s/&lt;/</g; s/&gt;/>/g; s/&nbsp;/ /g' "$1" | tr -s ' \n\t' ' '; }
sha(){ sha256sum "$1" | cut -d' ' -f1; }

# page | required string (;; separated) | forbidden string (;; separated)
OLD1="delete all stored evidence"
OLD2="Tamper-evident SHA-256"
PAGES=(
"trust/uninstall-deletion.html|Correction notice (2026-12-09);;does not remove every record the app stores;;does not issue a signed deletion receipt|A Jira administrator can delete all evidence that the app has stored:"
"privacy/index.html|In release 3.0.0 a Jira administrator can use the in-app delete tool;;does not remove every record the app stores|A Jira administrator can review and delete all stored evidence in the app;;$OLD2"
"dpa/index.html|can use the in-app delete tool at any time;;does not issue a signed deletion receipt|$OLD1;;$OLD2"
"security/index.html|use the in-app delete tool to remove the stored evidence snapshots|$OLD1;;tamper-evident SHA-256"
"trust/data-flow.html|use the in-app delete tool to remove the stored evidence snapshots|$OLD1;;Tamper-evident SHA-256"
"trust/data-classification-pii.html|use the in-app delete tool|$OLD1;;review and delete"
"trust/customer-responsibilities.html|use the in-app delete tool to remove the stored evidence snapshots|$OLD1"
"trust/getting-started.html|use the in-app delete tool at any time|$OLD1"
"trust/ledger-crypto-spec.html|release 3.0.0 is a SHA-256 content digest;;not tamper-evidence and not a signature|append-only, tamper-evident"
"trust/claims-register.html|C026;;C027|"
"procurement/security-questionnaire.html|In part. In release 3.0.0|A: Yes. A Jira administrator can delete all"
"procurement/control-mapping-matrix.html|bounded; see Uninstall and Deletion|Tamper-evident hash chain"
"procurement/enterprise-pack-index.html|In-app delete tool (bounded)|Tamper-evident hash chain"
"operations/logging-monitoring.html|SHA-256 hash chain (content digests stored by the app|tamper-evident SHA-256 hash chain"
"raw/trust/UNINSTALL_DELETION.md|Correction notice (2026-12-09)|A Jira administrator can delete all evidence that the app has stored:"
"raw/trust/PRIVACY_POLICY.md|In release 3.0.0 a Jira administrator can use the in-app delete tool|A Jira administrator can review and delete all stored evidence in the app"
)
ASSET_LIST=""
for row in "${PAGES[@]}"; do
  IFS='|' read -r page req forb <<<"$row"
  f="$T/page.$(echo "$page" | tr '/' '_')"
  code=$(fetch "$BASE/$page" "$f")
  if [ "$code" != 200 ]; then bad "$page HTTP $code"; continue; fi
  ok
  txt="$T/txt"; text "$f" > "$txt"
  IFS=$'\n' read -r -d '' -a R < <(printf '%s' "$req" | sed 's/;;/\n/g'; printf '\0')
  for s in "${R[@]}"; do [ -z "$s" ] && continue; grep -qiF -- "$s" "$txt" && ok || bad "$page missing corrected text: $s"; done
  IFS=$'\n' read -r -d '' -a F < <(printf '%s' "$forb" | sed 's/;;/\n/g'; printf '\0')
  for s in "${F[@]}"; do [ -z "$s" ] && continue; grep -qiF -- "$s" "$txt" && bad "$page still contains old overclaim: $s" || ok; done
  if [ -f "$BUILT/$page" ]; then [ "$(sha "$f")" = "$(sha "$BUILT/$page")" ] && ok || bad "$page differs from built site (sha256)"; else bad "$page not in built site $BUILT"; fi
  case "$page" in *.html)
    # internal links and assets
    grep -o -E '(href|src)="[^"#]+"' "$f" | sed -E 's/^(href|src)="//; s/"$//' | grep -v -E '^(https?:|mailto:|javascript:|data:)' | sort -u | while read -r l; do
      case "$l" in /*) u="${BASE%/*}$l";; *) u="$BASE/$(dirname "$page")/$l";; esac
      echo "$l|$u"; done >> "$T/links.txt";;
  esac
done
sort -u "$T/links.txt" 2>/dev/null | while IFS='|' read -r l u; do
  # normalise ../ segments
  n=$(python3 -I -c "import sys,posixpath,urllib.parse as p;x=p.urlsplit(sys.argv[1]);print(x.scheme+'://'+x.netloc+posixpath.normpath(x.path)+('/' if x.path.endswith('/') else ''))" "$u")
  echo "$l|$n"; done > "$T/links.n"
while IFS='|' read -r l u; do
  g="$T/lnk"; code=$(fetch "$u" "$g")
  if [ "$code" = 200 ]; then ok; else bad "internal link $l -> $u HTTP $code"; fi
  case "$u" in *.css|*.js|*.json)
    rel="${u#$BASE/}"; if [ -f "$BUILT/$rel" ]; then [ "$(sha "$g")" = "$(sha "$BUILT/$rel")" ] && ok || bad "asset $rel sha256 differs from built site"; fi;; esac
done < "$T/links.n"
echo "RESULT: pass=$PASS fail=$FAIL base=$BASE built=$BUILT"
[ "$FAIL" -eq 0 ]
