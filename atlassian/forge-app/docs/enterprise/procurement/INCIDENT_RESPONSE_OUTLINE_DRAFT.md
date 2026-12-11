# Incident response outline (DRAFT)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

Existing plan: docs/operations/INCIDENT_RESPONSE_PLAN.md (FT-OPS-002). It has never been tabletop-tested and lists addresses that do not match the published mailbox; treat its contact details and notification times as unverified. This outline is a simplified frame for a one-person operation.

1. Detect: sources (mailbox, Marketplace/Atlassian notices, Forge logs on request, researcher report). Alert routing to a human: not automated today.
2. Triage: classify by the severity matrix in SUPPORT_RUNBOOK_AND_SLA_DRAFT.md; record time received, time first looked at.
3. Contain: Forge kill switches/feature flags that exist in the app; uninstall guidance; no production change without owner approval.
4. Atlassian obligations: notify Atlassian of security incidents via ECOHELP (Atlassian requirement 8, mandatory for all cloud apps); vulnerabilities arrive as AMS tickets with remediation clocks (critical 10 days, high 4 weeks, medium 12 weeks, low 25 weeks from report/triage).
5. Customer notice: use the template in the runbook; content approved by owner; legal review for personal-data events.
6. Fix and verify: smallest fix, tests, exact-SHA CI, owner-approved release.
7. Close: post-incident record, root cause, corrective actions.
8. Test: one tabletop exercise before any paid launch (owner-authorised).
