#!/usr/bin/env bash
# tests/pages_publication/run.sh - tests + mutation self-tests for the single documentation publication.
# Every "expect_fail" case feeds a BAD input to the real gate/build in a throw-away fixture tree and asserts that it is
# rejected; the matching "expect_pass" case proves the same fixture passes without the mutation.
# Usage: bash tests/pages_publication/run.sh   (from anywhere; needs node, bash, python3)
set -uo pipefail
export LC_ALL=C TZ=UTC
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS=0; FAILN=0

ok()   { PASS=$((PASS+1)); echo "  ok   - $1"; }
bad()  { FAILN=$((FAILN+1)); echo "  FAIL - $1"; }
expect_pass() { local d="$1"; shift; if "$@" >"$WORK/out.txt" 2>&1; then ok "$d"; else bad "$d (expected PASS)"; tail -8 "$WORK/out.txt"; fi; }
# expect_fail DESC PATTERN CMD...   -> must exit non-zero AND mention PATTERN
expect_fail() { local d="$1" pat="$2"; shift 2; if "$@" >"$WORK/out.txt" 2>&1; then bad "$d (expected FAIL but passed)"; else
  if grep -qE "$pat" "$WORK/out.txt"; then ok "$d"; else bad "$d (failed, but without /$pat/)"; tail -8 "$WORK/out.txt"; fi; fi; }

# ---- fixture: the minimum tree the build needs (authoritative source, builder, gates, committed site/, allowlist)
make_fixture() {
  local f="$1"; mkdir -p "$f/tools" "$f/atlassian/forge-app" "$f/docs"
  cp "$ROOT/tools/build_pages.sh" "$f/tools/"
  cp -a "$ROOT/atlassian/forge-app/docs" "$f/atlassian/forge-app/docs"
  mkdir -p "$f/atlassian/forge-app/tools"
  for x in build_pages_site.mjs build_trust_portal.mjs pages_pack_manifest.json verify_pages_site_artifact.sh verify_publication.mjs verify_claims_denylist.mjs claims_denylist.json email_allowlist.txt; do
    cp "$ROOT/atlassian/forge-app/tools/$x" "$f/atlassian/forge-app/tools/"; done
  cp -a "$ROOT/atlassian/forge-app/tools/vendor" "$f/atlassian/forge-app/tools/vendor"
  cp "$ROOT/docs/CONTACTS_VERIFIED.json" "$f/docs/"
  cp -a "$ROOT/site" "$f/site"
}
BASE="$WORK/base"; make_fixture "$BASE"
fresh() { rm -rf "$WORK/fx"; cp -a "$BASE" "$WORK/fx"; echo "$WORK/fx"; }
append() { printf '\n%s\n' "$2" >> "$1"; }

echo "== 0. baseline: the real repository is clean"
expect_pass "real repo: build + gates + byte-equality of site/" bash "$ROOT/tools/build_pages.sh" --check
expect_pass "fixture baseline passes" bash "$BASE/tools/build_pages.sh" --check
bash "$ROOT/tools/build_pages.sh" --out "$WORK/o1" >/dev/null 2>&1; bash "$ROOT/tools/build_pages.sh" --out "$WORK/o2" >/dev/null 2>&1
expect_pass "build is deterministic (two builds byte-identical)" diff -r "$WORK/o1" "$WORK/o2"

echo "== 1. expired-domain contacts cannot be regenerated from a template / contacts source"
F=$(fresh); python3 - "$F/atlassian/forge-app/docs/trust/CONTACTS.json" <<'PY'
import json,sys; p=sys.argv[1]; d=json.load(open(p)); d['support_email']='contact@firsttry.run'; json.dump(d,open(p,'w'))
PY
expect_fail "CONTACTS.json carrying contact@firsttry.run -> build fails" "DENYLISTED_ADDRESS|SOURCE_UNVERIFIED_CONTACT" bash "$F/tools/build_pages.sh" --out "$WORK/o"
F=$(fresh); append "$F/atlassian/forge-app/docs/trust/SECURITY_CONTACT.md" "Report to security@firsttry.solutions"
expect_fail "trust doc template with @firsttry.solutions -> build fails" "DENYLISTED_ADDRESS" bash "$F/tools/build_pages.sh" --out "$WORK/o"
F=$(fresh); append "$F/atlassian/forge-app/docs/operations/SLA.md" "See firsttry.io for details"
expect_fail "bare reference to firsttry.io -> build fails" "DENYLISTED_DOMAIN" bash "$F/tools/build_pages.sh" --out "$WORK/o"
F=$(fresh); echo "contact@firsttry.run" >> "$F/atlassian/forge-app/tools/email_allowlist.txt"
expect_fail "legacy address added to tools/email_allowlist.txt without verification -> gate fails" "SOURCE_UNVERIFIED_CONTACT" bash "$F/tools/build_pages.sh" --out "$WORK/o"
# the python regenerator (VENDOR_FACTS.yml -> documents) refuses an unverified address
mkdir -p "$WORK/nb/tools" "$WORK/nb/docs"; cp "$ROOT/tools/normalize_branding.py" "$WORK/nb/tools/"; cp "$ROOT/docs/CONTACTS_VERIFIED.json" "$WORK/nb/docs/"
printf 'product_name: "P"\nvendor_name: "V"\noperator_name: "O"\ncontact_email: "contact@firsttry.run"\n' > "$WORK/nb/docs/VENDOR_FACTS.yml"
if python3 -c "import yaml" 2>/dev/null; then
  expect_fail "tools/normalize_branding.py refuses to regenerate an unverified contact" "not in docs/CONTACTS_VERIFIED.json" python3 "$WORK/nb/tools/normalize_branding.py"
