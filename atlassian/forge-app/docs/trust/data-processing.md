# Data Processing

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual

Last updated: 2026-12-05

This short page summarises the topic for release 3.0.0 of the app and points to the authoritative page. The authoritative pages are [Data Flow](DATA_FLOW.md) and the [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md).

---

## Data flow

Everything runs on the Atlassian Forge platform in the customer's installation. The app has no egress, no remote endpoints, no third-party services and no analytics. Evidence snapshots are collected when a Jira administrator selects "Refresh now" or, only after the opt-in weekly schedule has been switched on (default off), by the weekly scheduled trigger. The app declares two scheduled triggers (a daily drift monitor that uses only the app's own storage, and the opt-in weekly snapshot); see the Security Overview.

## Storage locations

Forge key-value storage in the customer's installation, in the data-residency location of the host Jira site: snapshots, integrity chain entries, history index, export history, deletion job progress and the deletion-confirmation record. A short-lived coordination lease record holds no evidence.

## Processing purposes

Producing access-governance evidence for the customer's Jira administrators.


<!-- BEGIN: GENERATED_FACTS -->
### Outbound Egress (Generated)

**Runtime external URL literals in src/:** 20

**Offline source scan:** Detected 20 external URL literal(s) in src/ (see tools/marketplace/inventory_external_urls.sh).

**Classification:** These are literal strings in the repository source and are not evidence of outbound calls. The primary egress control is the Forge manifest, which declares no external access; see the Security page.
<!-- END: GENERATED_FACTS -->
