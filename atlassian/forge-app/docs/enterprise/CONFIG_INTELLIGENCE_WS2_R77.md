# Configuration intelligence (R77 WS2): comparison panel, health rules, cross-environment equivalence plan

Scope: XP01, XP02, XP04, XP05, XP06, XP16, D09 and the CFG-CMP slice. Read-only. No manifest, scope, dependency or egress change. All three features stay behind existing flags that default OFF
(`ENTERPRISE_CONFIG_COMPARISON`, `ENTERPRISE_EXTENDED_DATASETS`, `ENTERPRISE_MIGRATION_READINESS`). No new resolver key was added. Evidence class for everything below is BRANCH_PROVEN (local tests, fake Jira, no network); hosted behaviour is UNVERIFIED.

## What changed

| Claim | Where | Test (evidence) |
|---|---|---|
| The CFG-CMP resolver `ft_compareExtendedDatasets_v1` is called by a gadget panel module with states IDLE, LOADING, DISABLED, LICENCE, UNAUTHORISED, ERROR (retry), NOT_COMPARABLE, STALE, PARTIAL, READY. Nothing is requested until asked, no timers, no HTML built from data | `src/gadget-ui/src/governance/configComparisonPanel.ts` | `tests/domain/enterprise/inventory/configComparisonPanel.dom.test.ts` (jsdom) |
| The comparison answer carries the freshness of the CURRENT capture of each COMPARED dataset (STALE after 7 days, UNKNOWN for an unreadable time or nothing compared); a dataset that was not compared has no freshness | `extendedComparison.ts` `comparisonFreshness` | `configHealthRules.ws2.test.ts` (freshness block), `ws2_config_intelligence.test.ts` (STALE after a clock advance) |
| Defect fixed on the way: the merged comparison display used the id `configComparison`, which the shared review renderer rejects (ids are `^[a-z]{1,20}$`), so the panel would have shown an error for every answer. Now `configcomparison` | `extendedComparison.ts` | panel test renders the server-built display; registry test renders both displays |
| Deterministic health rules (XP05 and XP06): same-name leads for workflows, workflow schemes, issue type schemes, screens, screen schemes, notification schemes; screen schemes no issue type screen scheme uses; workflows without transitions; notification schemes without events; workflow schemes without mappings; workflows that are not the default of any scheme (UNKNOWN whenever the mapping counts are above 0 or unknown); drift volume from the comparison | `src/domain/enterprise/inventory/configHealthRules.ts`, returned in `healthRules` / `healthDisplay` of `ft_compareExtendedDatasets_v1` | `configHealthRules.ws2.test.ts`, `ws2_config_intelligence.test.ts` |
| A rule answers only from datasets read COMPLETE and well formed; otherwise UNKNOWN (needed dataset) or NOT_COMPARABLE (needs the previous capture), naming each unread dataset with its state and reason; the report names every dataset that is not COMPLETE and the four surfaces no collector reads. A clean result is `NO_FINDING_IN_READ_DATA` and names what it rests on | same | same (negative tests per state: PARTIAL, NOT_PERMITTED, UNKNOWN, DISABLED, missing, malformed, duplicate ids, id-less, oversize) |
| XP16: the dry-run plan of two verified inventory documents also carries a per-section equivalence plan. Ids are never matched; same names are CANDIDATES (`CANDIDATE_NOT_EQUIVALENT_UNTIL_MAPPED`); every section says `equivalence: NOT_ESTABLISHED` and what must still be checked in Jira; a section with id-less items, duplicate ids, an incomplete side, a missing or oversize list is NOT_COMPARABLE with the reason; every unread dataset is named | `src/domain/enterprise/inventory/equivalencePlan.ts` (on top of `migration.ts`, `transfer.ts`), returned as `equivalence` / `equivalenceDisplay` of `ft_getMigrationPlan_v1`; rendered by `migrationReadiness.ts` | `equivalencePlan.ws2.test.ts`, `ws2_config_intelligence.test.ts` (tamper, hash, schema, oversize, identical, id-less, duplicate ids, direction, determinism, no write) |

## Not claimed

- No hosted evidence. The workflows, workflow schemes, issue type schemes, screens, screen schemes, field contexts and notification schemes datasets need Jira read scopes the shipped manifest does not hold (NEEDS_NEW_SCOPE, owner approval). On this manifest the rules answer UNKNOWN for them; the panel then shows NOT_COMPARABLE or UNKNOWN, never a clean result.
- No equivalence between environments is established by any output; a name match is a candidate. The plan executes nothing and has no write path.
- Usage of workflows, schemes and screens by projects, issue type to workflow mappings, automation, filters, boards, dashboards, apps and issue data are never read; findings are leads, not proof that an object is unused or redundant. No saving or score is computed.
- The panel is not mounted in the gadget shell (see the mount request). Until it is mounted no customer can see it.

## Mount request (shell owner: WS5; `src/gadget-ui/src/main.ts` was not edited)

Add one call next to the other governance mounts (for example directly after `mountLicenceReview(...)`), inside the same administrator-only block:

```ts
import { mountConfigComparisonPanel } from './governance/configComparisonPanel';
// R77 WS2 CFG-CMP: configuration comparison and health (read only; the server re-authorises every call; flag ENTERPRISE_CONFIG_COMPARISON default OFF shows DISABLED).
{ const _cfgHost = document.createElement('div'); _cfgHost.id = 'ft-config-comparison-mount'; _ftEclMount.appendChild(_cfgHost); mountConfigComparisonPanel(_cfgHost, (k, p) => safeInvoke(k, p, FT_UI_REQ_ID)); }
```

Alternative with no change to `main.ts`: add `['ft-config-comparison-mount', (h, i) => mountConfigComparisonPanel(h, i)]` to the `mounts` list of `src/gadget-ui/src/governance/index.ts` (called once by `mountGovernanceAdmin`). Either way the gadget bundle changes, so the bundle digest tests and the hosted accessibility review apply. The XP16 equivalence section needs no mount: it is rendered by the existing `migrationReadiness.ts` panel.

## Generated and register files touched

`tools/resolver_reachability_classification.json` and `tools/resolver_caller_classification_r76.json` (the key now has a gadget caller, so its "no caller" entry was removed, as the stale-entry tests require); `tools/traceability_r76_overlay.json` and `docs/enterprise/REQUIREMENTS_EXTENSION_X01_X23.md` (rows XP02, XP05, XP06, XP16, additive); regenerated: `docs/enterprise/RESOLVER_CALLER_RECONCILIATION_R76.md`, `docs/enterprise/RESOLVER_REACHABILITY_CLASSIFICATION.md`, `docs/enterprise/TRACEABILITY_MATRIX_R76.md`, `docs/enterprise/traceability_matrix_r76.json`, `docs/enterprise/COMPETITOR_COVERAGE_R76.md`.
