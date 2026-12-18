# Retention

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-11-30  
**Review Cycle**: On change  
**Doc ID**: FT-EVID-001  

---

The app does not provide a customer-facing function to delete stored data.

Atlassian's Forge storage reference states: "Once stored, data will persist until deleted or updated by your app." (Atlassian, "Custom Entity Store", developer.atlassian.com/platform/forge/storage-reference/storage-api-custom-entities/, page last updated Nov 25, 2026). Data in Forge hosted storage therefore persists until the app deletes it or it is removed under Atlassian's lifecycle for hosted storage. When an app is uninstalled, Atlassian documents that the data is first 'soft deleted' and then retained for the rest of a retention period that Atlassian describes in its own documentation (Atlassian, "Data lifecycle for Forge-hosted storage", developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/, page last updated Sep 28, 2026). We rely on no number of days from that page and publish none. Some versions of the app pass an expiry hint when they write records; this documentation does not rely on it and states no retention period. Atlassian can change its documentation at any time.

Exported evidence files belong to the customer, who decides how long to keep them.

