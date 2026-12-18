# Security Overview

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-12-10  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-001  

---

Last reviewed 2026-11-30 against the app code and Atlassian's developer documentation (page dates are given below).

## What the app does

A Jira administrator uses a dashboard gadget to view records the app holds and to export them. Depending on the installed version, the gadget can also start an administrator-run access review. 

## What the app can access

- The app is read-only towards Jira: it declares no Jira write scope and makes no Jira write calls. The scopes it holds are those shown on the install consent screen.
- It stores its records in its own Forge app storage on your Jira site.
- It declares no external network access and has no remote or web-trigger module. Atlassian documents that Forge apps cannot make requests to the internet except as allowed by the egress permissions in the app manifest (Atlassian, "Forge security", developer.atlassian.com/platform/forge/security/).

## What Atlassian provides, and what the app does not

| Topic | Statement |
|---|---|
| Encryption at rest | Provided by Atlassian for Forge hosted storage. Atlassian documents that data in Forge hosted storage is encrypted and stored on disk under Atlassian's cloud data encryption policies, and that Atlassian backs up persistent storage (Atlassian, Forge storage reference, "Storage API for custom entities", developer.atlassian.com/platform/forge/storage-reference/storage-api-custom-entities/, page last updated Nov 25, 2026). The app does not encrypt data itself and does not manage keys. |
| Encryption in transit | Not implemented by the app. We have not verified Atlassian's transport settings and make no statement about them. |
| Runtime isolation | Atlassian documents that Forge isolates apps from one another (Atlassian, "Forge security"). |

## Integrity of stored data and exports

- Exports contain SHA-256 content digests. A digest lets a recipient detect accidental change to a file.
- Version 3.0.0 evidence packs and the app's chain of snapshot digests are integrity records only. The packs carry no signature, and the chain is stored in the same Forge storage as the data, so neither is independent evidence that nothing was changed by someone with access to that storage or to a pack.
- Signing of packs exists in development builds only, is switched off, and has no published production key; no released version issues packs with a signature.
- A digest is not a signature. Someone who can edit an exported file, or the app's storage, can also recompute the digest. Exports therefore do not protect against deliberate change by such a person.

## Assurance

No security or compliance attestation or assurance report is claimed for this app. Atlassian's own programmes belong to Atlassian and are not statements about this app.

## Reporting a problem

See the Vulnerability Reporting page.

## Contact

Security reports and questions: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions) (put "Security" in the subject line; do not include evidence packs, account data or secrets). See the [Vulnerability Disclosure Policy](VULNERABILITY_DISCLOSURE_POLICY.md).
