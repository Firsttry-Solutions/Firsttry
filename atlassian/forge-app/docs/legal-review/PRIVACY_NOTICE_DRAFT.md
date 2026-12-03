# Privacy notice draft for legal review (NOT PUBLISHED, NOT LEGALLY APPROVED)

The published privacy page (docs/trust/PRIVACY_POLICY.md) is a factual description. This is the fuller notice a lawyer would review. Items in [LEGAL] need a decision.

1. Who we are: [LEGAL: legal entity, address]. Contact: contact.us@opsiq.solutions.
2. The FirstTry Evidence app (released 2.2.0): declared capabilities only (no scopes, storage or egress). We have not reviewed the released backend source and do not state what it logs. [LEGAL: whether this statement is sufficient transparency.]
3. Forge logs: Atlassian gives developers access to app logs for installations, enabled by default unless the site administrator disables access, for the past 30 days; logs may include personal data depending on what the app writes (Atlassian: View app logs; Logging guidelines). [LEGAL: role as controller/processor; lawful basis; whether disclosure to customers is required.]
4. Proposed upgrade: reads Jira configuration and user-account metadata as the running administrator; stores counts, group and role names and project keys in the site's Forge storage; does not intentionally store names, emails or account IDs; no external network access. [LEGAL: DPA; Personal Data Reporting.]
5. Support correspondence: sender address and message content received by FirstTry's email service. [LEGAL: purpose, basis, retention period, processors, transfers.]
6. Retention: the app deletes no snapshots and sets no expiry; after uninstall Atlassian's storage lifecycle applies (soft delete, relink within 21 days, then retention per Atlassian's policy). [LEGAL: acceptability without an in-app delete function.]
7. Rights requests: no supported procedure exists today. A procedure (contact, identity checks, what can be located, since FirstTry cannot inspect production storage) must be defined before the upgrade is released. [LEGAL.]
8. No statement about GDPR, UK GDPR, CCPA, data residency or certification is made until counsel approves one.
