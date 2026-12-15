# Storage Usage Inventory

**Auto-generated from:** Product facts extraction

<!-- BEGIN: GENERATED -->

This file documents Forge storage API usage detected in the codebase.

## Storage API Calls

**Detected storage API calls in `src/**`:** 100

The app uses Forge storage in the customer's installation for:

- Snapshots, integrity chain entries, history index and export history
- Deletion job progress and the short-lived deletion-confirmation record

**Isolation:** Forge storage is app-scoped and isolated per installation.
**Encryption:** Managed by Atlassian Forge platform (encryption at rest).
**Retention:** See [data-retention-deletion.md](../data-retention-deletion.md)

<!-- END: GENERATED -->
