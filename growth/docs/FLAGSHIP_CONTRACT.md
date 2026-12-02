# Flagship: FirstTry Access Check (product contract)

**Promise (provisional):** Understand who can access your Jira projects and why, find open or broad access, export evidence, and confirm on the next check that fixes worked.

## Ranked requirements (demand x feasibility x differentiation x cost)

| # | Requirement | Buyer demand (verified) | Feasible with current scopes | Competitors | Cost | Status |
|---|---|---|---|---|---|---|
| 1 | Group-to-project access (direct and via role) | JRACLOUD-71967 (1,017 votes), 60418, 78623 | Yes (`read:jira-work`, as the invoking administrator) | few cover it fully | 4 calls per project | **Built** (company-managed; team-managed indicative) |
| 2 | Public (anonymous) and any-logged-in Browse grants | community threads, security reviews | Yes (scheme grants) | common | included in 1 | **Built** |
| 3 | CSV export of grants, projects, findings | JRACLOUD-68146 (51) | Yes | common | none | **Built** (Evidence Pack v3) |
| 4 | Recheck after remediation (resolved / new / still present) | audit repeat cycles | Yes (snapshot history) | rare | storage only | **Built** (finding id + project key) |
| 5 | Administrator groups | audit asks | Partly: by group name (approximate) | common | 1 call per user | Built, labelled approximate |
| 6 | Per-user effective access ("why can this person see X") | community threads | **No** without new scopes or personal data (group membership expansion needs `manage:jira-configuration`) | the claim made by competitors; not verified | high | **Deferred** (needs owner authorisation: scope change = major version) |
| 7 | Team-managed project access settings | gap in Atlassian APIs | Not documented | none | - | Not available; stated |
| 8 | Issue-level security, nested groups, dynamic holders | rare | No | - | - | Not available; stated |

## Finding contract
Every finding states: what was detected; where it applies (project keys); why it exists (the grant); authoritative evidence (endpoint names); limitations; suggested investigation (Jira administration path); and whether a later assessment confirms resolution (finding id + project key compared between assessments). Configuration changes remain under administrator control; nothing is revoked automatically.

## API and permission requirements
Current manifest scopes are sufficient and **unchanged**: `read:jira-user`, `read:jira-work`, `storage:app`. Endpoints: `GET /permissionscheme?expand=all`, `GET /project/{key}/permissionscheme`, `GET /project/{key}/role`, `GET /project/{key}/role/{id}` (the last three need the caller to hold Administer Jira or Administer Projects, so they run as the invoking administrator via `asUser`; without it the check reports NOT EVALUATED with the HTTP status). Adding a `jira:adminPage` module did not require consent on the development installation (observed: installation stayed Up-to-date); Atlassian's versions page does not list module additions as major changes.

## Verified on the demo site (2026-12-02)
25 of 25 projects evaluated; 22 permission schemes read; 145 calls; results match an independent derivation (14 projects with any-logged-in Browse, 2 with direct user grants, 5 team-managed; role actors for sampled projects match). Team-managed projects returned a scheme on that site although Atlassian does not document it.

## Not claimed
Complete effective-permission resolution; individual-level access explanations; Atlassian-certified security assessment; guaranteed scan duration (not measured in Forge for this build).
