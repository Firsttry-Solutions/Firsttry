# Data Processing

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual

Last updated: 2026-12-05

This short page summarises the topic for release 3.0.0 of the app and points to the authoritative page. The authoritative pages are [Data Flow](DATA_FLOW.md) and the [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md).

---

## Data flow

Everything runs on the Atlassian Forge platform in the customer's installation. The app has no egress, no remote endpoints, no third-party services and no analytics. Evidence is collected only when a Jira administrator selects "Refresh now".

## Storage locations

Forge key-value storage in the customer's installation, in the data-residency location of the host Jira site: snapshots, integrity chain entries, history index, export history, deletion job progress and the deletion-confirmation record. A short-lived coordination lease record holds no evidence.

## Processing purposes

Producing access-configuration evidence for the customer's Jira administrators.


<!-- BEGIN: GENERATED_FACTS -->
### Outbound Egress (Generated)

**Runtime external URL literals in src/:** 4

**Offline source scan:** Detected 4 external URL literal(s) in src/ (see tools/marketplace/inventory_external_urls.sh).

**Classification:** The shipped source declares no external service URL literal other than the JSON Schema identifier allow-listed in tools/marketplace/runtime_url_allowlist.json (the former webhook validation module was removed in LMR-01). The app makes no outbound request to a customer-configured destination.

**Note:** This scan detects literal strings only. Dynamic URL construction or environment-based configuration is not detected.
<!-- END: GENERATED_FACTS -->
