# Requirements extension X01-X20 (additive to E01-E16 / 139 rows; none replaces an existing row)
Status vocabulary: NOT_STARTED | FEASIBILITY | LOCAL_PROVEN | HOSTED_PROVEN | BLOCKED(reason). Nothing below is delivered to customers (no deployment, no hosted evaluation); lane = owner.
| ID | Capability | Lane | Reuse / dependency | Status |
|---|---|---|---|---|
| X01 | Configuration inventory + automated documentation | B | collection/sharding/coverage/export | PARTIAL: LOCAL_PROVEN for accounts (counts), groups observed in grants, custom/system and trashed fields (`ft_collectInventory_v1`, `ft_getInventorySnapshot_v1`; lists stored as sharded chunks, no record-size limit; one-invocation read is PARTIAL above about 3,400 fields, see INVENTORY_CAPACITY_R68.md); workflows, screens, schemes, contexts NEEDS_NEW_SCOPE (unbuilt); no generated documentation yet; hosted UNVERIFIED |
| X02 | Versioned snapshots + semantic comparison | B | drift engine, contentHashV2 | PARTIAL: LOCAL_PROVEN for the inventory above (hash-linked versions in storage:app, `ft_diffInventory_v1`, NOT_COMPARABLE when a side is not complete); the drift engine itself is not reused (principle only); no scheduled snapshots; hosted UNVERIFIED |
| X03 | Continuous drift monitoring (scheduled) | B | scheduler, queue (B4) | PARTIAL: LOCAL_PROVEN on-demand drift of the two newest deep committed runs by the EXISTING drift engine, grants included (`ft_getDriftMonitor_v1`); scheduled drift records exist only for app-context (shallow) runs; NOT continuous, no scheduled inventory or deep drift; hosted UNVERIFIED |
| X04 | Dependency + change-impact analysis | B | inventory (X01) | PARTIAL: LOCAL_PROVEN permission-scheme, group and role dependencies and the impact of a named one over the collected projects (`ft_getDependencyImpact_v1`); workflows, screens, filters, boards, automation, apps NOT read (statement on every response); no change execution |
| X05 | Configuration health + prioritised work queue | B/C | X01, guidance UX-001 | PARTIAL: LOCAL_PROVEN prioritised queue by fixed rules, no score (`ft_getHealthQueue_v1`); covers evidence gaps, access findings, shared schemes, inactive account state, field candidates only; hosted and usability evaluation UNVERIFIED |
| X06 | Duplicate/unused detection (observed vs unknown usage) | B | X01 | PARTIAL: LOCAL_PROVEN for fields (same name and type; observed on no screen; usage elsewhere UNKNOWN); the `screensCount`/`contextsCount`/`lastUsed` response fields are UNVERIFIED hosted; groups, filters, workflows not covered |
| X07 | Effective-access / security intelligence | A/B | permission collection (B1) | PARTIAL: LOCAL_PROVEN `ft_getEffectiveAccessReview_v1` over committed deep datasets with format 5 export of the named run; group membership, nested groups, issue security NOT read; hosted UNVERIFIED |
| X08 | User + licence optimisation | B | read scopes assessment | PARTIAL: LOCAL_PROVEN account-state counts (`ft_getHygieneView_v1`, last activity UNKNOWN); licence counts and true inactivity NEEDS_NEW_SCOPE (unbuilt) |
| X09 | Financial value / realised savings measurement | B/D | X08 | NOT_STARTED: savings are reported as UNKNOWN (licence seats and price are not read; NEEDS_NEW_SCOPE) |
| X10 | Governance policies, reviews, approvals | A | E06, campaigns/decisions | PARTIAL |
| X11 | Remediation + independently verified outcomes | A | decisions/verification | PARTIAL |
| X12 | Migration readiness + post-migration verification | B | X01/X02, identity mapping | FEASIBILITY |
| X13 | Safe change planning (read-only) then governed execution | B | write scopes need owner approval | FEASIBILITY |
| X14 | Governed bulk administration | B | X13 | BLOCKED(write scopes unapproved) |
| X15 | Configuration protection, backup, recovery | B | per-dataset feasibility/cost/privacy | FEASIBILITY |
| X16 | Cross-environment configuration management | B | X02, per-site identity | NOT_STARTED |
| X17 | Enterprise reporting + portable evidence (format 5) | A | B2 delivered locally | PARTIAL |
| X18 | Onboarding / first-run preflight / self-service | C | guidance patch | PARTIAL: LOCAL_PROVEN job guidance and first-run preflight rendered in the gadget (jsdom only; no hosted or assistive-technology test) |
| X19 | Competitive pain-point elimination + usability measurement | C | competitor_register.md | STARTED |
| X20 | Confluence / Azure DevOps expansion (platform-neutral contracts) | B | feasibility only, zero spend | NOT_STARTED |
Commercial targets (installs, rating, reviews, revenue, retention) tracked in commercial/09 scoreboard; UNKNOWN until measured.
