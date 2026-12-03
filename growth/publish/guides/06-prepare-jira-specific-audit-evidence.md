# How to prepare Jira-specific audit evidence

Auditors typically ask for proof that access to a system was reviewed, by whom, when, and what was done about problems. For Jira that means:

- **What was reviewed**: the exports or screenshots with dates.
- **Who reviewed and approved**, and when.
- **Findings and decisions**, including accepted risks.
- **Remediation and re-check** results.
- **Integrity**: evidence that the files were not changed afterwards.

## Practical steps
1. Export first, screenshot second: exports are repeatable, screenshots are not.
2. Name files with the date and scope, e.g. `2026-Q4_jira_scheme_grants.csv`.
3. Record a hash: `sha256sum 2026-Q4_*.csv > SHA256SUMS`, and store the hash list somewhere the reviewer cannot silently edit (a ticket comment, a signed e-mail, a document-management system).
4. Keep the decision log next to the exports.
5. Remember the audit log is limited in how far back it goes (see [JRACLOUD-68267](https://jira.atlassian.com/browse/JRACLOUD-68267)); periodic snapshots fill the gap because Jira does not store historical permission configurations.

## Integrity versus authenticity
A hash shows a file is unchanged since the hash was recorded. It does not show who created it. Digital signatures or an independent system of record are needed for that.

## Limits
Which controls you map this to (for example access-review controls in SOC 2 or ISO 27001) and whether it is sufficient is decided with your auditor.

## References
- [JRACLOUD-68267](https://jira.atlassian.com/browse/JRACLOUD-68267) (audit log retention request)

**Optional shortcut:** FirstTry Evidence builds an Evidence Pack (PDF report, CSV tables, structured data, per-file SHA-256 manifest) and a free offline verifier checks it in your browser. Packs are unsigned: they prove integrity, not who produced them.

---
*Disclosure: this guide is published by the makers of FirstTry Evidence, an optional Jira Cloud app that automates parts of these checks. Every step above works without it. Snippets were run against a Jira Cloud test site on 2026-12-02. Atlassian can change its APIs; check the linked reference.*
