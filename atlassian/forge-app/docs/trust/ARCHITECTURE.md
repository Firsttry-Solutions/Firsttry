# Architecture

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-011  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Overview

The app is an Atlassian Forge app. All of its code runs on Atlassian's Forge platform, inside the customer's installation. FirstTry Solutions operates no servers, databases or network services for the app.

```
Jira administrator (browser)
        |
        v
Forge UI (dashboard gadget and administration page; same resolver)
        |
        v
Forge function (resolver)  --- checks Jira ADMINISTER permission on every call
        |                       (GET /rest/api/3/mypermissions, invoking user's identity)
        +--> Jira REST API (read-only; scopes read:jira-user, read:jira-work)
        |
        +--> Forge key-value storage (scope storage:app; customer's installation)
```

---

## Components

| Component | Role |
|-----------|------|
| Dashboard gadget and administration page | Show the evidence summary and the "Refresh now", export and delete controls to Jira administrators |
| Resolver function | Server-side entry point; authorises each call; performs collection, export and deletion |
| Collection | Reads the Jira user list in memory (to count and classify accounts), projects, project roles, groups and permission schemes through the Jira API; produces a snapshot |
| Integrity chain | Registers each snapshot in a SHA-256 hash chain |
| Evidence pack builder | Builds the ZIP with report, JSON, CSV files, manifest, README and the offline verifier |
| Forge key-value storage | Stores snapshots, chain entries, the history index (at most 100 entries), export history, deletion job progress and the deletion-confirmation record |

---

## What the app does not have

- No egress, no remote endpoints, no third-party services and no analytics
- No web triggers
- Two scheduled triggers: a daily drift monitor (app storage only; no Jira data is read in the current code) and an opt-in weekly snapshot (off by default)
- No write access to Jira

Evidence snapshots are collected when a Jira administrator selects "Refresh now" or, only after the opt-in weekly schedule has been switched on (default off), by the weekly scheduled trigger.

---

## Trust boundaries

| Boundary | Control |
|----------|---------|
| Browser to resolver | Server-side Jira ADMINISTER check on every call; any error denies |
| Resolver to Jira | Forge-managed authentication; the app's scopes limit what can be read; GET only |
| Resolver to storage | Per-installation Forge storage, isolated by the platform |
| App to the outside world | None |

---

## Platform dependency

Runtime isolation, tenant isolation, encryption, storage and availability are provided by Atlassian. See [Forge Platform Dependency](FORGE_PLATFORM_DEPENDENCY.md).

---

## References

- [Data Flow](DATA_FLOW.md)
- [Security](SECURITY_OVERVIEW.md)
- [Resolver Inventory](RESOLVER_INVENTORY.md)
