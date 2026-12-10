# Support runbook and achievable SLA (DRAFT)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

Operating reality: one person, no 24/7 cover, no backup person, no pager. The published position today is best effort (about 2 business days, IST), no uptime commitment, no service credits (support page, Portal Pack 5.0.0). Everything below marked REQUIRES OWNER APPROVAL is a proposal only.

## 1. Channels (what exists)
- Mailbox: one shared mailbox named on the hosted support page for support, privacy and security. Role separation and monitoring are UNVERIFIED (docs/CONTACTS.md). Atlassian-side: Marketplace/ECOHELP tickets arrive by email to the partner contact.
- Support request URL (required for Paid via Atlassian): none decided.
- Status page: none. Availability depends on Atlassian Forge; a static "Forge availability applies" statement is the zero-cost option (owner decision).

## 2. Two different things (never conflate)
| Term | Meaning | Who |
|---|---|---|
| Automated acknowledgement | Machine reply confirming receipt, with a reference and the stated hours. No human has read it. Does NOT exist today; building one needs owner approval and a send path (no egress from the app; mail tooling is operator side). | system |
| Qualified human response | A named human has read the request, understood it and replied with a diagnosis, question or next step. | owner |
An acknowledgement must never be described as a response, and a response is not a fix.

## 3. Coverage (proposal, REQUIRES OWNER APPROVAL)
- Business hours: Monday-Friday, a window stated in IST, excluding owner-declared holidays; no weekend or night cover.
- Mailbox reviewed at least once per business day (today's automation reads hourly only when the scheduled task runs; a missed run is not detected).
- After hours: requests are queued; no action until the next business day; this is stated in the acknowledgement. Security reports are also queued; the acknowledgement points a reporter with an urgent Atlassian-platform issue to Atlassian.

## 4. Severity matrix (proposal)
| Sev | Definition | Qualified human response target | Mitigation target |
|---|---|---|---|
| S1 | Suspected exposure of customer data or a confirmed security vulnerability in the app | 1 business day | no target for fix; Atlassian clocks apply to AMS tickets (critical 10 days, high 4 weeks) |
| S2 | App unusable for an installation (e.g. gadget will not load, data loss risk) | 2 business days | best effort |
| S3 | Wrong or confusing result, partial function | 3 business days | next release |
| S4 | Question, feedback, feature request | 5 business days | none |
Targets are goals, not commitments, until the owner approves wording. UNKNOWN whether the owner can staff S1 within one business day while travelling or ill.

## 5. Triage steps
1. Read; assign severity; record received time and first-human-look time.
2. Ask only for non-sensitive diagnostics (app version, site URL, time, steps). Never ask for credentials, tokens or exported packs containing customer data.
3. Reproduce on staging where possible. No production change without owner approval.
4. Reply; track to close; record root cause for S1/S2.

## 6. Escalation
- To Atlassian: platform defects and Forge outages via Developer and Marketplace Support; security incidents via ECOHELP (mandatory).
- Internal: single owner; no second person. Risk accepted until a backup person exists (owner decision).

## 7. Communication templates (drafts; wording needs owner approval; no send without approval)
Outage (platform): "We are aware that [feature] may be unavailable. The app runs on Atlassian Forge, so availability depends on that platform. Our next update will be [time or: when we have information]. No action is needed from you."
Incident (app): "On [date] we found [plain description]. Affected: [installations/none identified]. Not affected: [what is known]. What we did: [action]. What you can do: [action]. We will update you by [date]. Unknowns: [list]."
Data-subject request redirect: "Thank you for your request. FirstTry Evidence stores data inside your organisation's Atlassian Jira installation; we do not hold it in a separate service. Please contact your organisation's Jira administrator, who controls this data. We can explain what the app stores and how an administrator deletes it."
Acknowledgement (automated): "We received your message, reference [id]. A person reads requests on business days [window, IST]. This is not a resolution. For security issues please do not include sensitive details."

## 8. Data-subject requests
No log, timing or procedure exists. Proposal: log date received, identity check method, redirect or action, date closed; target a human reply within one business day of reading; REQUIRES OWNER AND LEGAL APPROVAL; statutory deadlines depend on role and jurisdiction (legal).

## 9. SLA proposals (REQUIRES OWNER APPROVAL)
A. Keep today's wording: best effort about 2 business days, no uptime, no credits. Honest; sufficiency for Paid via Atlassian UNVERIFIED (Atlassian requires a defined SLA and a support URL).
B. Defined response SLA: the severity table above as targets measured to first qualified human response in business hours; no resolution or uptime commitment; no credits.
C. Not recommended: any 24x7, uptime or resolution commitment; Cloud Fortified requires a 24 hour response, 5 days a week support SLA per Atlassian's page (not claimed, not eligible).

## 10. Tests the owner must authorise (nothing sent here)
See r76/proc_support_readiness.md (list T1-T6).
