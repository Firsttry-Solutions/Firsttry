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

## Open (owner)
- contact.us@opsiq.solutions is published by main but has no entry in docs/CONTACTS_VERIFIED.json (verified_by, verified_at, inbound_test, outbound_test, evidence_ref); the line's contact gate therefore fails (verify_contacts_states, prefreeze c1, Pages source gates email check). Evidence of verification is needed; none is invented here.
- B7 (historical credential) remains unresolved; this merge is not incident closure.
