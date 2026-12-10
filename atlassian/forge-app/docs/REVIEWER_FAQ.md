# Marketplace Reviewer FAQ

**For**: Atlassian Marketplace Review Team
**App**: FirstTry Evidence – Audit Evidence for Jira
**Verified against the code in `atlassian/forge-app/`**: 2026-11-29. Evidence level: unit and mock-integration tests only; no live-Jira run of this build is recorded. Earlier answers about 90-day deletion, scheduled collection every 5 minutes, "no user emails" and deterministic "immutable" hashes were incorrect and have been replaced.

---

## Q1: What does FirstTry do?

A Jira administrator runs an access review from a dashboard gadget. The app reads the user list, membership of the group `jira-administrators`, and the project list, and stores a point-in-time record (counts, up to 10 administrators-group account IDs, up to 10 "public" project keys, labelled heuristic indications; completeness PARTIAL, risk tier UNKNOWN). The record can be exported by an administrator as a ZIP of report files.

## Q2: Is the app read-only?

Towards Jira, yes: no Jira write scope is declared and every Jira request in the reachable code is a GET. The app writes only to its own Forge storage.

## Q3: What data does it access?

- Read: Jira user accounts (account ID, display name, email address, active flag, account type) in memory during the scan; membership of `jira-administrators`; project key, category and privacy flag.
- Stored: counts, account IDs of administrators-group members, up to 10 public project keys, heuristic findings (which can reference account IDs).
- Not read: issue descriptions, comments, attachments, custom field values, workflow definitions, permission schemes.

## Q4: Where is data stored and for how long?

In the app's Forge storage. The app deletes nothing: no retention or clean-up job is wired to the manifest, so stored records remain until removed by other means. Encryption at rest, residency and deletion on uninstall are Forge platform behaviours that this repository has not verified.

## Q5: Does FirstTry send data externally?

No external network access is declared (`permissions.external` and `remote` are absent from the manifest) and the reachable code has no external HTTP client. This is a static statement, not a runtime capture.

## Q6: Which scopes, and why?

`read:jira-user`, `read:jira-work`, `storage:app`. See `SCOPES_JUSTIFICATION.md`.

## Q7: Who can run actions?

Running an access review, exporting, reading or changing configuration and the schedule controls require Jira administrator permission, checked on the server by calling `/rest/api/3/mypermissions` as the viewing user. Display resolvers are available to any user who can view the gadget.

## Q8: Are there scheduled jobs?

Two are declared. `drift-monitor-daily` records a failed run (`FT_DRIFT_COLLECTION_NOT_IMPLEMENTED`) and reads no Jira data. `ft-v565-weekly-snapshot` is off by default and its stored output is not read by the gadget or export. No 5-minute trigger exists.

## Q9: Is the export tamper-evident?

No. Digests in the stored record and export are computed and stored by the app and do not protect against modification by a party with access to the app's storage. Several app-computed hashes covered top-level fields only (nested fields not covered) until hv:2; legacy records keep that weaker coverage and re-hashing does not retroactively authenticate uncovered fields. The signed enterprise pack and its offline verifier use recursive canonicalisation; internal hash consistency is not independently authenticated evidence.

## Q10: What about compliance (SOC 2, HIPAA, ISO, GDPR)?

FirstTry holds no independent certification. The app does not determine or state that a Jira site is compliant with any standard. Atlassian's platform programmes are Atlassian's.

## Q11: Support contact

*general contact channel being set up*. Response times are in the support policy, a legal text under owner review.

## Q12: Known limitations

See `LIMITATIONS.md`.
