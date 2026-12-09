# Getting Started

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-09  
**Review Cycle**: Annual  
**Doc ID**: FT-TRUST-030  

This guide is for Jira site administrators using release 3.0.0 of "FirstTry: Audit Evidence for Jira". Release 3.0.0 was published on the Atlassian Marketplace on 2026-12-05.

---

## Known limitation in release 3.0.0: project coverage and "resolved" findings

In release 3.0.0 the app reads the projects that the app itself can see. It does not independently verify that every project on your site was read, even when the dashboard says the evidence was read completely, and even though a pack's report states "Complete: users true, projects true" for the projects the app could see.

- **Check coverage.** Before you rely on an absence of findings, compare the projects in the evidence with the projects in Jira (Jira settings, Projects). A matching count is not proof that the same projects were read, because two different sets of projects can have the same size. Compare project keys, not only the number, and treat any project you cannot match as not covered.
- **A finding that disappears is not proof of a fix.** A later snapshot can drop a finding because a project is no longer visible to the app, not because the risk was removed. Confirm in Jira before you treat any finding as resolved.
- **Existing evidence is not rewritten.** Snapshots and packs created by 3.0.0 keep this limitation. Hashes and verification are unaffected: verification proves integrity, not coverage.
- **A correction is being prepared.** This page will say when it is released.

---

## 1. What it does

FirstTry reads who can access which projects on your Jira Cloud site (users, projects, project roles, groups and permission schemes), counts and classifies accounts, and lists findings. It keeps dated snapshots and lets an administrator export an evidence pack that anyone can verify offline. It is read-only: it never changes Jira permissions or data.

---

## 2. Install or upgrade

**New installation.** A Jira site administrator opens the app's Marketplace listing for Jira Cloud and selects **Get it now**, then approves the three permissions below.

**Upgrade from 2.2.0.** Release 3.0.0 asks for permissions that 2.2.0 did not, so it is not applied automatically. A Jira site administrator must approve the update in Jira (Apps, Manage apps). Atlassian does not send an e-mail for this approval; until an administrator approves it, the site stays on 2.2.0, which only adds an administration page.

**To approve the update.** Because 3.0.0 asks for permissions that 2.2.0 did not have, a Jira site administrator or an organisation administrator must approve it. There are two routes.

*In Jira (site administrator).*

1. Open Apps, then Manage apps, and find FirstTry: Audit Evidence for Jira.
2. Review the three permissions listed and choose Update.

*In Atlassian Administration (organisation or site administrator).* Select your organisation, then Apps, then Sites, and select the site. Select Connected apps. An app with an available update shows an UPDATE status; open the app's actions, choose View app details, choose Update, review the capabilities listed and choose Update again ([Atlassian: Manage an installed app](https://support.atlassian.com/organization-administration/docs/managing-an-installed-app/)).

After the update, open the app and run a collection. Then compare the projects the app lists with the projects in Jira by project key. A matching count alone does not prove the same projects were read.