else echo "  skip - PyYAML not installed (normalize_branding guard)"; fi
# obsolete gates no longer REQUIRE the legacy address
mkdir -p "$WORK/vg/tools" "$WORK/vg/docs"; cp "$ROOT/tools/validate_docs_email_identity.sh" "$WORK/vg/tools/"; cp "$ROOT/docs/CONTACTS_VERIFIED.json" "$WORK/vg/docs/"; cp "$ROOT/docs/public-docs-allowlist.json" "$WORK/vg/docs/"
( cd "$WORK/vg" && git init -q . && echo "# Contacts: channel being set up" > docs/privacy.md && git add -A && git -c user.email=t@t -c user.name=t commit -qm x )
expect_pass "validate_docs_email_identity passes with NO legacy address present" bash -c "cd '$WORK/vg' && bash tools/validate_docs_email_identity.sh"
( cd "$WORK/vg" && echo "Mail contact@firsttry.run" >> docs/privacy.md && git add -A && git -c user.email=t@t -c user.name=t commit -qm y )
expect_fail "validate_docs_email_identity rejects the legacy address (formerly REQUIRED)" "FAIL DOC EMAIL IDENTITY" bash -c "cd '$WORK/vg' && bash tools/validate_docs_email_identity.sh"

echo "== 2. generated output equals the authoritative source"
F=$(fresh); echo "<!-- hand edit -->" >> "$F/site/index.html"
expect_fail "hand-tampered site/index.html -> byte-equality gate fails" "not byte-identical" bash "$F/tools/build_pages.sh" --check
F=$(fresh); echo "x" > "$F/site/extra.html"
expect_fail "extra hand-added file in site/ -> fails" "not byte-identical" bash "$F/tools/build_pages.sh" --check
F=$(fresh); rm "$F/site/trust/data-flow.html"
expect_fail "file deleted from site/ -> fails" "not byte-identical" bash "$F/tools/build_pages.sh" --check
F=$(fresh); append "$F/atlassian/forge-app/docs/operations/SLA.md" "Harmless new sentence."
expect_fail "source changed but site/ not regenerated -> fails" "not byte-identical" bash "$F/tools/build_pages.sh" --check
expect_pass "after regenerating site/ the same fixture passes" bash -c "bash '$F/tools/build_pages.sh' >/dev/null && bash '$F/tools/build_pages.sh' --check"

