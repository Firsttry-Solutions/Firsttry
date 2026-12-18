# Privacy disclosures (DRAFT outline)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

Must not contradict docs/enterprise/PRIVACY_ASSESSMENT_ENTERPRISE.md (21 elements: 11 MCB, 10 NON_BLOCKING) or docs/trust/PRIVACY_POLICY.md. Where they differ, the assessment governs and this draft is wrong.

## Outline
1. Who: the publisher (legal entity pending owner verification: docs/CONTACTS.md).
2. Role: for data the app stores for an installation, the customer is controller and the publisher acts, if at all, as processor with Atlassian as sub-processor (Atlassian Forge FAQ describes this role split for Forge). Whether the publisher can access the data at all: the app has no external egress; no FirstTry-operated store exists. LEGAL TO DECIDE the characterisation.
3. Data the app reads: Jira configuration (permission schemes, roles, groups, projects), counts of accounts by type. Data the app stores: snapshots and evidence records per installation in Forge hosted storage.
4. Personal data: no raw account identifier, display name or email is persisted (assessment decision "Identity persistence approved: NO"). Customer-entered text (project names, justifications) MAY contain personal data; the app cannot detect it. A pseudonymous actor reference is classified UNRESOLVED_PSEUDONYM; Atlassian's written answer on the personal-data reporting duty is outstanding (ECOHELP-193625: answer UNKNOWN). Disclosure of this must wait for that answer or say it is unresolved.
5. Purposes: showing the administrator their own Jira configuration and producing exports the administrator requests.
6. Sharing: none by the app; administrator downloads leave the app at the administrator's choice.
7. Retention and deletion: see RETENTION_SUMMARY.md.
8. Rights requests: the contract position (publisher holds no end-user data and would redirect to the customer) is from r56 texts; no DSR procedure exists (see SUPPORT_RUNBOOK_AND_SLA_DRAFT.md section 8).
9. Marketplace Privacy and Security tab: current portal state UNKNOWN (owner re-read).
10. Cookies/analytics: none in the app. The documentation site is separate.
