# Briefing delivery options (UNVERIFIED analysis for the research agent)

Nothing here is implemented or confirmed. Each item must be verified against current Forge and Atlassian documentation before any decision. Delivery is separate from generation; any option below needs owner approval.

| Option | Permission and egress consequence to verify |
|---|---|
| In-product stored view (implemented as an interface and a reference surface) | No new scope, no egress. Viewer permission is checked at open. Users must open the app. |
| Jira issue comment or issue created by the app | Needs a write scope (a manifest permission change); content is visible to everyone who can see the issue, so it can leak a restricted briefing. Verify which identity posts. |
| Jira notification or email through Jira | Verify whether any supported API sends a notification to chosen users without a write scope; recipient list and permission at send time. |
| Confluence page | Needs Confluence scopes; page restrictions must match the audience. Verify. |
| Forge scheduled trigger driving any of the above | No user context: no per-user permission check is possible at send time; verify. |
| Email, webhook or other remote | Needs egress declaration and customer data leaves Atlassian; privacy and residency review required. Verify the "Runs on Atlassian" effect. |
| Dashboard gadget or project page showing the latest briefing | Verify module types and which permission governs visibility. |
