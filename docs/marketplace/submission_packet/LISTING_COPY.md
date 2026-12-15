# FirstTry Marketplace Listing Copy

## App Title
FirstTry - Audit Evidence Snapshot for Jira

## Short Description
SafeReview for Jira: Deterministic read-only governance app with verified no-mutation, no-egress architecture.

## Full Description
FirstTry is a read-only Jira governance application designed for enterprise compliance and transparency.

### Proven Safety
- **Read-Only Scope**: Verified manifest - accesses only read:jira-user, read:jira-work, and app storage
- **No Network Egress**: Source code scanned - no external network calls
- **No Jira Mutations**: Source code scanned - database remains read-only
- **Transparent Architecture**: Evidence packs carry a checksum manifest that can be verified offline (verification proves integrity, not authorship)

### Key Features
- Deterministic governance workflows
- Audit trail of all review decisions
- Non-invasive dashboard gadget integration
- Narrow, read-only Jira scope restriction

### Use Cases
- Jira instance compliance monitoring
- Read-only governance app testing
- Transparent permission verification
- Enterprise security validation

### Technical Details
- **Architecture**: Forge app whose Jira scopes are read-only (read:jira-user, read:jira-work) plus app-private storage (storage:app); see manifest.yml
- **Data Access**: Jira users, work data (read-only), isolated app storage
- **Network**: No external API calls, no data exfiltration
- **Dashboard**: Optional gadget for governance status display
- **Performance**: Deterministic query patterns, no resource mutation

### Security & Compliance
✅ Verified read-only scope  
✅ Verified no network egress  
✅ Verified no Jira data mutation  
✅ Complete audit trail  
✅ Source code transparency  

---

**Category**: Governance & Compliance  
**Type**: Forge App  
**Support**: [link to support docs]  
**Status**: Production Ready
