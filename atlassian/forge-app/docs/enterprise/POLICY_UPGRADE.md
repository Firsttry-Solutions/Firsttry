# Evaluation policy upgrade (R76c)

Status: IMPLEMENTED in code and proven by `tests/domain/enterprise/policyUpgrade.test.ts`, `tests/runtime/acceptance/policyUpgrade.test.ts` and `tests/domain/enterprise/policyUpgrade.panel.dom.test.ts`. Hosted behaviour is UNVERIFIED.

## Why

An installation that explicitly selected an evaluation policy version (E06, `policySelection.ts`) keeps evaluating the rules of that version. When the product's latest policy gains a rule (for example `OPEN_PROJECT_ADMINISTRATION`, CRITICAL, see `SEVERITY_COVERAGE.md`), such an installation silently lacks the check. This feature tells its administrators, in the product, exactly what is missing, lets them preview and confirm, and never replaces a customer's explicit choice on its own.

## Explicit versus default (classification)

| Class | Stored state | Behaviour |
|---|---|---|
| DEFAULT | no selection entry | follows the latest default policy of the build; new rules arrive with the product; no notice |
| EXPLICIT | a selection entry that resolves (policy version present, digest matches) | keeps its selected version; notice when the latest policy has rules it lacks |
| EXPLICIT_UNRESOLVED | a selection entry that is invalid, missing its policy version or has a different digest | the evaluation falls back to the default and records why; no upgrade is offered until the selection is valid |

Current storage already distinguishes the first two (no selection entry versus a selection entry), so no new field was added. **Pre-existing installations are classified conservatively: every stored selection counts as an explicit customer choice**, including selections made before this classification existed. New installations have no selection and are DEFAULT.

## Customer path

1. Notice (`ft_getPolicyUpgradeNotice_v1`, administrator, no evidence read): the gadget shows an "Evaluation policy update" region (polite live status, no timers) in the administrator enterprise area. It names the selected policy (id, version, digest), the latest policy digest and EXACTLY the missing checks (rule id, title, severity, plain-language summary). Rules the latest policy dropped, rule-version and severity differences are returned too; severity is fixed per rule id in the catalogue, so a severity difference can only appear if the catalogue ever versions it. Customised parameters are reported, not treated as missing.
2. Preview (`ft_getPolicyUpgradePreview_v1`, administrator): the notice plus the ADVISORY projection (below). Writes nothing (tested by comparing every policy, evaluation and actor-link key before and after).
3. Confirm (`ft_acceptPolicyUpgrade_v1`, administrator, licensed `CONFIGURE`, person-attributed): MATERIAL action `POLICY_CHANGE` (`actionAttribution.ts`). Refused with `IDENTITY_PERSISTENCE_NOT_APPROVED` when identity persistence is off, before any write; the notice then says why the button is disabled. Two-step in the UI (upgrade, then confirm). Inputs: `expectedSelection` (compare-and-set on the selection sequence) and `offeredPolicyHash` (the digest the administrator reviewed; a changed offer is `CONFLICT: OFFER_CHANGED`).
   - creates the customer's own policy version N+1 (create-only, chain-linked to N): the latest rule set, with the customer's parameters kept for rules they already had and default parameters for added rules. Version N and the old selection entry are never edited.
   - selects it (new hash-linked selection entry, create-only; concurrent confirmations: one wins, the other is a replay or `CONFLICT`).
   - records an attributed decision (`POLICY_EVAL` governance record, event `POLICY_UPGRADE_DECISION`): exact versions AND digests of the from, offered and target policies, the added rule ids, the resulting selection sequence; actor outside the content hash with its erasable link (the existing erasure path unattributes it). Idempotent per (selection entry, offered digest).
   - audit event `POLICY_UPGRADE_ACCEPTED`.
4. Reassessment: the next collection is evaluated under the new version by the normal path. Additionally the newest stored permission evidence is re-evaluated under the new version and recorded as a NEW `POLICY_EVAL` record (event `POLICY_REEVALUATION`, `replacesHistoricEvaluations: false`, its own idempotency key); no historic evaluation is rewritten (byte-compared in tests). With no stored permission evidence the response says `NOT_AVAILABLE` and no collection is started.
5. Visible outcome: the gadget region shows the outcome sentence (new version, earlier assessments unchanged, number of findings of the re-assessment or "next collection"), then the notice disappears because the policy is current.
6. Decline (`ft_declinePolicyUpgrade_v1`): recorded the same way (event `POLICY_UPGRADE_DECISION`, `decision: DECLINE`, attributed when a person may be persisted, otherwise unattributed), audit event `POLICY_UPGRADE_DECLINED`. The notice becomes a quiet "declined" line. It returns only when the offered digest is NEWER (the decision key binds the selection entry and the offered digest) or the selection changes. A decline changes no policy.

## Version attribution

Every scheduled `POLICY_EVALUATION` record now carries policy id, version AND digest (`policyHash`), plus the selection sequence and hash. The re-evaluation and decision records carry the same. Finding ledger entries are attributable through their run id to that run's evaluation record; per-finding policy stamping was NOT added because the finding facts are hashed material (`materiality.ts`) and adding keys would change finding fingerprints.

## Advisory (shadow) evaluation

Label: `ADVISORY: not part of your selected policy version`. It evaluates ONLY the rules the selected version lacks (or holds at another rule version), by the same pure evaluators, against the newest stored committed run that has permission data (the same descriptor the on-demand drift view uses). It reads stored evidence only: no collection, no Jira call, no write. The result is a separate object (`advisory`), never merged into formal findings, `countedInFormalTotals: false`, `enteringCampaignsOrEscalation: false`; it is not part of any export, campaign, ledger entry or escalation. It reaches those only after the policy is upgraded, because then the rule is part of the selected policy.

Legal and privacy note: the advisory processes data FirstTry already collected and stored for the same purpose (assessing this site's Jira permission configuration for its administrators), adds no data category, no new collection, no new storage, no egress and no new viewer (administrators only). No legal question is judged open on that basis. It is controlled by one default-ON switch (`SHADOW_ADVISORY_ENABLED_DEFAULT` in `infra/enterprise/policyUpgradeService.ts`; OFF withholds only the projected findings, the notice and diff stay). This is an engineering judgement, not legal advice; the owner may confirm it or switch it off.

## Storage

No new key family. Reused: `POLICY_VERSION` (the new policy version and selection entries, the existing reserved selection id), `POLICY_EVAL` (decision and re-evaluation records), `ACTOR_LINK` (erasable links). Retention, deletion and erasure therefore already cover them.

## Not done / limits

- Briefing: the management briefing has no "Configuration notices" section and its statements need verifiable snapshot or ledger evidence references; adding a section changes the briefing section enumeration and verifier. Not added (see decisions needed).
- The existing `ft_selectEvaluationPolicy_v1` remains unattributed (existing behaviour); only the upgrade is attributed.
- A deliberately omitted rule is also reported as missing; to omit one, decline, or author a version with `ft_createPolicyVersion_v1` and select it.
- Decline and confirm need the licence (`CONFIGURE`), like selecting a policy; an unlicensed installation sees the notice and the refusal.
- If a crash happens between the selection write and the decision record, the selection stands (the existing select path records no actor either) and a retry of the same confirmation completes the record.
- Hosted behaviour, the Forge storage list ordering of selection keys under load and the gadget rendering in the hosted iframe are UNVERIFIED.
