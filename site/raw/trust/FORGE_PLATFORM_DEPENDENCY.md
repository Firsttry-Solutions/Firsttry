# Forge Platform Dependency

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-11-30  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-012  

---

The app runs only on Atlassian Forge and Jira Cloud. If either is unavailable, the app is unavailable. We make no statement or commitment about their availability.

What Atlassian documents (read 2026-11-30):

- Encryption at rest and backup of Forge hosted storage: Atlassian documents that data in Forge hosted storage is encrypted and stored on disk under Atlassian's cloud data encryption policies, and that Atlassian backs up persistent storage (Atlassian, Forge storage reference, "Storage API for custom entities", developer.atlassian.com/platform/forge/storage-reference/storage-api-custom-entities/, page last updated Nov 25, 2026). The app does not encrypt data itself and does not manage keys.
- Uninstall: Data in Forge hosted storage therefore persists until the app deletes it or it is removed under Atlassian's lifecycle for hosted storage. When an app is uninstalled, Atlassian documents that the data is first 'soft deleted' and then retained for the rest of a retention period that Atlassian describes in its own documentation (Atlassian, "Data lifecycle for Forge-hosted storage", developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/, page last updated Sep 28, 2026). We rely on no number of days from that page and publish none. Some versions of the app pass an expiry hint when they write records; this documentation does not rely on it and states no retention period. Atlassian can change its documentation at any time.
- Forge apps cannot make requests to the internet except as allowed by the egress permissions in the manifest (Atlassian, "Forge security").

Atlassian pages other than developer.atlassian.com were not consulted, and we make no statement based on them.

