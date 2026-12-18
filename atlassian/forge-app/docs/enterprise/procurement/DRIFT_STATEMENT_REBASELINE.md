# Drift statement re-baseline (DRAFT, internal)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

Question: is "FirstTry does not detect drift" true? Evidence read 2026-12-08 on integration/r72-successor (manifest, resolver registrations, UI strings) and the claim register.

## Findings
- Released listing 3.0.0 (claim register R15): scheduled collection, baseline and drift analysis are not included. For that release the statement is true.
- UI in this branch: the evidence summary labels drift against a baseline NOT_AVAILABLE ("Baseline and drift analysis are not part of this release"). It does show "changes since the previous snapshot" (count deltas, labelled "not a baseline drift analysis") and a per-finding recheck (new, resolved, still present) between assessments.
- Code in this branch: resolver ft_getDriftMonitor_v1 (admin, on demand) runs the existing drift engine over the two newest deep committed runs; XP03 is PARTIAL (local proof; hosted UNVERIFIED; no scheduled grant drift; asApp access UNVERIFIED). The scheduled pump is opt-in and licence-gated and its hosted path is unverified.
- Legacy modules (src/continuous-drift, src/phase7) are not wired to any manifest function; docs/LIMITATIONS.md text about a "daily drift function" is stale (manifest has no such function).
- Contradiction inside the repo: the traceability row says CANDIDATE_REACHABLE (unreleased candidate state, not production 3.0.0) for XP03 while the evidence-summary UI says drift is not part of this release. Both can only be reconciled by stating the build: reachable in the integration build, not in the released 3.0.0.

## Replacement wording (supported only by shipped/released functionality)
- For released 3.0.0: "FirstTry Evidence 3.0.0 records point-in-time snapshots on demand and compares counts between snapshots. It does not provide baseline or configuration-drift analysis or continuous monitoring." (Do not say "does not detect any changes": the snapshot comparison reports count changes and access-finding changes between assessments.)
- For a future release: use drift wording only after hosted verification of ft_getDriftMonitor_v1 and the release is shipped; then: "compares your two most recent collected assessments on request."

## Documents affected
- docs/procurement/ENTERPRISE_SECURITY_PACK_INDEX.md line 18 (true for 3.0.0, "does not detect configuration drift": make version-scoped).
- docs/trust/CUSTOMER_RESPONSIBILITIES.md line 20 (same).
- docs/LIMITATIONS.md ("No drift detection. The daily drift function records a failed run..."): stale function description.
- docs/trust/data-processing.md line 82 (lists "Detect configuration drift over time" in a context to check).
- docs/enterprise/REQUIREMENTS_EXTENSION_X01_X23.md and TRACEABILITY_MATRIX_R76.md XP03 rows: add released/unreleased scope.
- Private: r72/released_capability_claim_register.md R15, r74/listing_and_site_rewrite_drafts.md, r72/marketing_audit.md, r76 premium mapping (COMPARISON_DRIFT is PAID in design, not shipped).
Registries were not edited here (outside this docs-only slice).
