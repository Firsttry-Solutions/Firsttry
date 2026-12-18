# Cross-platform contracts (R77) — PROTOTYPE, no platform support is claimed

Branch `dev/r77-xplat` (from integration/r76h db8b0100, which is not modified). Forge remains the primary target. Nothing here is wired into the product runtime, the Forge manifest, any permission, or any external system. Labels: DOCUMENTED (stated by an official source), INFERRED (reasoning), UNKNOWN, MEASURED (counted in this tree), TESTED (asserted by a test in this branch).

## 1. What exists

`src/domain/platform/` (pure TypeScript; TESTED to import no `@forge/*`, no platform SDK, no network/fs/process module, no clock or randomness):

| File | Role |
|---|---|
| `contracts.ts` | `PlatformActorRef` (existing pseudonym `ActorRef` plus platform and scope), `ResourceRef` (neutral kind + `nativeKind`, id is identity, label is display text, no id = unverified), `PermissionFact` (subject, resource, permission, effect, grant kind, source, observedAt, coverage), `EvidenceRecord` envelope (content-hashed, count-checked), `PlatformCapabilities`, `CollectionAdapter` port, read-only `ReadTransport`, limits |
| `collect.ts` | Shared bounded paging: page, record and byte caps; 401/403/404/429/5xx; malformed pages; continuation loops. Fixed-code diagnostics, bodies never echoed |
| `accessSummary.ts` | Reduces facts to per-container flags (public, any-authenticated, groups, roles, direct principals, dynamic holders) |
| `adapters/jira.ts` | Read-only mapping of the existing Jira shapes onto the contracts |
| `adapters/azureDevOps.ts` | Azure DevOps prototype adapter (fake fixtures only) |
| `adapters/confluence.ts` | Confluence Cloud prototype adapter (fake fixtures only) |
| `adapters/jiraDataCenter.ts` | Jira Data Center prototype adapter (fake fixtures only; see `XPLAT_JIRA_DC_R77.md`) |
| `neutralPack.ts` | Neutral evidence pack builder (format `firsttry-neutral-evidence-pack/1`; see `XPLAT_NEUTRAL_PACK_R77.md`); additive, formats 2 to 6 unchanged |
| `adapters/packBridge.ts` | Projects facts onto the five existing dataset shapes and the snapshot the existing pack builder consumes |

Reuse (no parallel types): `ActorRef`/`derivePseudonym`/`containsDirectIdentifier`, `resourceIdentityOf`, `contentHashOf`/`parseUtcIso`/`Validation`, the coverage vocabulary (COMPLETE/PARTIAL/UNKNOWN/FAILED), `buildChunks`/`buildManifest`/`commitJob`, `buildPackV5`, and `tools/verify_evidence_pack.mjs` (unchanged, byte-identical to the verifier shipped inside the pack: TESTED).

Design rules enforced in code: read-only (`writeSupported: false`, no write method in the port); a transport failure never throws out of an adapter and never yields COMPLETE; personal data (names, e-mail addresses, UPNs, free-text audit details, raw descriptors and account ids) is never copied (TESTED with sentinel values in every fixture); a foreign or absolute pagination link is never followed (TESTED for Confluence).

## 2. Verified versus prototype

| Claim | Status | Evidence |
|---|---|---|
| Contracts carry what the shipping Jira collector already produces | TESTED | `tests/domain/platform/jiraGolden.test.ts`: per-project BROWSE/ADMINISTER flags equal those in the existing evidence snapshot for the small synthetic tenant; planted public / any-logged-in projects found; pseudonyms byte-equal to the existing derivation; identities equal `resourceIdentityOf`; golden hash pinned |
| The Jira mapping changes no behaviour | TESTED by construction | no existing file modified; adapters are not imported by any product module (guard test) |
| `src/domain/platform` is isolated | TESTED | `isolation.test.ts` |
| Azure DevOps facts/evidence from fake fixtures flow into the existing pack builder and the unchanged offline verifier verifies the result | TESTED | `azureDevOpsPack.test.ts`: in-process verify, the standalone `verify.mjs` from inside the pack exits 0, one-byte and re-hashed edits are rejected |
| Same for Confluence fixtures | TESTED | `confluence.test.ts` |
| Hostile inputs (malformed, oversized, flood, throttled, denied, looping, poisoned bitmasks) | TESTED | adapter tests |
| Azure DevOps and Confluence REST response shapes | VERIFIED against official docs 2026-12-09, with listed UNVERIFIED gaps | `XPLAT_VERIFIED_CONTRACTS_R77.md` (URLs, dates, per-field status); six assumptions were wrong and corrected, tests in `correctedContracts.test.ts`. Still no live tenant call |
| Any real tenant of any platform collected | NOT DONE | no network, no credential, no app registration, no account |
| Platform support, demand, pricing, revenue | NOT CLAIMED | see r77/xplat_*.md verdicts: Azure DevOps and Confluence GO-INVESTIGATE, GitHub and Entra DEFER |

## 3. Honest limitations found by building it

