# Business Continuity and Disaster Recovery

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-OPS-004  

---

## 1. Overview

The continuity of the app depends on the Atlassian Forge platform. FirstTry Solutions operates no infrastructure for the app and holds no copy of customer evidence, so there is no FirstTry-operated system to recover.

---

## 2. Failure scenarios

| Scenario | Effect | What happens |
|----------|--------|--------------|
| Forge or Jira Cloud unavailable | The app cannot run or read Jira data | Recovery is performed by Atlassian; the customer retries when the platform is available |
| Forge storage unavailable | Stored evidence cannot be read | Recovery is performed by Atlassian |
| Vulnerability in the app | Risk to customers | A fixed release is prepared and published through the Marketplace; see the [Incident Response Plan](INCIDENT_RESPONSE_PLAN.md) |

No recovery time objective or recovery point objective is stated.

---

## 3. Customer measures

- Download an evidence pack when you need to keep evidence beyond the 90-day retention period, and store the pack securely. A downloaded pack is not affected by platform outages.
- If the app is no longer needed, delete stored evidence in the app and then uninstall it. See [Uninstall and Deletion](../trust/UNINSTALL_DELETION.md).

---

## 4. What is not provided

- No availability commitment beyond Atlassian's service levels
- No backup of customer evidence outside Forge storage
- No recovery time or recovery point objectives

---

## 5. Contact

[contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

---

## References

- [Forge Platform Dependency](../trust/FORGE_PLATFORM_DEPENDENCY.md)
- [Uninstall and Deletion](../trust/UNINSTALL_DELETION.md)
- [Incident Response Plan](INCIDENT_RESPONSE_PLAN.md)
