# Marketplace listing: supported statements (replaces the earlier listing text)

**Status (2026-12-10).** The earlier text of this file described a different, planned design (immutable audit ledger, scheduled governance snapshots, SOC 2 and HIPAA mapping, deterministic freeze-lock verification). None of that is a statement about the released app and it has been removed. This file now lists only what the repository supports, by release, so that the Marketplace listing, pricing pages and procurement answers can be checked against it. It is not the listing itself: the listing is edited by the owner in the Partner Portal. Proof for each row is in `atlassian/forge-app/docs/trust/CLAIMS_REGISTER.md`.

## What may be said

| Topic | Supported statement | Claim |
|---|---|---|
| Access to Jira | Read-only. The manifest declares `read:jira-user`, `read:jira-work` and `storage:app` only. | C001, C010 |
| External network | None declared: no external permissions and no remote module. | C002 |
| What it is | An on-demand, administrator-started review of project access, groups, roles and permission schemes that stores dated snapshots in the app's own Forge storage and reports findings to check. Findings are prompts, not verdicts, and cover only projects the app can see. | C010 |
| Evidence pack | 3.0.0: a ZIP with a report, CSV files, a manifest with a SHA-256 digest per file and an offline checking script. The pack is unsigned. The check shows the files are unchanged and consistent with each other; it does not show who made the pack. | C007 |
| Snapshot chain | 3.0.0: a SHA-256 chain of snapshot digests stored in the same Forge storage as the data, unsigned, with no external anchor. It records order and consistency. | C007 |
| Pack signing | Not a feature of any released version. Development builds can add an Ed25519 signature (pack format 6); it is switched off and no production key has been generated or published. Do not list it. | C008 |
| Deletion | 3.0.0: an administrator can start a staged deletion; it did not remove some legacy storage families, so it does not remove everything the app stored. The correction is on the development integration tree only. Snapshots also expire after a fixed period (see the privacy page for the period). | C009 |
| Certification | None. No security or compliance attestation is claimed. | C006 |

## What must not be said, for any release shipped so far

Tamper-evident or tamper-proof records or exports; immutable or append-only audit trail as a security property; independently verifiable evidence; that an administrator can delete all evidence or all data; access governance (the app does not enforce, approve or change access); audit-ready or compliant; SOC 2, ISO 27001, HIPAA or GDPR alignment; service levels or uptime; real-time or continuous monitoring.

## By release

| Release | Evidence packs | Chain | Signing | Deletion |
|---|---|---|---|---|
| 2.2.0 | none | none | none | none (stores no evidence) |
| 3.0.0 (released) | format 3, unsigned, offline check | SHA-256, same storage, unsigned | not available | omits some legacy families |
| Development integration tree (not released) | format 6, signature present only when signing is switched on (it is off) | as 3.0.0 | present in code, off, no production key | covers the 13 legacy families the 3.0.0 tool omitted; not checked on a live site |
| Future release | re-check this table and the claims register in the same change that ships it | | | |

Change this file, the claims register and `atlassian/forge-app/tools/claims_denylist.json` together. Wording that depends on the release must name the release.
