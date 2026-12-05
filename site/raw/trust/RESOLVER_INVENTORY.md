# Resolver Inventory

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual (Updated when the resolver list changes)
**Doc ID**: FT-TRUST-008  

This document describes release 3.0.0, which is being prepared for the Atlassian Marketplace and is not yet available from it. Until Atlassian approves and publishes it, the release available from the Marketplace is 2.2.0, which requests no scopes and does not collect, store or export evidence.

---

## Overview

This inventory lists the Forge function that the app exposes and the categories of Jira data it reads. It supports the claim that the app performs no write operations against Jira.

---

## Forge function

The app declares one Forge function, `get-status-snapshot-fn`, used by both the dashboard gadget and the administration page. The manifest declares no web trigger, no scheduled trigger and no remote.

---

## Authorisation of resolver calls

Collection ("Refresh now"), evidence-pack export and deletion require the Jira global ADMINISTER permission. The resolver checks it on every call with `GET /rest/api/3/mypermissions` using the invoking user's identity. Any error denies the call.

---

## Jira data read

| Data | Purpose |
|------|---------|
| Jira user list (account ID, display name, e-mail address, account type) | Count and classify accounts; held in memory only, never stored, logged or exported |
| Projects | Project inventory and findings |
| Project roles | Findings |
| Groups | Findings |
| Permission schemes | Findings |
| Invoking user's permissions | Authorise calls |

The app declares three scopes: `read:jira-user`, `read:jira-work` and `storage:app`. The scope `storage:app` allows the app to use Forge storage. The app requests no write scope for Jira.

---

## HTTP methods

The app makes only GET requests to Jira. It makes no POST, PUT, PATCH or DELETE request to Jira.

---

## References

- [Security](SECURITY_OVERVIEW.md)
- [Data Flow](DATA_FLOW.md)
- [Architecture](ARCHITECTURE.md)
