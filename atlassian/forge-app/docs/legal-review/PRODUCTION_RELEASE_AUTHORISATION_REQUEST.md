# Consolidated production-release authorisation request (NOT GRANTED; no approval record exists)

Decision today: NOT READY. Remaining blockers are listed; none is a code defect found so far.

## Release identity
- Application SHA ab65b5be0eb8677140e7d6c5a98e395cfc89aea6 (branch fix/r18-integration-delta, PR #23). Guard code SHA 1f7281917e79bcbd28c828189a1a78cbc923a0ef (branch release/forge-release-guard).
- Public app 21f0bae2-05f4-49ab-96a6-cc4f245bde86, production environment 1cbac178-8cf3-49cc-aa81-74f7401b96c6 (currently 2.2.0, 4 installations).
- Approved asset digest (staged build) 85084d0fdd6f8aa8e52506a11f11717f3e13008fcab4edb4919e403d60e93cbb. The built assets are not in git; the copy is in the session scratchpad and a rebuild is not guaranteed byte-identical: before release either preserve this exact dist or re-stage the rebuilt one and re-test.
- The next production version number is whatever Forge assigns; it is not assumed.

## What a production deploy does (public release action)
Adds scopes read:jira-user, read:jira-work, storage:app and a dashboard gadget plus administration page (major version change). Forge does not apply a permission increase to existing installations until a site administrator approves; sites outside the owner organisation stay on their installed version until upgraded. No downgrade is documented. A production deploy can also create and publish a Marketplace version: Do not deploy assuming a later manual Marketplace approval will prevent exposure.

## Preconditions (all required)
1. Staging acceptance complete: original ZIP verified (archive, per-file hashes, canonical evidence, rehashed-CSV rejection, findings agree), nothing contradicting the log record. Today: PARTIAL.
2. Marketplace listing and website corrected (MARKETPLACE_CLAIMS_CORRECTION.md).
3. Trust documents published (docs/trust-final-r21) including the owner-verified contact entry in docs/CONTACTS_VERIFIED.json.
4. Customer agreement adopted on the version (standard agreement plus counsel-approved Provider-Specific Terms).
5. Privacy and deletion procedure defined and approved (the app deletes no snapshots and has no delete function): choose one: documented uninstall-only procedure with counsel acceptance, or a bounded code change (separate authorisation).
6. Owner decision on Forge log exposure for the released 2.2.0 whose source is unavailable.
7. Auto-assign Custom Production Domains remains OFF; no Vercel/OpsIQ change.

## Authorisation wording required from the owner (written, naming exact values)
"I authorise a production deployment of application SHA ab65b5be0eb8677140e7d6c5a98e395cfc89aea6 to environment 1cbac178-8cf3-49cc-aa81-74f7401b96c6 of app 21f0bae2-05f4-49ab-96a6-cc4f245bde86 using release guard code 1f7281917e79bcbd28c828189a1a78cbc923a0ef, with built-asset digest <digest>, approved by <name> at <time>." The guard repository then receives one commit that adds only the approval record (productionReleaseApproved true); that commit becomes the pinned guard HEAD, and the owner confirms its SHA before the guard runs with --verify-remote --execute. The record states authorisation; it does not prove identity (consider --require-signed-approval).

## Rollback and recovery
No documented downgrade. Recovery is a corrected redeploy. No customer data is migrated or deleted.
