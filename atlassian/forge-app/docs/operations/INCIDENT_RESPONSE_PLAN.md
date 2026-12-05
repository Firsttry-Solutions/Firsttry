# Incident Response Plan

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-OPS-002  

---

## 1. Overview

This plan describes how FirstTry Solutions handles security vulnerabilities, incidents and operational events that affect the app. The app runs on the Atlassian Forge platform in each customer's installation; FirstTry Solutions has no copy of customer evidence and no access path to it outside the customer's installation.

---

## 2. Incident Severity Classification

| Severity | CVSS | Example | Notify SLA | Ack SLA |
|----------|------|---------|-----------|---------|
| **Critical** | 9.0 or above | Authorisation bypass, data leaving the platform, unpatched critical dependency vulnerability | Best effort | Best effort |
| **High** | 7.0 to 8.9 | Privilege escalation, dependency with a high-severity vulnerability | Best effort | Best effort |
| **Medium** | 4.0 to 6.9 | Minor vulnerability, missing input validation | Best effort | Best effort |
| **Low** | Below 4.0 | Informational findings, documentation gaps | Best effort | Best effort |

**IMPORTANT CAVEAT**:
> All timelines are best-effort and subject to Atlassian Forge platform availability and to contact availability. We normally respond within 2 business days. No fixed notification or acknowledgement time is promised.

Where a personal data breach affects End User Data processed under the [Data Processing Agreement](../trust/DATA_PROCESSING_ADDENDUM.md), the breach notification terms of that agreement apply.

---

## 3. Response workflow

### Phase 1: Detection and initial response

1. **Detection sources**: a vulnerability report to contact.us@opsiq.solutions, dependency scanning, a support report, or an Atlassian platform notice.
2. **Initial assessment**: reproduce the issue, assign a severity and decide whether a code fix or a mitigation is needed.

### Phase 2: Investigation and fix

1. Determine the root cause, the affected versions and whether the issue is in the app or in the platform.
2. Develop and test a fix, with review.
3. Plan the release and any customer notice.

### Phase 3: Release and communication

1. Release the fixed version through the Atlassian Marketplace.
2. Notify affected customers through the Marketplace listing and, where a contact is known, directly.

### Phase 4: Review

1. Record the root cause and what could have prevented it.
2. Update the threat model and documentation if needed.

---

## 4. Roles

| Role | Responsible for | Contact |
|------|-----------------|---------|
| Security contact | Receives reports and coordinates the response | contact.us@opsiq.solutions |
| Engineering | Investigation and fix | Internal |
| Product owner | Customer communication | Internal |

---

## 5. Escalation

- **Platform issues.** If the issue is in the Forge platform or Jira Cloud, it is reported to Atlassian and customers are told what Atlassian advises.
- **Customer-affecting incidents.** Affected customers are contacted through their Atlassian-visible contact or through Atlassian where no other contact is available.

---

## 6. Customer notice template

```
Subject: Security notice - FirstTry: Audit Evidence for Jira

We are aware of a security issue in the app.

SEVERITY: <level>
IMPACT: <who is affected and how>
ACTION: <what customers should do, for example update to the fixed version>

Contact: contact.us@opsiq.solutions
```

---

## 7. Third-party incidents

If an incident is in Atlassian Forge or Jira Cloud, FirstTry Solutions cannot patch the platform. It will follow Atlassian's guidance and tell customers what Atlassian advises.

---

## References

- [Security Contact](../trust/SECURITY_CONTACT.md)
- [Vulnerability Disclosure Policy](../trust/VULNERABILITY_DISCLOSURE_POLICY.md)
- [Threat Model](../trust/THREAT_MODEL.md)
- [Data Processing Agreement](../trust/DATA_PROCESSING_ADDENDUM.md)
