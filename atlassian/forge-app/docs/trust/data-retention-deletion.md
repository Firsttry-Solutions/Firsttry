# Data Retention & Deletion

> **Implementation status (2026-12-10).** This document was written for an earlier design and has not been reconciled with the released app. Its statements about deleting scan results, deletion on request, scheduled collection or audit-ready output are not supported. The supported statements are in UNINSTALL_DELETION.md and CLAIMS_REGISTER.md.

**Version**: Not versioned (supporting page outside the versioned enterprise pack)  
**Owner**: FirstTry (named owner pending)  
**Last Updated**: Not recorded in this page (see git history)  
**Review Cycle**: Not yet established  

**Last updated: 2026-03-02**

> This document describes data lifecycle management. For uninstall behavior, see **[UNINSTALL_DELETION.md](UNINSTALL_DELETION.md)**.

## Retention periods

FirstTry retains data only within your Jira Cloud instance:

| Data Type | Retention Period | Storage Location |
|-----------|------------------|------------------|
| Scan results | Until manual deletion or uninstall | Forge Storage (tenant-isolated) |
| Report HTML | Generated on-demand, not persisted | Ephemeral runtime memory |
| Temporary processing data | Cleared after scan completion | Ephemeral runtime memory |
| Audit metadata | Lifetime of containing scan result | Forge Storage |

**Deletion note.** Deletion claims are bounded by the deletion registry, the deletion receipt and the disclosed exceptions. In earlier app versions (including 3.0.0), the delete function did not remove some legacy storage families, and its status could read as deleted while those records remained. The deletion receipt lists any families that remain; do not treat a deletion status as complete deletion unless the receipt lists none.

## Deletion process

### Manual deletion

Delete scan results at any time:
1. Open FirstTry app in Jira
2. Navigate to scan history
3. Select result and click "Delete"
4. The selected result is removed from Forge storage (bounded by what the app's deletion mechanism covers; see the deletion note below)

### Automatic deletion on uninstall

When you uninstall FirstTry:

1. **Forge storage keys**: Removal follows Atlassian's documented lifecycle for Forge-hosted storage (see UNINSTALL_DELETION.md); this page does not state that removal is instant or complete
2. **App permissions revoked**: Jira immediately revokes all API access
3. **External copies**: The app does not send stored data to external hosts; exports you download are outside the app's control

See **[UNINSTALL_DELETION.md](UNINSTALL_DELETION.md)** for technical details.

## Customer request

To request data deletion:

1. **Self-service**: Use in-app deletion (instant)
2. **Support request**: Email support (see [Support SLA](support-sla.md))
3. **Uninstall**: Removal follows Atlassian's documented lifecycle; see UNINSTALL_DELETION.md

**Response time**: No fixed response time is published.

---

**For comprehensive technical details, see:**
- [UNINSTALL_DELETION.md](UNINSTALL_DELETION.md) - Uninstall behavior specification
- [DATA_FLOW.md](DATA_FLOW.md) - Data flow architecture

<!-- BEGIN: GENERATED_FACTS -->
### Retention & Deletion (Generated)

**Retention policy:** until_uninstall_or_customer_request

Data is retained until the app is uninstalled OR customer explicitly requests deletion via support channel.

**Deletion SLA:** We do not publish a fixed deletion SLA in calendar days. Upon receiving a deletion request via *support contact channel being set up*, we will confirm completion per request (typically within a few business days).

**How to request deletion:**
1. Email *support contact channel being set up* with subject "Data Deletion Request"
2. Include your Atlassian site URL and app installation details
3. We will confirm deletion and provide evidence upon completion
<!-- END: GENERATED_FACTS -->
