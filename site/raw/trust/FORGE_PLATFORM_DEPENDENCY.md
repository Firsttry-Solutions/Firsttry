# Forge Platform Dependency

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual (Interim updates when Atlassian publishes a material change that affects Forge hosting, security, data residency or subprocessors)
**Doc ID**: FT-TRUST-012  

This document describes release 3.0.0, which is being prepared for the Atlassian Marketplace and is not yet available from it. Until Atlassian approves and publishes it, the release available from the Marketplace is 2.2.0, which requests no scopes and does not collect, store or export evidence.

---

## Dependency statement

The app is not independently hosted. It runs on the Atlassian Forge platform and uses Jira Cloud and Forge key-value storage. FirstTry Solutions operates no servers, databases or network services for the app. The platform provides runtime isolation, tenant isolation, encryption, storage and availability. Tenant isolation, encryption and the uptime service levels are provided by Atlassian Forge.

If Forge or Jira Cloud is unavailable, the app is unavailable.

---

## Data location and residency

Data stays in the customer's Atlassian-hosted Forge storage, in the data-residency location of the host Jira site. The app does not override residency. FirstTry Solutions has no copy of the data and no access path outside the customer's own installation.

---

## Retention by the platform

- Stored evidence carries a 90-day time-to-live. Atlassian deletes expired time-to-live data asynchronously; Atlassian documents up to 48 hours. The app refuses to read expired records in the meantime.
- After uninstall, Atlassian keeps soft-deleted copies and backups under its own retention policy, documented as 28 days in Atlassian's Forge storage documentation; Atlassian's SOC 2 report describes the policy. The app cannot shorten it.

---

## Encryption

Encryption in transit and at rest is provided by Atlassian's platform. The app does not add its own encryption layer and does not manage keys. See Atlassian's Forge documentation at [https://developer.atlassian.com/platform/forge/security/](https://developer.atlassian.com/platform/forge/security/) and [https://developer.atlassian.com/platform/forge/storage/](https://developer.atlassian.com/platform/forge/storage/).

---

## Availability

FirstTry Solutions makes no availability commitment for the app. Availability depends on the Atlassian service levels in the customer's agreement with Atlassian.

---

## Hosting and sub-processors

Atlassian is the hosting platform and is FirstTry Solutions' sub-processor for the Forge platform under the Atlassian Forge Data Processing Addendum. Atlassian's own sub-processors are listed at [https://www.atlassian.com/legal/sub-processors](https://www.atlassian.com/legal/sub-processors). See [Subprocessors](SUBPROCESSORS.md).

---

## Update triggers

This document is reviewed once a year and updated when Atlassian publishes a material change that affects Forge hosting, storage, data residency or subprocessors.

---

## References

- [Atlassian Forge security](https://developer.atlassian.com/platform/forge/security/) (external link)
- [Atlassian Forge storage](https://developer.atlassian.com/platform/forge/storage/) (external link)
- [Atlassian subprocessor list](https://www.atlassian.com/legal/subprocessors) (external link)
