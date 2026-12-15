# FirstTry Incident Response Policy

**Version**: 4.0  
**Marker**: [FT_SUPPORT_POLICY_PUBLISHED]

---

## Overview

This document describes how FirstTry Solutions handles an incident that affects the app. It states a process, not a service level. No response-time, resolution-time, availability or notification-time commitment is made, and none of the earlier severity tables with fixed response times applies.

---

## Incident classification

An incident is classified by the maintainers when it is reported or detected, using these categories:

- **Availability**: the app does not load or its functions fail.
- **Data integrity**: a stored record or export does not match what the app computed.
- **Security**: a vulnerability, or suspected unauthorised access to the app or to a customer's stored evidence.

## Handling

1. **Report**: send details to `security@firsttry.run` (security) or `contact@firsttry.run` (other). Do not include credentials or customer data.
2. **Triage**: the maintainers acknowledge on a best-effort basis and assess impact.
3. **Mitigation**: a fix is prepared and released through the Atlassian Marketplace release process when one is available. The app has no external service of its own; the customer's data is held in Atlassian Forge storage in the customer's own installation, so platform-level incidents are handled by Atlassian.
4. **Communication**: where customers are affected and can be identified, they are informed by the channel available. No notification deadline is promised.
5. **Review**: after a significant incident the maintainers record what happened and what changed.

## Limits

- FirstTry Solutions has no copy of customer evidence and no access path to it outside the customer's installation, so it cannot restore or recover customer data.
- Atlassian Forge and Jira Cloud incidents are outside FirstTry's control.

## Related documents

- [Support policy](support-policy.md)
- [Security](security.md)
