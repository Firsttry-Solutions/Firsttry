# Security documentation (DRAFT)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

## Verified facts (repository)
- Runs on Atlassian Forge; no external egress; scopes read:jira-user, read:jira-work, storage:app.
- Platform-provided controls per Atlassian's security requirements page (TLS, encryption at rest for Forge storage, headers): PLATFORM PROVIDED.
- Resolvers are classified ADMIN or ADMIN_LICENSED with capability checks (inventory module classification).
- Evidence integrity: content hashes and offline verifier; unsigned (R6). Integrity is not authenticity.
- Threat model documents exist (docs/enterprise/THREAT_MODEL.md); no independent review.

## Not done / not established
- No penetration test. No independent security review. No SOC 2, ISO 27001, Cloud Fortified or Enterprise certification.
- Marketplace Bug Bounty participation and AMS security-contact registration: UNKNOWN (see r76/proc_obligations_register.md).
- Monitored security contact: not established; published page says no address is published (docs/trust/SECURITY_CONTACT.md) while the hosted support page names a mailbox: reconcile (see r76/proc_correction.md).
- Hosted verification of storage, deletion and scheduled paths: not run.

## Atlassian requirements applying to a free Forge app (security-requirements page, revised 2026-02-19)
Requirements apply to all cloud apps including free apps (Atlassian FAQ). Items 7-9 (follow the Security Bug Fix Policy; notify Atlassian of security incidents via ECOHELP; name a security contact with an account for AMS tickets) are process obligations.
