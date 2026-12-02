# Claims Register

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-11-30  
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

