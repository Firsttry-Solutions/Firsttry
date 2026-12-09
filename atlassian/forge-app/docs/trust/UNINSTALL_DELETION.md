# Uninstall and Data Handling

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-11-30  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-015  

---

Last reviewed 2026-11-30.

## Where data is stored

The app stores its records in its own Forge hosted storage on your Jira site. Atlassian documents that data in Forge hosted storage is encrypted and stored on disk under Atlassian's cloud data encryption policies, and that Atlassian backs up persistent storage (Atlassian, Forge storage reference, "Storage API for custom entities", developer.atlassian.com/platform/forge/storage-reference/storage-api-custom-entities/, page last updated Nov 25, 2026). The app does not encrypt data itself and does not manage keys.

## What the app does about deletion

- Deletion by the app is bounded by the deletion registry, the deletion receipt and the disclosed exceptions. Deletion claims are bounded by the deletion registry, the deletion receipt and the disclosed exceptions. In production 3.0.0 and Candidate 7, delete-all left 13 storage families (23 keys) behind while reporting DELETED. Candidate 8 corrects this, but the correction is not hosted-verified until proven; do not read any statement here as complete deletion. Do not treat any deletion status as complete deletion unless the receipt lists no remaining families.
- Data in Forge hosted storage persists until it is deleted by the app or removed under Atlassian's documented lifecycle, described below.

## Uninstall

Data in Forge hosted storage therefore persists until the app deletes it or it is removed under Atlassian's lifecycle for hosted storage. When an app is uninstalled, Atlassian documents that the data is first 'soft deleted' and then retained for the rest of a retention period that Atlassian describes in its own documentation (Atlassian, "Data lifecycle for Forge-hosted storage", developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/, page last updated Sep 28, 2026). We rely on no number of days from that page and publish none. Some versions of the app pass an expiry hint when they write records; this documentation does not rely on it and states no retention period. Atlassian can change its documentation at any time.

We cannot verify deletion inside Atlassian systems and do not offer to.

## Exports

Files you export are under your control once downloaded. The app does not send them anywhere and cannot delete or recall them.

Contact channel being set up. No contact address is published.
