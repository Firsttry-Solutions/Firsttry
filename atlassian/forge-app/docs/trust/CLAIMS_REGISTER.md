# Claims Register

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-12-10  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-014  

---

This register lists selected statements made on this site, each with its proof. It is not a complete list of the statements on this site. The documentation aims to state only what can be checked; where a statement could not be checked it is not made. Earlier entries about service levels, retention periods, encryption by the app, record-protection promises and framework mappings were withdrawn on 2026-11-30.

| ClaimID | ClaimText | Scope | ProofType | ProofPointer | ValidationRule | Owner | LastReviewed |
|---------|-----------|-------|-----------|--------------|----------------|-------|--------------|
| C001 | The app is read-only towards Jira: its manifest declares no Jira write scope | Mutations | EVIDENCE | manifest.yml | Read the scopes list in the manifest | FirstTry | 2026-11-30 |
| C002 | The app declares no external network access | Networking | EVIDENCE | manifest.yml | The manifest has no external permissions and no remote module | FirstTry | 2026-11-30 |
| C003 | Forge hosted storage is encrypted and backed up by Atlassian | Encryption | ATLASSIAN | https://developer.atlassian.com/platform/forge/storage-reference/storage-api-custom-entities/ | Atlassian page last updated Nov 25, 2026; re-read before quoting | FirstTry | 2026-11-30 |
| C004 | Atlassian documents that data persists in Forge hosted storage until deleted by the app, and that after uninstall it is soft deleted and retained under Atlassian's lifecycle | Retention | ATLASSIAN | https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/ | Atlassian page last updated Sep 28, 2026; it gives no number we rely on | FirstTry | 2026-11-30 |
| C005 | Export digests are SHA-256 content digests, not signatures | Integrity | EVIDENCE | src/resolvers/ft_exportAccessPack_v1.ts | The export resolver computes unkeyed digests | FirstTry | 2026-11-30 |
| C006 | This documentation does not state that the app is certified, compliant or cloud fortified, that data is automatically deleted, that the app handles no PII, that there are no subprocessors, or that anything is guaranteed. | Withdrawn phrases | EVIDENCE | docs/trust/CLAIMS_REGISTER.md | The truth gate lists these phrases as banned; this row records that none is claimed | FirstTry | 2026-11-30 |
| C007 | Evidence packs from version 3.0.0 and the chain of snapshot digests are SHA-256 integrity records computed by the app. The chain is stored in the same Forge storage as the data, with no external anchor, and the packs carry no signature; they show consistency, not who produced them and not that nobody with write access changed them. | Integrity | EVIDENCE | docs/enterprise/EVIDENCE_PACK_INTEGRITY_R76.md | The offline checking script states that an unsigned pack proves integrity and internal consistency only; docs/enterprise/THREAT_MODEL.md records a rewritten chain as not mitigated | FirstTry | 2026-12-10 |
| C008 | No released version issues evidence packs with a signature. Signing exists in development builds only, is switched off, and no production key has been generated or published. | Signing | EVIDENCE | docs/enterprise/PRODUCTION_KEY_LIFECYCLE_R77.md | The key lifecycle document states preparation only; docs/trust/signing-keys/keys.json lists no active production key | FirstTry | 2026-12-10 |
| C009 | The administrator deletion function in version 3.0.0 did not remove some legacy storage families. A corrected function exists in development builds only; it is not released and has not been checked on a live Jira site. Deletion inside Atlassian systems cannot be verified by FirstTry. | Deletion | EVIDENCE | docs/enterprise/procurement/RETENTION_SUMMARY.md | The summary states the omission and that the correction is unreleased; src/domain/enterprise/legacyStorageFamilies.ts lists the legacy families the 3.0.0 function omitted; docs/enterprise/HOSTED_PERSISTENCE_AND_DELETION_TEST_PLAN.md states no hosted deletion run has passed | FirstTry | 2026-12-10 |
| C010 | The app reads Jira configuration and presents findings for an administrator to review. It does not enforce, approve or change access, and its findings are prompts to check, not verdicts. | Scope | EVIDENCE | manifest.yml | The manifest declares only the read:jira-user, read:jira-work and storage:app scopes, none of which can change Jira access | FirstTry | 2026-12-10 |