echo "== 3. competing workflows cannot overwrite the publication (static workflow lint)"
lint() { # $1 = workflows dir ; exactly one file may publish
  local d="$1" n; n=$(for f in "$d"/*; do grep -vE '^[[:space:]]*#' "$f" | grep -qE 'deploy-pages|upload-pages-artifact|pages:[[:space:]]*write|id-token:[[:space:]]*write' && echo "$f"; done | wc -l)
  [ "$n" -eq 1 ] || { echo "workflow lint: $n files publish (want exactly 1)"; return 1; }
  [ -n "$(grep -vE '^[[:space:]]*#' "$d"/deploy-pages.yml | grep -E 'deploy-pages')" ] || { echo "workflow lint: deploy-pages.yml is not the deployer"; return 1; }
  grep -qE '^[[:space:]]*group:[[:space:]]*"?pages"?[[:space:]]*$' "$d/deploy-pages.yml" || { echo "workflow lint: deploy-pages.yml concurrency group is not 'pages'"; return 1; }
  grep -qE 'cancel-in-progress:[[:space:]]*false' "$d/deploy-pages.yml" || { echo "workflow lint: cancel-in-progress must be false"; return 1; }
  grep -qE 'name:[[:space:]]*github-pages' "$d/deploy-pages.yml" || { echo "workflow lint: environment github-pages missing"; return 1; }
  grep -qE "if:[[:space:]]*github\.ref == 'refs/heads/main'" "$d/deploy-pages.yml" || { echo "workflow lint: deploy job lacks the main-branch guard"; return 1; }
  ! grep -q 'continue-on-error' "$d/deploy-pages.yml" "$d/pages-validate.yml" || { echo "workflow lint: continue-on-error is not allowed in publication workflows"; return 1; }
  grep -q 'enterprise_docs_gate.sh' "$ROOT/tools/pages_source_gates.sh" || { echo "workflow lint: enterprise_docs_gate not in the shared blocking gate list"; return 1; }
  ! grep -qE '^[[:space:]]*pull_request' "$d/deploy-pages.yml" || { echo "workflow lint: deployer must not run on pull_request"; return 1; }
  local f; for f in "$d"/*; do [ "$(basename "$f")" = deploy-pages.yml ] && continue
    if grep -qE '(pages|id-token|contents|actions|packages|pull-requests|issues|checks|deployments):[[:space:]]*write' "$f"; then
      grep -qE 'pages:[[:space:]]*write|id-token:[[:space:]]*write' "$f" && { echo "workflow lint: $(basename "$f") has pages/id-token write"; return 1; }
    fi; done
  return 0
}
expect_pass "exactly one workflow (deploy-pages.yml) publishes; concurrency/env/trigger shape correct" lint "$ROOT/.github/workflows"
rm -rf "$WORK/wf"; cp -a "$ROOT/.github/workflows" "$WORK/wf"
printf '      - uses: actions/deploy-pages@v4\n' >> "$WORK/wf/ci-core.yml"
expect_fail "MUTATION: deploy-pages added to a second workflow -> lint fails" "2 files publish|files publish" lint "$WORK/wf"
rm -rf "$WORK/wf"; cp -a "$ROOT/.github/workflows" "$WORK/wf"
sed -i 's/^  contents: read$/  contents: read\n  pages: write/' "$WORK/wf/pages-validate.yml"
expect_fail "MUTATION: pages: write granted to the validation workflow -> lint fails" "files publish" lint "$WORK/wf"
rm -rf "$WORK/wf"; cp -a "$ROOT/.github/workflows" "$WORK/wf"; sed -i 's/cancel-in-progress: false/cancel-in-progress: true/' "$WORK/wf/deploy-pages.yml"
expect_fail "MUTATION: deployer cancel-in-progress true -> lint fails" "cancel-in-progress" lint "$WORK/wf"
rm -rf "$WORK/wf"; cp -a "$ROOT/.github/workflows" "$WORK/wf"; cp "$ROOT/.github/workflows/deploy-pages.yml" "$WORK/wf/staticc.yml.disabled"
expect_fail "MUTATION: a disabled copy of a deployer is still caught" "files publish" lint "$WORK/wf"
rm -rf "$WORK/wf"; cp -a "$ROOT/.github/workflows" "$WORK/wf"; sed -i "/if: github.ref == 'refs\/heads\/main'/d" "$WORK/wf/deploy-pages.yml"
expect_fail "MUTATION: deploy job without the main-branch guard -> lint fails" "main-branch guard" lint "$WORK/wf"
rm -rf "$WORK/wf"; cp -a "$ROOT/.github/workflows" "$WORK/wf"; sed -i 's/^    steps:$/    continue-on-error: true\n    steps:/' "$WORK/wf/pages-validate.yml"
expect_fail "MUTATION: continue-on-error added to a publication workflow -> lint fails" "continue-on-error" lint "$WORK/wf"
expect_pass "enterprise_docs_gate.sh passes on the real tree (blocking gate)" bash -c "cd '$ROOT/atlassian/forge-app' && bash tools/enterprise_docs_gate.sh"
expect_pass "pages-validate.yml has no write permission at all" bash -c "! grep -q 'write' '$ROOT/.github/workflows/pages-validate.yml'"

echo "== 4. historical documentation preserved and unchanged by the build"
EXCL=(docs docs/audit_reports atlassian/forge-app/docs/ops FirstTry---Audit-Evidence-for-Jira/docs)
tree_hash() { ( cd "$1" && find "$2" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1 ); }
for d in "${EXCL[@]}"; do [ -d "$ROOT/$d" ] && [ -n "$(ls -A "$ROOT/$d")" ] && ok "excluded historical dir exists and is non-empty: $d" || bad "missing: $d"; done
declare -A H0; for d in "${EXCL[@]}"; do H0[$d]=$(tree_hash "$ROOT" "$d"); done
bash "$ROOT/tools/build_pages.sh" --out "$WORK/o3" >/dev/null 2>&1
for d in "${EXCL[@]}"; do [ "${H0[$d]}" = "$(tree_hash "$ROOT" "$d")" ] && ok "unchanged by build: $d" || bad "CHANGED by build: $d"; done
expect_pass "artifact contains no excluded historical content" bash -c "[ ! -e '$WORK/o3/ops' ] && [ ! -e '$WORK/o3/audit_reports' ] && [ ! -e '$WORK/o3/raw/ops' ] && ! grep -rl 'FT-OPS-000' '$WORK/o3' >/dev/null"
expect_pass "manifest documents a reason for every excluded source" node -e '
const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).publication; if(!m||m.authoritative_source!=="atlassian/forge-app/docs")process.exit(1);
for(const e of m.excluded_sources) if(!e.path||!e.reason||e.reason.length<20)process.exit(1);' "$ROOT/atlassian/forge-app/tools/pages_pack_manifest.json"
# mutation: a build that clobbers a historical dir is detected by the hash check
F=$(fresh); mkdir -p "$F/docs/audit_reports"; echo "historical" > "$F/docs/audit_reports/r.md"; HB=$(tree_hash "$F" docs/audit_reports)
FT_PAGES_OUT="$F/docs/audit_reports" node "$F/atlassian/forge-app/tools/build_pages_site.mjs" >/dev/null 2>&1
[ "$HB" != "$(tree_hash "$F" docs/audit_reports 2>/dev/null)" ] && ok "MUTATION: a build writing into a historical dir changes its hash (detectable)" || bad "mutation not detected"

echo "== 5. unverified replacement contacts are rejected"
F=$(fresh); append "$F/atlassian/forge-app/docs/trust/SECURITY_CONTACT.md" "Contact: contactus@opsiq.solutions"
expect_fail "contactus@opsiq.solutions without an allowlist entry -> rejected" "UNVERIFIED_CONTACT" bash "$F/tools/build_pages.sh" --out "$WORK/o"
F=$(fresh); append "$F/atlassian/forge-app/docs/trust/SECURITY_CONTACT.md" "[mail us](mailto:contactus@opsiq.solutions)"
expect_fail "unverified mailto: link -> rejected" "UNVERIFIED_(MAILTO|CONTACT)" bash "$F/tools/build_pages.sh" --out "$WORK/o"
python3 - "$F/docs/CONTACTS_VERIFIED.json" <<'PY'
import json,sys; p=sys.argv[1]; d=json.load(open(p))
d['verified_contacts']=d.get('verified_contacts',[])+[{"address":"contactus@opsiq.solutions","verified_by":"owner","verified_at":"2026-01-01","inbound_test":"","outbound_test":"msg-123","evidence_ref":"PRIVATE/ev-1"}]
json.dump(d,open(p,'w'))
PY
expect_fail "allowlist entry with an empty inbound_test is itself invalid -> rejected" "ALLOWLIST_ENTRY" bash "$F/tools/build_pages.sh" --out "$WORK/o"
python3 - "$F/docs/CONTACTS_VERIFIED.json" <<'PY'
import json,sys; p=sys.argv[1]; d=json.load(open(p)); d['verified_contacts'][-1]['inbound_test']='msg-122'; json.dump(d,open(p,'w'))
PY
expect_pass "same contact WITH a complete verified allowlist entry -> accepted" bash "$F/tools/build_pages.sh" --out "$WORK/o"
python3 - "$F/docs/CONTACTS_VERIFIED.json" <<'PY'
import json,sys; p=sys.argv[1]; d=json.load(open(p)); del d['verified_contacts'][-1]['evidence_ref']; json.dump(d,open(p,'w'))
PY
expect_fail "allowlist entry missing evidence_ref -> rejected" "ALLOWLIST_ENTRY.*evidence_ref" bash "$F/tools/build_pages.sh" --out "$WORK/o"
F=$(fresh); python3 - "$F/docs/CONTACTS_VERIFIED.json" <<'PY'
import json,sys; p=sys.argv[1]; d=json.load(open(p)); d['verified_contacts']=[]; json.dump(d,open(p,'w'))
PY
sed -i 's/Contact channel being set up/Contact us/' "$F/atlassian/forge-app/tools/build_trust_portal.mjs"
expect_fail "empty allowlist and index lacks 'Contact channel being set up' -> rejected" "STATE_TEXT_MISSING" bash "$F/tools/build_pages.sh" --out "$WORK/o"

echo "== 6. internal owner placeholders cannot enter public output"
for marker in '[OWNER TO ENABLE]' '[LEGAL APPROVAL REQUIRED: counsel]' 'OWNER_CONTACT' 'TODO' 'CONTACT_UNVERIFIED' 'UNSET' '/home/user/x' '.firsttry-private' 'PRIVATE=/x'; do
  F=$(fresh); append "$F/atlassian/forge-app/docs/procurement/ENTERPRISE_SECURITY_PACK_INDEX.md" "Note: $marker"
  expect_fail "marker '$marker' in a source doc -> rejected" "INTERNAL_MARKER|PLACEHOLDER|FAIL" bash "$F/tools/build_pages.sh" --out "$WORK/o"
done
# the gate itself (not only the older artifact gate) rejects each marker in the built artifact directory
for marker in '[OWNER TO ENABLE]' 'OWNER_X' 'CONTACT_UNVERIFIED' 'UNSET' '/home/user' '.firsttry-private' 'PRIVATE=' '[LEGAL APPROVAL REQUIRED'; do
  rm -rf "$WORK/art"; cp -a "$BASE/site" "$WORK/art"; printf '<p>%s</p>\n' "$marker" >> "$WORK/art/index.html"
  expect_fail "verify_publication rejects '$marker' in artifact" "INTERNAL_MARKER" node "$ROOT/atlassian/forge-app/tools/verify_publication.mjs" --artifact "$WORK/art" --repo-root "$ROOT"
done
expect_pass "verify_publication accepts the clean artifact" node "$ROOT/atlassian/forge-app/tools/verify_publication.mjs" --artifact "$BASE/site" --repo-root "$ROOT"


echo "== 7. allowlist hardening (dates, denylisted domains)"
allow_case() { # desc pattern address date
  F=$(fresh); python3 - "$F/docs/CONTACTS_VERIFIED.json" "$3" "$4" <<'PY'
import json,sys; p,a,dt=sys.argv[1:4]; d=json.load(open(p))
d['verified_contacts']=[{"address":a,"verified_by":"owner","verified_at":dt,"inbound_test":"i","outbound_test":"o","evidence_ref":"e"}]
json.dump(d,open(p,'w'))
PY
  expect_fail "$1" "$2" bash "$F/tools/build_pages.sh" --out "$WORK/o"; }
allow_case "allowlist entry dated in the future -> rejected" "in the future" "ok@opsiq.solutions" "2031-01-01"
allow_case "allowlist entry with impossible date 2026-99-99 -> rejected" "ALLOWLIST_ENTRY|real calendar|YYYY" "ok@opsiq.solutions" "2026-99-99"
allow_case "allowlist entry 2026-02-30 -> rejected" "real calendar" "ok@opsiq.solutions" "2026-02-30"
allow_case "complete entry for contact@firsttry.run (expired domain) -> rejected" "denylisted/expired domain" "contact@firsttry.run" "2026-01-01"
allow_case "complete entry for x@firsttry.solutions -> rejected" "denylisted/expired domain" "x@firsttry.solutions" "2026-01-01"

echo "== 8. encoded / split smuggles are normalised before scanning"
smuggle() { # desc pattern text
  F=$(fresh); append "$F/atlassian/forge-app/docs/trust/SECURITY_CONTACT.md" "$3"
  expect_fail "$1" "$2" bash "$F/tools/build_pages.sh" --out "$WORK/o"; }
smuggle "entity-encoded address contactus&#64;opsiq.solutions" "UNVERIFIED_CONTACT" "Write to contactus&#64;opsiq.solutions"
smuggle "entity-encoded dot opsiq&#46;solutions" "UNVERIFIED_CONTACT" "Write to contactus&commat;opsiq&#46;solutions"
smuggle "hex-entity address" "UNVERIFIED_CONTACT" "Write to contactus&#x40;opsiq.solutions"
smuggle "%40-encoded address outside mailto" "UNVERIFIED_CONTACT" "Write to contactus%40opsiq.solutions"
smuggle "zero-width split of firsttry.run" "DENYLISTED_DOMAIN" "See first$(printf '\xe2\x80\x8b')try.run"
smuggle "soft-hyphen split of firsttry.io" "DENYLISTED_DOMAIN" "See first$(printf '\xc2\xad')try.io"
smuggle "bidi-control split of firsttry.solutions" "DENYLISTED_DOMAIN" "See first$(printf '\xe2\x80\xae')try.solutions"
smuggle "upper-case domain FIRSTTRY.RUN" "DENYLISTED_DOMAIN" "See FIRSTTRY.RUN"
smuggle "lower-case [owner to enable]" "INTERNAL_MARKER" "Contact: [owner to enable]"
smuggle ".private/firsttry path" "INTERNAL_MARKER" "see .private/firsttry/x"
smuggle "firsttry-private reference" "INTERNAL_MARKER" "see firsttry-private notes"
smuggle "entity-encoded &#47;home&#47;user" "INTERNAL_MARKER" "path &#47;home&#47;user&#47;x"
smuggle "percent-encoded %2Fhome%2Fuser" "INTERNAL_MARKER" "path %2Fhome%2Fuser%2Fx"
smuggle "lower-case contact_unverified" "INTERNAL_MARKER" "flag contact_unverified"

echo "== 9. enterprise_docs_gate still requires the metadata fields"
GR="$WORK/gate"; GF="$GR/atlassian/forge-app"; mkdir -p "$GF/tools" "$GR/docs"; cp -a "$ROOT/atlassian/forge-app/docs" "$GF/docs"; cp "$ROOT/atlassian/forge-app/manifest.yml" "$ROOT/atlassian/forge-app/package-lock.json" "$ROOT/atlassian/forge-app/README.md" "$GF/"; mkdir -p "$GF/src/resolvers"; cp "$ROOT/atlassian/forge-app/src/resolvers/ft_exportAccessPack_v1.ts" "$GF/src/resolvers/"   # proof pointers of the claims register
cp "$ROOT"/atlassian/forge-app/tools/{enterprise_docs_gate.sh,check_tooling_prereqs.sh,md_link_check.mjs,truth_claims_gate.mjs,email_integrity_gate.mjs,email_allowlist.txt} "$GF/tools/"
cp "$ROOT/docs/CONTACTS_VERIFIED.json" "$GR/docs/"
expect_pass "gate passes with the honest 'pending / not established' metadata" bash -c "cd '$GF' && bash tools/enterprise_docs_gate.sh"
sed -i 's/Review Cycle/Review Cyc1e/g' "$GF/docs/trust/README.md"
expect_fail "MUTATION: a doc missing the Review Cycle field -> gate fails" "Missing 'Review Cycle'" bash -c "cd '$GF' && bash tools/enterprise_docs_gate.sh"
echo "== 10. unsupported claims cannot enter public output (claims denylist gate)"
expect_pass "claims denylist: the built site/ has 0 forbidden claim phrases" node "$ROOT/atlassian/forge-app/tools/verify_claims_denylist.mjs" --artifact "$BASE/site" --repo-root "$ROOT"
expect_pass "claims denylist: the published source documents have 0 forbidden claim phrases" node "$ROOT/atlassian/forge-app/tools/verify_claims_denylist.mjs" --sources --repo-root "$ROOT"
expect_pass "claims denylist is part of the shared source gates and of every build" bash -c "grep -q verify_claims_denylist '$ROOT/tools/pages_source_gates.sh' && grep -q verify_claims_denylist '$ROOT/tools/build_pages.sh'"
claim() { # desc pattern-id text
  F=$(fresh); append "$F/atlassian/forge-app/docs/trust/SECURITY_OVERVIEW.md" "$3"
  expect_fail "$1" "CLAIM_$2" bash "$F/tools/build_pages.sh" --out "$WORK/o"; }
claim "MUTATION: SLA acronym" SLA_ACRONYM "We offer an SLA for support."
claim "MUTATION: service level agreement" SLA_TEXT "A service level agreement applies."
claim "MUTATION: uptime percentage" UPTIME "Availability of 99.9% is targeted."
claim "MUTATION: response time promise" RESPONSE_TIMES "We reply within 4 business hours."
claim "MUTATION: immutable" IMMUTABILITY "Records are immutable."
claim "MUTATION: append-only" IMMUTABILITY "The log is append-only."
claim "MUTATION: WORM" IMMUTABILITY "Storage is WORM."
claim "MUTATION: tamper-proof" TAMPER "Exports are tamper-proof."
claim "MUTATION: tamper-evident" TAMPER "Exports are tamper-evident."
claim "MUTATION: signed export" SIGNING "Every signed export carries a nonce."
claim "MUTATION: hash chain" SIGNING "Entries form a hash-chain."
claim "MUTATION: AES-256" ENCRYPTION_DETAIL "Data is encrypted with AES-256."
claim "MUTATION: TLS 1.3" ENCRYPTION_DETAIL "Traffic uses TLS 1.3."
claim "MUTATION: 90 days retention" RETENTION_NUMBERS "Data is kept for 90 days."
claim "MUTATION: automatically deleted" RETENTION_NUMBERS "Data is automatically deleted."
claim "MUTATION: 28 days after uninstall" RETENTION_NUMBERS "Data is kept 28 days after uninstall."
claim "MUTATION: FirstTry Inc" ENTITY "Operated by FirstTry Inc."
claim "MUTATION: governing law" ENTITY "The governing law is stated here."
claim "MUTATION: certified" COMPLIANCE "The app is certified."
claim "MUTATION: SOC 2" COMPLIANCE "Mapped to SOC 2."
claim "MUTATION: ISO 27001" COMPLIANCE "Aligned with ISO 27001."
claim "MUTATION: GDPR" COMPLIANCE "GDPR statement."
claim "MUTATION: audit-ready" COMPLIANCE "Audit-ready exports."
claim "MUTATION: Winston" CONTRADICTED_TOOLING "Logging uses Winston."
claim "MUTATION: Trivy" CONTRADICTED_TOOLING "Images are scanned with Trivy."
claim "MUTATION: SBOM" CONTRADICTED_TOOLING "An SBOM is published."
claim "MUTATION: strict mode" CONTRADICTED_TOOLING "TypeScript strict mode is on."
claim "MUTATION: 18 scenarios" CONTRADICTED_TOOLING "The model covers 18 threat scenarios."
claim "MUTATION: security.txt reference" SECURITY_TXT "See /.well-known/security.txt"
claim "MUTATION: unreleased Permission Impact" UNRELEASED_FEATURE "Try Permission Impact."
claim "MUTATION: unsupported guarantee" NO_PII "Data is guaranteed safe."
claim "MUTATION: entity-encoded immutable" IMMUTABILITY "Records are imm&#117;table."
claim "MUTATION: zero-width split immutable" IMMUTABILITY "Records are immu$(printf '\xe2\x80\x8b')table."
claim "MUTATION: upper-case IMMUTABLE" IMMUTABILITY "RECORDS ARE IMMUTABLE."
claim "MUTATION: Markdown emphasis split (**immu**table)" IMMUTABILITY "Records are **immu**table."
claim "MUTATION: HTML tag split (immu<b></b>table)" IMMUTABILITY "Records are immu<b></b>table."
claim "MUTATION: HTML comment split" IMMUTABILITY "Records are immu<!-- x -->table."
claim "MUTATION: line wrap inside a phrase (service level / agreement)" SLA_TEXT $'A service level\nagreement applies.'
claim "MUTATION: hyphenated line break (append- / only)" IMMUTABILITY $'The log is append-\nonly.'
claim "MUTATION: line wrap inside entity name" ENTITY $'Operated by FirstTry\nInc.'
claim "MUTATION: line wrap inside unreleased feature name" UNRELEASED_FEATURE $'Try Permission\nImpact.'
claim "MUTATION: 99.9 without a percent sign" UPTIME "Availability 99.9 is targeted."
claim "MUTATION: uptime of 99.95 percent" UPTIME "An uptime of 99.95 percent."
claim "MUTATION: within 24h" RESPONSE_TIMES "We reply within 24h."
claim "MUTATION: 4-hour response" RESPONSE_TIMES "A 4-hour response."
claim "MUTATION: SLO" SLA_TEXT "Our SLO is stated."
claim "MUTATION: ninety days" RETENTION_NUMBERS "Kept for ninety days."
claim "MUTATION: three months" RETENTION_NUMBERS "Kept for three months."
claim "MUTATION: certification" COMPLIANCE "We hold a certification."
claim "MUTATION: SOC-2" COMPLIANCE "Aligned with SOC-2."
claim "MUTATION: SOC2" COMPLIANCE "Aligned with SOC2."
claim "MUTATION: SOC II" COMPLIANCE "Aligned with SOC II."
claim "MUTATION: ISO/IEC 27001" COMPLIANCE "Aligned with ISO/IEC 27001."
claim "MUTATION: encrypted at rest using AES" ENCRYPTION_DETAIL "Data is encrypted at rest using AES."
claim "MUTATION: exports are signed" SIGNING "Exports are signed."
claim "MUTATION: Cyrillic homoglyph in immutable" IMMUTABILITY "Records are immut$(printf '\xd0\xb0')ble."
claim "MUTATION: fullwidth letters" IMMUTABILITY "Records are $(printf '\xef\xbd\x89\xef\xbd\x8d\xef\xbd\x8d\xef\xbd\x95\xef\xbd\x94\xef\xbd\x81\xef\xbd\x82\xef\xbd\x8c\xef\xbd\x85')."
claim "MUTATION: firsttry [dot] run" UNVERIFIED_CONTACT_PATH "Write to ops at firsttry [dot] run."
claim "MUTATION: enterprise-grade" COMPLIANCE "Enterprise-grade controls."
claim "MUTATION: the one allowed sentence, altered into a real claim, is rejected" COMPLIANCE "This documentation states that the app is certified, compliant or cloud fortified."
claim "MUTATION: FirstTry Technologies (LICENSE holder name) cannot be published" ENTITY "Copyright FirstTry Technologies."
expect_pass "no LICENSE or CHANGELOG file and no copyright-holder or LICENSE contact is published in site/ (owner decision, not published)" bash -c "! find '$BASE/site' -iname 'LICENSE*' -o -iname 'CHANGELOG*' | grep -q . && ! grep -rqiE 'FirstTry Technologies|enterprise@firsttry|firsttry\\.dev' '$BASE/site'"
claim "MUTATION: non-breaking hyphen U+2011 (append-only)" IMMUTABILITY "The log is append$(printf '\xe2\x80\x91')only."
claim "MUTATION: minus sign U+2212 (SOC-2)" COMPLIANCE "Aligned with SOC$(printf '\xe2\x88\x92')2."
claim "MUTATION: en dash (service-level agreement)" SLA_TEXT "A service$(printf '\xe2\x80\x93')level agreement applies."
claim "MUTATION: Unicode tag character inside a word" IMMUTABILITY "Records are imm$(printf '\xf3\xa0\x81\xa9')utable."
claim "MUTATION: combining mark on a letter" IMMUTABILITY "Records are immutabl$(printf 'e\xcc\x81')."
claim "MUTATION: claim inside an HTML attribute value" IMMUTABILITY '<span title="records are immutable">x</span>'
claim "MUTATION: SOC Type 2" COMPLIANCE "We completed a SOC Type 2 audit."
claim "MUTATION: tamper evidence" TAMPER "Exports give tamper evidence."
claim "MUTATION: within a week" RESPONSE_TIMES "We reply within a week."
claim "MUTATION: same day" RESPONSE_TIMES "Same day replies."
claim "MUTATION: around the clock" RESPONSE_TIMES "Support around the clock."
claim "MUTATION: three nines" SLA_TEXT "Three nines of availability."
claim "MUTATION: lower-case sla" SLA_TEXT "We offer a sla for support."
claim "MUTATION: phone number" UNVERIFIED_CONTACT_PATH "Call +1 415 555 0100."
claim "MUTATION: tel link" UNVERIFIED_CONTACT_PATH "[call us](tel:+14155550100)"
claim "MUTATION: Google form link" UNVERIFIED_CONTACT_PATH "Use https://forms.gle/abc123"
claim "MUTATION: obfuscated address (at ... dot ...)" UNVERIFIED_CONTACT_PATH "Write to security at example dot com."
claim "MUTATION: GitHub issues link as a reporting path" VULN_CHANNEL "Report at https://github.com/Firsttry-Solutions/Firsttry/issues/new"
claim "MUTATION: private vulnerability reporting statement" VULN_CHANNEL "Use private vulnerability reporting."
claim "MUTATION: security advisory link" VULN_CHANNEL "See the security advisory page."
expect_pass "CHANGELOG files carry no expired-domain address (they are shippable; LICENSE stays an owner decision)" bash -c "! grep -rqiE 'firsttry\\.(run|io|solutions|app|dev)|@firsttry\\.' '$ROOT/CHANGELOG.md' '$ROOT/FirstTry---Audit-Evidence-for-Jira/CHANGELOG.md' '$ROOT/atlassian/forge-app/docs/CHANGELOG.md'"
F=$(fresh); echo "<p>Records are immutable.</p>" >> "$F/site/trust/data-flow.html"
expect_fail "MUTATION: claim hand-added to the built artifact is rejected by the artifact gate" "CLAIM_IMMUTABILITY" node "$F/atlassian/forge-app/tools/verify_claims_denylist.mjs" --artifact "$F/site" --repo-root "$F"
F=$(fresh); append "$F/atlassian/forge-app/docs/operations/SUPPORT_POLICY.md" "Reply within 2 business days."
expect_fail "MUTATION: claim in a published source is rejected by the --sources gate" "CLAIM_RESPONSE_TIMES" node "$F/atlassian/forge-app/tools/verify_claims_denylist.mjs" --sources --repo-root "$F"
F=$(fresh); printf '# Stale\n\nRecords are immutable and carry an SLA.\n' > "$F/atlassian/forge-app/docs/trust/STALE_EXTRA.md"
bash "$F/tools/build_pages.sh" >/dev/null 2>&1
expect_pass "an unreviewed stale file next to the sources is NOT published (raw copy is manifest-listed only)" bash -c "[ ! -e '$F/site/raw/trust/STALE_EXTRA.md' ] && ! grep -rqE 'STALE_EXTRA|carry an SLA' '$F/site' && bash '$F/tools/build_pages.sh' --check >/dev/null"
expect_pass "report mode inventories any tree and never fails the build" node "$ROOT/atlassian/forge-app/tools/verify_claims_denylist.mjs" --report "$ROOT/docs" "$ROOT/FirstTry---Audit-Evidence-for-Jira/docs"
rm -f "$WORK/emptyallow"; F=$(fresh); for fam in 'Permission Impact'; do grep -rqi "$fam" "$F/site" && bad "an unreleased feature is advertised in the built site" || ok "no page of the built site mentions an unreleased feature"; done

echo
echo "pages_publication tests: $PASS passed, $FAILN failed"
[ "$FAILN" -eq 0 ]
