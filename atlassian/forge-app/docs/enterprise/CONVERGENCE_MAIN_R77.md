# Convergence of main into the enterprise integration line (R77)

Pinned: main 55f1fbdc, integration line 1301f77d, merge base 94ab4202. History-preserving two-parent merge; no rebase, no history rewrite.

## Main's 69 commits, all accounted for
- 58 non-merge commits: 53 absent from the line by patch identity (content now merged or deliberately superseded, below), 5 already present by patch identity (`git cherry`).
- 11 merge commits (PR 25, 27, 28, 29, 30, 31, 34, 35, 61, 67, 68): no patch of their own; their content is the 58 commits above. Ancestry (reachable from main) and patch/functional equivalence are different questions; this record uses patch identity plus the tests named below.

## Resolutions (reuse the line's implementations; no assertion weakened, no gate disabled)
- src (9 files): kept the line's hv:2 canonical form and snapshot integrity (a strict JCS profile, superset of main's), safe-log imports, storage write guard; ui/adminConfig.tsx and ui/healthPanel.tsx stay deleted (the line replaced them). main's CONV-02 nested-hash regression passes against the line's resolver (the test fixture needed tenant context).
- tests: the line's tests kept; fixtures updated only to the new contracts (claims fixture gains the three egress facts; CONV-02 gains tenant context; type_check_gate accepts the consolidated gen_build_artifacts.mjs only while it runs all four generators and every generator Core names exists; the needs-owner count is 78 = main's 77 + docs/CONTACTS_VERIFIED.json, which is never published).
- main's Pages publication hardening kept: allowlist-only bundle, deploy-pages.yml the sole publisher, docs.yml validation-only, forbidden-path guard, credential/PII artifact removals (none present in the tree).
- scanner: allowlist line pins follow the line's phase5_admin_page.ts; prose strings reworded so the egress scanner no longer reads "request (" in text; one issue-read destination inlined as a literal /rest/api path.
- public wording: main's trust documents re-introduced three claims the line had already corrected (complete in-app deletion, a hash chain described as proof against alteration, and a verification claim that was broader than the evidence). Those sentences use the line's scoped wording; main's contracting-party, terms and DPA content is retained.
- Publication scope: pages_pack_manifest.json keeps the line's four publish_dirs (docs/ops stays unpublished).

## Decisions recorded (owner decision 2026-12-15)
- Public contact: contact.us@opsiq.solutions is the existing authorised public contact (published Trust Center, repository history, live Atlassian correspondence). docs/CONTACTS_VERIFIED.json carries the entry; evidence stays in private records and no private owner contact is exposed.
- Public wording: main's top-level public documents (contracting party, terms, contact) are kept; the portal trust, operations and procurement documents are the line's, with the verified contact; the facts the line established are carried into them: deletion is administrator-started, staged and partial in released versions (the corrected function exists in development builds only), the hash chain is an internal integrity check kept in the same Forge storage with no external anchor, released evidence packs carry no signature and no production signing key exists, and candidate or default-off enterprise functionality is not presented as available. Claims register rows C007-C010 follow the line's evidence-backed wording.
- Build metadata: ONE mechanism, tools/gen_build_artifacts.mjs, which runs main's four generators (build_meta, gen_ui_build_meta, gen_backend_build_identity, gen_ui_build_identity) plus the licence build config, fails closed if one is missing, and writes only git-ignored files. pretest, pretype-check, prebuild:ts and Core all call it; build:gadget still calls the same underlying generators. Source SHA attribution, build digest, reproducibility and the release guard's derived-licence-config check are unchanged. tests/ci/type_check_gate.test.ts now pins this design (entry point present, runs each of the four generators, every generator named in Core exists, type-check precedes the tests).

## Open
- B7 (historical credential) remains unresolved; this merge is not incident closure.

## Final reconciliation notes (2026-12-15)

- Merge commit 0fd9efb4 (PR 25) carried one conflict-resolution file, CHANGELOG.md; it is preserved by a union of both sides' entries. The other ten merge commits carry no combined-diff content.
- Portal trust documents follow the line's verified-fact wording (partial deletion, unsigned packs, internal-consistency hash chain, no external anchor) with the verified public contact address. The portal builder, manifest pack version (4.4.2) and claims gates are the line's.
- Data Processing Agreement: NOT published and NOT in the portal. No Pages destination is approved for it (the sole publisher, deploy-pages.yml, builds only the allowlisted docs/ bundle, and public_pages_html_pages.test.ts requires /dpa to stay absent). Main's text is kept in the repository as an unpublished draft. The earlier proposal to add 25 allowedSentences exceptions was withdrawn; tools/claims_denylist.json is the line's version, unchanged. Statement-by-statement evidence and narrowly scoped proposed wording for owner and legal review: docs/enterprise/DPA_CLAIMS_VERIFICATION_R77.md.