1. The pack schema is Jira-shaped. The bridge fills "project", "permission scheme", "browse" and "administer" slots with a platform's containers and two chosen permission names. The offline verifier proves integrity of what is carried, not that the platform's semantics are represented faithfully. The bridge writes this into the pack's limitation list. A neutral pack schema (additive format version, verifier extension) is the real next step and is a larger, riskier change to a verifier that customers already rely on.
2. The domain import boundary (0 `@forge`) is not neutrality: see section 5.
3. Azure DevOps ACL entries are keyed by identity descriptors (VERIFIED); graph descriptors need the identities API. The prototype resolves them in batches (batch limit UNVERIFIED; 50 used). If that endpoint is denied, subjects degrade to unresolved principals and coverage is PARTIAL (TESTED). Nested group expansion and effective-permission evaluation are not implemented.
4. Confluence: public (anonymous) access, page-level restrictions and the audit log are not read, so overall coverage is deliberately UNKNOWN (TESTED). Tenant-wide completeness under a user-permission read model is UNKNOWN until a throwaway-site test (needs owner approval).
5. Cross-product identity: the same Atlassian account gets different pseudonyms on Jira and Confluence by design (TESTED). Linking them is a privacy decision, not made here.
6. The Azure DevOps audit log keeps 90 days (DOCUMENTED); any multi-year evidence needs FirstTry's own persisted copy. A request reaching back past 90 days is marked PARTIAL with reason `AUDIT_RETENTION_WINDOW_90_DAYS` (TESTED).

## 4. Capability descriptors (what each adapter can read)

| | Jira (shipping) | Azure DevOps (prototype) | Confluence (prototype) |
|---|---|---|---|
| Permission facts | permission schemes, project mapping (DOCUMENTED, in product) | security namespaces + ACL bitmasks (DOCUMENTED) | space permission assignments (DOCUMENTED); page restrictions not implemented |
| Principals / memberships | accounts as pseudonyms; no nested groups | graph users + groups, one level (DOCUMENTED) | group members only (INFERRED) |
| Audit events | not collected (own hash-chained trail instead) | audit log query, preview API (DOCUMENTED) | API exists, not implemented |
| Pagination | offset | continuation token (DOCUMENTED; page sizes UNVERIFIED) | cursor in `_links.next` and `Link` header (VERIFIED) |
| Rate limit | platform-managed | 200 TSTU / 5 min, 429 + Retry-After, advice on HTTP 200 (VERIFIED) | points per hour, 429 + Retry-After (VERIFIED) |
| Platform audit retention | n/a | 90 days (DOCUMENTED) | UNKNOWN |

## 5. Portability measurement (MEASURED 2026-12-09, `node tools/measure_portability.mjs`, tree = db8b0100 + this branch)

| Layer (non-test .ts/.tsx) | Files | Importing `@forge/*` | Mention "jira"/"atlassian" anywhere | …outside comments |
|---|---|---|---|---|
| src/domain (excluding platform) | 197 | 0 | 79 (40%) | 48 (24%) |
| src/domain/platform (new) | 8 | 0 | 4 | 3 |
| src/infra | 87 | 11 | 35 | 17 |
| src/resolvers | 48 | 10 | 22 | 16 |

Notes: the 2026-12-07 figures (domain 106/0, infra 44/9, resolvers 37/8) came from a different tree and counting rule; compare ratios, not totals. The 4 vocabulary hits in the new directory are the platform id literal `JIRA_CLOUD`, a comment, and the Jira adapter and bridge comments; none is a type name (TESTED). The `src/domain/enterprise` vocabulary count shows that a clean import boundary leaves identity and resource vocabulary woven into roughly a quarter to two fifths of domain files; generalising them is per-module work, not estimated here.

## 6. Risks

- Maintenance of three fixture sets and a Jira-shaped bridge before any demand is proven (owner decision whether to continue).
- A fixture that drifts from the live API gives false confidence. Mitigation: none until a live read is approved.
- Scope creep into a second product line; the 4,000-install Atlassian target is not replaced by any aggregate.
- Adding Confluence scopes to the existing app is a customer-visible permission change (see the architecture notes).

## 7. Next increments (each needs owner approval where it touches permissions, spend, hosting or external systems)

1. DONE (fixture level, 2026-12): neutral pack schema as a separate additive versioned container with explicit verifier dispatch (see `XPLAT_NEUTRAL_PACK_R77.md`). Still open: signing for it, retention, a viewer, and any producer wiring.
2. Done 2026-12-09 for the endpoints used; remaining UNVERIFIED items are listed in the verified-contracts document and need a live read.
3. Confluence: throwaway-site completeness test (approval needed), then decide listing strategy.
4. Azure DevOps: decide the persistence question (extension data service limits UNKNOWN versus external backend, see the architecture notes) before any more code.
5. Per-module generalisation of identity/resource vocabulary in `src/domain/enterprise` only where a second platform needs it.

See `XPLAT_ARCHITECTURE_NOTES_R77.md` for the Azure DevOps backend design, the Confluence manifest variant, and GitHub / Entra ID mapping notes.
