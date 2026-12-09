# Data processing addendum outline (DRAFT)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

Not a template to sign. Section headings for counsel; every clause needs legal drafting and a decision on whether to offer a DPA at all (the publisher is an individual trading as FirstTry; legal entity pending). Atlassian's own Forge DPA governs Atlassian's processing; do not restate it.

1. Parties, roles (controller/processor characterisation: LEGAL TO DECIDE).
2. Subject matter and duration (Jira configuration evidence for an installation; installation lifetime).
3. Nature and purpose; categories of data and data subjects, derived from the privacy assessment (customer-defined text may contain personal data).
4. Processor instructions: the app acts only on administrator actions and opt-in scheduling.
5. Confidentiality; personnel (one-person operation: state accurately).
6. Security measures: reference SECURITY_DOCUMENTATION_DRAFT.md; no certification claims.
7. Sub-processors: Atlassian only today (SUBPROCESSORS.md); change notice mechanism REQUIRES OWNER APPROVAL.
8. Data location: follows the host Atlassian app per Atlassian's Forge data residency documentation; no separate FirstTry commitment.
9. Data subject requests: assistance mechanism; no DSR procedure exists yet.
10. Breach notification: timing REQUIRES OWNER APPROVAL; align with INCIDENT_RESPONSE_OUTLINE_DRAFT.md; existing plan lists 24h notification (FT-OPS-002): not proven achievable.
11. Return and deletion: Forge 28-day post-uninstall retention; delete-all tool; downloaded packs outside the app.
12. Audit rights: scope and cost limits for counsel.
13. International transfers: depends on Atlassian hosting; UNKNOWN for the publisher.
14. Liability and order of precedence: counsel.
Existing consistency tests: tests/docs/dpa_language_consistency.test.ts and controller_processor_consistency.test.ts must stay green when any DPA text is adopted.
