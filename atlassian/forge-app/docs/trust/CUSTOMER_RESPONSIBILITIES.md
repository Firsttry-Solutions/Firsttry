# Limitations and Customer Responsibilities

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-12-10  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-013  

---

Last reviewed 2026-11-30 against the app code.

## What the app is for

- It gives a Jira administrator records and exports that the administrator starts. This documentation does not describe continuous monitoring; scheduled functions that exist in some versions are not relied on.
- It is not a compliance tool, computes no compliance score and does not state that a Jira site complies with any standard or framework.

## What the app does not do

- It does not detect configuration drift.
- It does not write to Jira.
- It does not remove every record it has stored when an administrator starts a deletion. From version 3.0.0 an administrator can start a staged deletion from the gadget, but that version did not remove some legacy storage families (see Uninstall and Data Handling). A corrected deletion function exists in development builds only; it is not part of any released version and has not been checked on a live Jira site.
- It does not encrypt data itself. Encryption at rest of Forge hosted storage is provided by Atlassian.
- It does not protect stored records or exports against change by someone with write access to them. Exports carry SHA-256 content digests that detect accidental change only.
- It makes no security or compliance attestation claim.

## Dependency on Atlassian

If Forge or Jira Cloud is unavailable, the app is unavailable. Atlassian controls what happens to stored data after uninstall (see Uninstall and Data Handling).

## Customer responsibilities

- Decide who in your organization can run the gadget and treat exported files as sensitive.
- Keep exported files in storage you control and manage their retention yourself.
- Do your own review of whether the output is sufficient for your purpose.