**If the update is not approved.** The site stays on its current major version. Forge applies minor versions automatically within a major version, but by default a new major version is not applied to a site until an administrator consents; updates that add permissions need that approval, even where a developer rolls out code in stages ([Atlassian: Forge app versions](https://developer.atlassian.com/platform/forge/versions/)). FirstTry does not promise to keep older major versions updated or supported indefinitely, and the project coverage reporting described above is available only in 3.0.0 or later.

---

## 3. Why the three permissions are needed

| Permission | Why |
|------------|-----|
| `read:jira-user` | Count and classify accounts (for example active or inactive, customer or app) during a collection. Account IDs, names and e-mail addresses are read in memory only and are not stored or exported |
| `read:jira-work` | Read projects, project roles, groups and permission schemes (read-only) to work out which groups and which anonymous or any-signed-in users can reach which projects |
| `storage:app` | Keep your snapshots, the integrity chain and the history in the app's own Atlassian-hosted storage for 90 days (not configurable) |

The app has no write access to Jira and makes no external calls. See [Security](SECURITY_OVERVIEW.md) and the [Privacy Policy](PRIVACY_POLICY.md).

---

## 4. First evidence collection

Only Jira administrators can run, export or delete; the check happens on the server for every request.

1. Open the app's administration page (Jira settings, Apps, **FirstTry Evidence**) or add the gadget **FirstTry: Audit Evidence for Jira** to a dashboard.
2. A new installation shows an empty state, because nothing has been collected yet. Select **Refresh now**. Nothing is collected unless an administrator starts it.
3. Wait for the collection to finish. A larger site takes longer. The page then shows the snapshot.

---

## 5. Understanding the findings

Each finding states what was detected, why it matters, the data source, its limits and what to check in Jira. Finding types in this release include projects that any signed-in user can browse (`ANY_LOGGED_IN_BROWSE`), permissions granted directly to individual users (`DIRECT_USER_GRANTS`), groups with project administration rights (`GROUP_PROJECT_ADMINISTRATION`), public or anonymous project access (`PUBLIC_PROJECT_ACCESS`) and team-managed projects, which are indicative only (`TEAM_MANAGED_INDICATIVE`). A finding is a prompt to check your configuration, not a verdict that something is wrong. A finding that stops appearing is not proof that it was fixed (see the known limitation above).

---

## 6. Export and verify evidence

1. Select **Download Evidence ZIP**. The pack holds `manifest.json`, `evidence.json`, `report.pdf`, `findings.csv`, `project_access.csv`, `group_project_access.csv`, `README.txt` and `verify.mjs`. It contains no account names, e-mail addresses or account IDs.
2. To verify offline, with Node 18 or newer and no installation: `node verify.mjs <path-to-the-zip>`. The expected result is `INTEGRITY_VERIFIED` and exit code 0. Any other result means the pack is damaged, incomplete or modified.
3. Verification proves integrity: every listed file is present with its recorded size and SHA-256, and no unlisted file is present. It does not prove who created the pack. The pack is unsigned. Keep it, and its hash, somewhere you trust.

### Sample (not customer data)

The following is the manifest of a pack produced on a vendor-owned test Jira site on 2026-12-05 by a pre-release build (587eb997) during hosted acceptance testing. It is a sample of the format only. It was verified with `verify.mjs` (result `INTEGRITY_VERIFIED`).

```
format: firsttry-evidence-pack, formatVersion 3
generatedAtUtc: 2026-12-05T03:22:12.657Z
evidenceCanonicalSha256: ee0b04c0b65dd20101ccef123ecc3616dc80281c4538fb2b7ef6530e22d801d7
README.txt             1158 bytes  ac7dd1f3bf54facee0ba35d897c032042916cadbdd183c058ba6c3c5e4d54b58
evidence.json         66361 bytes  3eea65481b6c21e7669aba58d3750c11d26c276c2994273cda1fa64871d0e8f7
findings.csv           2445 bytes  5bb0ad1bfcff7831bd9d332cdcc90d262a157bf23efd570a923cecff9602c3b2
group_project_access.csv 8083 bytes f4dda8dfeffa942877105095aa7ec14b135e705d905465b81726ac5cc6837f11
project_access.csv     9624 bytes  bdbab29cc6c66fcb49e3efebb8f9096345a19d4fe7efe510a27c477685602875
report.pdf            17715 bytes  f19564e6fd477b0981b8efe2063c06b1120c3aa880b267b61aaa70f47a1a5e5d
verify.mjs            12609 bytes  0270fe84997157394c275e161500eab96be689c938ff7912f00c676822030d90
```

Sample findings from that test site (vendor-owned data, 25 projects): ANY_LOGGED_IN_BROWSE, MEDIUM, "14 project(s) grant Browse Projects to every user with access to the product"; DIRECT_USER_GRANTS, LOW, "2 project(s) have Browse or Administer permission granted directly to individual users"; GROUP_PROJECT_ADMINISTRATION, INFO; TEAM_MANAGED_INDICATIVE, INFO. This sample was produced by a pre-release build, not by release 3.0.0.

---

## 7. What it does not evaluate

- Issue content, comments or attachments, and anything outside Jira Cloud project access.
- Whether every project on your site was read. Release 3.0.0 reports the projects the app can see (see the known limitation above).
- Nested groups are not expanded. Individual users are counted, not listed.
- Customer and portal accounts are not necessarily covered by an any-signed-in-user grant.
- Team-managed projects are indicative only, because Atlassian does not document permission-scheme data for them.
- It does not change permissions, does not prove who produced a pack, and does not certify compliance with any regulation or standard. The app is not certified.

---

## 8. Delete your evidence

A Jira administrator can use the in-app delete tool at any time to remove the stored evidence snapshots and integrity chain records. The app shows a preview of what will be removed, and the deletion needs a typed DELETE confirmation. In release 3.0.0 the tool does not remove every record the app stores; some operational and derived records can remain even though the tool reports success. A correction is in preparation and is not released. Large histories are deleted in stages, oldest first. Stored evidence also expires 90 days after it is written. Packs you already downloaded are yours and are not affected. See [Uninstall and deletion](UNINSTALL_DELETION.md).

---

## 9. Support and feedback

Support is best effort, normally within 2 business days: [Support policy](../operations/SUPPORT_POLICY.md) or [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions). The app sends no usage data to FirstTry Solutions, so we only learn that you installed or ran it if you tell us.

If you want to give feedback, these optional questions are enough, and no Jira data, export or access is needed: What is your role, and roughly how large is your Jira site? How do you review access today, how often, and how long does it take? Which audit or security requirement, if any, drives it? Which problem costs you the most? Which capability would you pay for, who approves such a purchase, and what would you expect it to cost?

---

## Contact

[contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)
