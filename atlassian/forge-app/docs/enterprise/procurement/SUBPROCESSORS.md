# Subprocessors (DRAFT)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

## True today (repository facts)
| Party | Role | Source |
|---|---|---|
| Atlassian (Forge and Jira Cloud) | Runs the app and hosts its storage; supplies the Jira data read | manifest.yml (no egress); docs/trust/SUBPROCESSORS.md |

- The app contains no integration with an email provider, analytics service, payment processor or any other third party, and declares no egress. Email, support mailbox tooling and website hosting used by the operator are operator tools, not subprocessors of app data, because no app data reaches them by the app. If the operator ever receives customer data by email (for example a support attachment), that is a separate operator process and must be assessed before a DPA is offered.
- A payment processor would become a new party if vendor billing were chosen. Paid via Atlassian keeps billing with Atlassian.

## What Atlassian documents (read 2026-12-08)
- Forge hosted storage keeps data in the location of the host Atlassian app and moves with it when an admin pins or migrates the data (developer.atlassian.com/platform/forge/data-residency/). Atlassian's Forge Terms state hosted data is pinned in the same location as pinned Atlassian app data.
- Atlassian acts as processor or sub-processor for end-user personal data it processes for Forge developers under the Forge DPA; it publishes a sub-processor list with a notification sign-up (Forge privacy and security FAQ). The list on the Atlassian legal page includes AWS as hosting provider and a Forge-specific analytics infrastructure entry; read the current list directly, do not copy it here.
- FirstTry does not control Atlassian's sub-processors.

## Process gaps
- No process exists to notify customers of changes; none is promised. REQUIRES OWNER APPROVAL before any commitment.
