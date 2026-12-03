# Market evidence (retrieved 2026-12-02; section 1 CORRECTED 2026-12-03)

> **CORRECTION 2026-12-03:** the original statement that FirstTry had **0** search appearances was a query error. The reporting endpoint `products/{productId}/search-keywords` takes the app's UUID; I had passed the app key, which returned a valid but empty summary for a different identity mapping. With the UUID, the app shows **8 search appearances in 365 days (0 in the last 90 days)**. See MARKETPLACE_RECONCILIATION.md.

Separation: **VERIFIED** = read from an official source during this work; **INFERENCE** = reasoning from verified facts; **UNVERIFIED** = not obtained. No search volume, revenue, customer identity or willingness-to-pay figure is estimated.

## 1. Official Marketplace reporting data for FirstTry (VERIFIED, authenticated partner reporting API)

The Marketplace reporting API (`api.atlassian.com/marketplace/rest/3/reporting/developer-space/{developerId}/...`) was reachable with the Atlassian API token already provisioned for the owner account in this environment (basic auth: account email + API token; the account evidently has partner access). Forge and OAuth2 app credentials are explicitly not supported by those resources, so access depends on that partner-account credential. `developerId` was resolved with `GET /rest/3/developer-space/vendor/{vendorId}`.

| Report | Result |
|---|---|
| FirstTry search appearances (`products/{productId=app UUID}/search-keywords`), 365 days | **8** (6 keyword rows: exact app key x2, exact app name x2, "firsttry" x1, and three other queries: "average time to first response", "iso audit" (cloud), "first citizens"); **0 in the last 90 days**. The earlier "0" came from passing the key instead of the UUID. |
| Licences (`/licenses`) | 4 active Cloud licences, all FREE (tiers 1, 1, 4, 7 users). Started 2026-04 (3) and 2026-07 (1). |
| Licences matched to FirstTry-owned or OpsIQ-owned site names | 2 of 4 (by hostname heuristic). **At most 2 may be independent organisations; independence is not verified.** |
| Conversion series (`sales/metrics/conversion`, monthly, 2026-01-01 to 2026-12-02) | empty |
| Evaluations by hosting | empty |
| Customer contact e-mail | present in the licence record but not read or stored; not needed here. Atlassian states it is not available for free apps in the standard reports. |

**Reading:** FirstTry appeared in Marketplace search 8 times in 365 days, mostly for its own name or key (likely the owners and a few direct searches), once for "iso audit" and not at all in the last 90 days. Discovery by category intent is effectively absent; the revised listing targets that. Conversion cannot be judged.

## 2. Marketplace-wide search demand for this category (VERIFIED, same API)

`search-keywords-v2/source/marketplace` returns the top 500 keywords as a *percentage of all Marketplace searches* (not volumes). Windows: 30, 90 and 365 days. Zero-result keywords are returned separately. Only the source value `marketplace` is accepted for the zero-result report; `embedded-marketplace` works for the main report.

Relevant keywords inside the top 500 (percentage of all searches):

| Keyword | 30 days | 90 days | 365 days |
|---|---|---|---|
| user management | 0.09 | 0.09 | 0.08 |
| security | 0.05 | 0.04 | 0.03 |
| field security | 0.05 | 0.05 | 0.03 |
| audit | 0.03 | 0.03 | not in top 500 |
| compliance | 0.03 | 0.03 | not in top 500 |

"permission", "permissions", "access review", "user access", "evidence", "soc 2", "iso 27001" and "governance" are **not in the top 500** in any window. For comparison, "reports" is 0.22 and "reporting" 0.16 over 90 days. Zero-result list: only an irrelevant `user-permissions` (Bitbucket) entry with count 2.

**Inference:** Marketplace keyword search is a small channel for this category: the dominant relevant terms are generic ("audit", "compliance", "security") at about 0.03 to 0.05 percent of searches each. Because the list is capped at 500, absence means "below the cut-off", not "zero". Absolute volumes are not provided by the API and are not estimated.

## 3. Customer demand in Atlassian's own feature requests (VERIFIED, jira.atlassian.com, read 2026-12-02)

