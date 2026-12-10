# Privacy

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-12-10  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-004  

---

This page states what personal data the app handles. It is a factual description, not a contract and not a legal privacy notice.

## What the app does with personal data

- The app runs inside your Jira Cloud site on Atlassian Forge. It declares no external network access.
- It reads data from Jira with the scopes shown at install.
- It stores its records in its own Forge app storage on your site.

## Jira user data

Jira user data can include account IDs, display names and email addresses. In versions that include the access review feature, the access review reads user display names and email addresses from Jira in memory while it runs. The records the app stores do not hold display names or email addresses; where the access review is included, they hold account IDs. Which version you have installed determines which Jira data the app can read; the install consent screen shows the scopes.

## Retention and deletion

From version 3.0.0 an administrator can start a staged deletion of the evidence the app stores. That version did not remove some legacy storage families, so the deletion does not remove everything the app has stored; the deletion receipt lists what remains. A corrected function exists in development builds only and is not part of any released version. Versions before 3.0.0 have no such function. Data in Forge hosted storage persists until it is deleted by the app or removed under Atlassian's documented lifecycle; see the Uninstall and Data Handling page. No retention period is stated here.

## Contact

Contact channel being set up. No contact address is published. Until a channel is published we cannot offer a monitored address for privacy requests.
