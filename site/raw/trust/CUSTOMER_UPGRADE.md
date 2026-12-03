# Upgrading to the next version

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-12-03  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-021  

---

This page is for Jira site administrators. It describes a proposed upgrade that has not been released. The version number is assigned when Atlassian publishes it and is not stated here.

## Why an upgrade is proposed

The currently released version (2.2.0) adds one administration page showing a title and a short text. Listing statements describing audit evidence collection, permission analysis, snapshot history or export did not match what that version provides. The proposed upgrade is intended to provide those functions. It remains unreleased until it passes review.

## What stays the same

- Your installation keeps working on the version you have until an administrator approves an update.
- The update does not migrate or delete data and we do not uninstall or reinstall anything for you.

## The three new permissions

Atlassian requires a Jira site administrator to approve any new app permission. Updates that add permissions are not applied automatically; each site decides for itself.

- **read:jira-work**: the app reads project, permission-scheme and project-role configuration to report which groups, roles and public or signed-in categories hold Browse and similar grants on each project. It reports scheme-level findings. It does not calculate each person's effective access, and some checks (for example team-managed projects) are indicative or marked not evaluated.
- **read:jira-user**: the app enumerates user accounts to count active and inactive accounts, customer and app accounts and members of administrator groups. Display names and email addresses are read in memory while a collection runs and are designed not to be stored.
- **storage:app**: the app keeps its snapshots, history index and integrity records in Atlassian-hosted storage on your site. Nothing is sent to FirstTry.

## If you do not approve

The app stays on the version you have. Nothing is removed.

## If you change your mind

Atlassian does not document a way to downgrade an app. You can uninstall it; Atlassian's documented lifecycle then applies to stored data (see Uninstall and Data Handling). The app has no delete function; see that page before approving.

## What is not yet settled

The privacy and deletion procedure for the upgrade, and the customer agreement shown on the listing, must be completed before release. See Privacy and Terms.

Contact channel being set up. Until it is verified as monitored, correspondence goes to contact.us@opsiq.solutions. No response time is promised.
