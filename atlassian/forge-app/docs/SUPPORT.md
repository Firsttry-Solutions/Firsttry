# Support Documentation

> **Status (2026-12-09): design intent, not a commitment.** FirstTry publishes one provisional shared contact (see `docs/CONTACTS.md`). No other contact address is verified or monitored. No response-time, availability, support-hours, uptime or service-level commitment is made today. This document is the single support policy; where any other repository document states a different support timing, this document and its status note govern. No compliance certification or attestation is claimed.

**Setup requirements:** The app is installed on a Jira Cloud site by a Jira/site administrator who approves the scopes declared in `manifest.yml`. Running an access review, exporting its result, reading or changing configuration and changing the schedule require Jira administrator permission, checked on the server (`atlassian/forge-app/src/security/requireJiraAdmin.ts`). The weekly snapshot schedule is off until an administrator enables it. No external service, API key or credential is required. Administrator action is part of installing and operating it.

**Last Updated**: 2026-12-09

This policy has two parts that are deliberately kept apart:

- **Part A: ordinary support** (questions, bugs, usage). Business-hour, best-effort. Customer-facing.
- **Part B: security-incident obligations toward Atlassian.** Calendar-hour. These are FirstTry's own internal obligations, not promises to customers.

---

## Part A: ordinary support

### Contact Channels

- **Provisional shared mailbox:** contact.us@opsiq.solutions. Provisional and NOT yet verified (delivery, monitoring, role separation). See `docs/CONTACTS.md`. The undotted variant is a different, unverified address and must not be used.
- **Atlassian Marketplace listing** for the app, until a channel is verified and published.
- Questions about Jira or Forge platform behaviour belong with Atlassian (Atlassian Community or Atlassian Support).

No telephone number or postal address is published.

### Support Channels

| Need | Channel |
|------|---------|
| Bug, usage question, feedback | Provisional shared mailbox above |
| Suspected security vulnerability | Provisional shared mailbox above; do not post details publicly (see `docs/SECURITY.md`) |
| Jira or Forge platform problem | Atlassian |

Automated monitoring of the mailbox, where it runs, only notifies the owner. It is not human support coverage and it does not reply.

### Response targets: under evaluation, no guaranteed response time

FirstTry gives **no guaranteed response time**. There is no SLA, no resolution-time commitment, no uptime commitment and no service credits. Availability depends on Atlassian Forge (see [PLATFORM_DEPENDENCIES.md](PLATFORM_DEPENDENCIES.md)).

The owner has **proposed** the following first-qualified-human-response targets. They are **PROPOSED, NOT PUBLISHED COMMITMENTS** and stay that way until the coverage-demonstration checklist (named responder and hours, delivery tests, notification receipt, drills, legal review) is complete and the owner approves publication:

| Severity | Proposed target (business time) |
|----------|---------------------------------|
| P1 | 4 business hours |
| P2 | 1 business day |
| P3 | 2 business days |
| P4 | 3 business days |

Business hours and time zone: **UNDECIDED, owner decision.** Earlier drafts assumed 9-5 Pacific and 9-5 IST; neither is adopted. Hours: OWNER TO DECIDE. Time zone: OWNER TO DECIDE. Holiday calendar: OWNER TO DECIDE. Backup responder: none named; none is assumed.

### How to Report an Issue

Include:

1. **Build identity** (shown in the dashboard): `ui_git_sha` and `ui_bundle_hash`.
2. **Request identifier**: `ui_req_id` (shown with `?ft_debug=1` or in the browser console).
3. **Dashboard state**: AVAILABLE, NO_SNAPSHOT, HARD_ERROR or INVALID_SNAPSHOT, with a screenshot if possible.
4. **Steps to reproduce**, and whether it is consistent or intermittent.
5. **Your Jira site URL**. Do not send credentials, tokens or customer data.

### Troubleshooting

| Dashboard state | Meaning | What to try |
|-----------------|---------|-------------|
| NO_SNAPSHOT | No snapshot is available yet | Wait for a run to complete, use Refresh, confirm the app is installed and enabled on the site |
| HARD_ERROR | The snapshot service hit an error | Use Refresh; if it persists, report with `ui_req_id` |
| INVALID_SNAPSHOT | Snapshot data is malformed or unusable | Use Refresh to fetch a new one; if it persists, report with `ui_req_id` |
| Export does not work | Snapshot may be missing data | Confirm the AVAILABLE state, refresh, then report |

UNKNOWN in a health or drift field means there is not enough data yet. It is not a failure; the app prefers UNKNOWN to false confidence.

### Escalation

1. Send the report to the provisional mailbox with the details above.
2. If there is no reply, reply on the same thread. No escalation timing is promised and no backup responder exists.
3. Platform defects: Atlassian Developer or Marketplace Support.
4. Security vulnerabilities: Part B and `docs/SECURITY.md`; never a public issue.

### Procedure for the owner (internal)

Record, per message: time received, time of first human look, time of first qualified response. Publish only measured figures. An automatic acknowledgement is not a response.

---

## Part B: security-incident obligations toward Atlassian (internal, calendar-hour)

These are obligations FirstTry accepts from Atlassian Marketplace security requirements. They are **not** customer promises, they run on the calendar clock (not business hours), and they apply even though ordinary support has no guaranteed hours. **Who must act: the app owner.** No backup person is named.

| Obligation | Detail |
|------------|--------|
| Notice to Atlassian | Promptly and no later than 24 hours after identifying a security incident, via a P1 ECOHELP ticket |
| Updates | At least every 6 hours during containment |
| Security contact | The owner must keep a Security Incidents contact with an email AND a phone number in the Marketplace partner portal, and an email with an ecosystem.atlassian.net account for Atlassian security tickets. Phone number: OWNER TO FILL (private; never stored in this repository) |
| Customer notice | Atlassian recommends within 72 hours of identification; content and timing are an owner decision |

Out-of-hours: no 24x7 cover is offered. A security signal received outside business hours still starts the 24-hour clock; the owner must act on it within that window. Whether that is achievable (notification receipt, phone reachability, backup) is unverified; see the coverage checklist.

---

## Billing and Marketplace questions

Plan and billing questions go through Atlassian Marketplace and Atlassian billing support. FirstTry makes no statement about the status of any open billing request.

## Related Documentation

- [Security Model](./SECURITY.md)
- [Privacy Policy](./PRIVACY.md)
- [Reliability Model](./RELIABILITY.md)
- [Contacts](./CONTACTS.md)
- README (repository root, not part of this documentation set)
