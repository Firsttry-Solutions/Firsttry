# Data Flow

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-11-30  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-009  

---

1. A Jira administrator opens the dashboard gadget in Jira Cloud.
2. The gadget calls the app's backend functions on Atlassian Forge.
3. In versions that read data from Jira, for example the access review, the backend does so through Jira's REST API.
4. The backend stores its records in the app's Forge hosted storage.
5. An administrator can export what the app holds. The exported files are downloaded to the administrator's computer and are then under the customer's control. The app does not send them anywhere.

The app declares no external network access and has no remote or web-trigger module. This is based on reading the manifest and the code; no network traffic test is recorded.