| Ticket | Title | Status | Votes | Watchers | Created |
|---|---|---|---|---|---|
| JRACLOUD-71967 | Group usage - List of project permission per group | Gathering Interest | 1,017 | 561 | 2019-04-30 |
| JRACLOUD-68146 | Need to export all the project permissions assigned to users to Excel or CSV file | Gathering Interest | 51 | 55 | 2017-11-29 |
| JRACLOUD-68267 | Jira audit log retention period needs to be increased | Gathering Interest | 233 | 164 | 2017-12-13 |
| JRACLOUD-82539 | Ability to use Atlassian teams as an access level / permissions group | Gathering Interest | 53 | n/r | n/r |
| JRACLOUD-60418 | List of users in a project role | Gathering Interest | 49 | n/r | n/r |
| JRACLOUD-76848 | Provide a detailed dynamic permissions report | Gathering Interest | 41 | n/r | n/r |
| JRACLOUD-78623 | Provide report of permission schemes and associated users/groups | Gathering Interest | 27 | n/r | n/r |

(n/r = not retrieved.) The owner's figure of 560 watchers for JRACLOUD-71967 is 561 today. The "522 support references" figure was not exposed by the public API and is **unverified**. Votes across different tickets are not unique people.

Public Atlassian Community threads in which administrators ask for the same capability (URLs from search results; dates and answers not individually verified): "How do i see which projects a Group has access/permissions/roles assigned to" (qaq-p/1926811), "How to Export of Users per Project?" (qaq-p/2288305), "How can I find all Jira projects that are visible to 'Any logged-in user'..." (discussion 3077955), "Query for all Jira Projects that have specific User-Group" (qaq-p/1824249), "How can I produce an Audit Report for user access in Jira" (qaq-p/1318284), "How do I get a list of all Permission Schemes and the projects associated with it via API?" (qaq-p/2648422). Community answers repeatedly point to manual checks, scripts or third-party apps.

**Inference:** group-to-project access, export of permissions and role membership are real, long-standing, unmet needs. That is category demand, not willingness to pay for FirstTry.

## 4. Competitors (VERIFIED, public Marketplace listing data, `totalInstalls` as shown)

| App | Vendor | Public installs | Reviews | Claim (listing tagline) |
|---|---|---|---|---|
| User Management for Jira (bulk and timed inactive users) | TechTime | 812 | 25 | user management, compliance |
| User/Group Export and License Optimizer | Aety admin apps | 742 | 18 | user and group export (JSON, XML, CSV, XLSX) |
| Doctor Pro: Audit, Optimize and Manage Configuration | AppForge.ai | 161 | 10 | configuration audit |
| Project Access Review for Jira Cloud | Akeles Consulting | 75 | 1 | regular project access reviews |
| AuditAdmin for Jira (Access, Users, Groups, Roles) | MOY Apps | 10 | 2 | global permissions, access, groups, roles |
| Access Reviewer360 | miniOrange | 8 | 0 | project access, roles, SOC 2 / ISO 27001 reviews |
| Access Assertions: User Access Review and Permission Audit | Mickel Samuel | 3 | 0 | who can see and administer every project, nightly |
| Access Audit Pro | ANB Technologies | 1 | 2 | access audit |
| **FirstTry - Audit Evidence for Jira (ours)** | FirstTry Solutions | 4 | 0 | governance snapshots, verifiable evidence |

Several dedicated access-review apps exist with very small install bases (1 to 75), which confirms the owner's observation: the category is real, and almost nobody has scale. Larger installs sit in adjacent user-management and export apps. Competitor capability beyond the tagline was not independently tested.

## 5. What could not be obtained
- **Prospects (30 organisations):** not produced. The session network allowlist blocks the Atlassian Partner Directory and consultancy/vendor websites (only developer.atlassian.com, jira.atlassian.com, community.atlassian.com, marketplace.atlassian.com, api.atlassian.com and a few others are reachable), so no organisation could be verified from its own public page. Two organisations surfaced by search with relevant service pages (Deviniti: Jira Cloud security compliance services; A360A Consulting: Atlassian administration consulting) are **candidates only** and are not counted as qualified. See VALIDATION_CAMPAIGN.md for the sourcing plan.
- Search Console data for OpsIQ/FirstTry web properties: not accessed.
- Listing page views and traffic: the reporting API exposes no listing-view endpoint.
- Absolute search volumes: not provided by the API.
