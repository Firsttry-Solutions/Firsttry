# Uninstall and Data Handling

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-12-03  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-015  

---

Last reviewed 2026-12-03.

## Released version 2.2.0

2.2.0 declares no app storage, so it declares nothing that would be retained in your site's Forge storage. We have not reviewed the released backend source.

## Proposed upgrade: what it would store and for how long

If released as proposed, each administrator-run collection writes records to the app's Forge hosted storage on your site:

- one full snapshot record per collection (counts, group and role names, project keys and findings);
- pointer records for the latest snapshot, replaced on each collection;
- a history index of the most recent 100 snapshots (when more exist, older snapshots drop out of the index but their records are not removed);
- an integrity record per collection.

The app contains no code that deletes snapshot records, and it sets no expiry on them. It therefore keeps them until the installation's storage is removed. The app provides no customer-facing function to delete them, and there is no documented request procedure yet; one is required before the upgrade is released.

## Where data is stored

Atlassian documents that data in Forge hosted storage is encrypted and stored on disk under Atlassian's cloud data encryption policies, and that Atlassian backs up persistent storage (Atlassian, Forge storage reference, developer.atlassian.com/platform/forge/storage-reference/storage-api-custom-entities/). The app does not encrypt data itself and does not manage keys.

## Uninstall

Atlassian documents that when an app is uninstalled its hosted-storage data is first soft deleted and then retained for the rest of a retention period set out in Atlassian's own documentation, and that a reinstall shortly after an uninstall can be relinked to the old data under a process Atlassian describes (Atlassian, "Data lifecycle for Forge-hosted storage", developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/, page last updated Sep 28, 2026). We state no retention period of our own, cannot verify deletion inside Atlassian systems and do not offer to. Atlassian can change its documentation at any time.

## Exports

Files you export are under your control once downloaded. The app does not send them anywhere and cannot delete or recall them.

Contact channel being set up. Until it is verified as monitored, correspondence goes to contact.us@opsiq.solutions. No reply time is promised.
