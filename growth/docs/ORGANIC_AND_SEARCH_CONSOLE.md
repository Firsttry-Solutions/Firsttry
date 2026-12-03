# Organic acquisition priorities and Search Console status (2026-12-03)

## Three entry points (guides in growth/publish/guides/)
1. **Find every Jira project a group can access** -> guide 01 (manual UI + API method with tested jq), links to the free explainer and the group-to-project export in FirstTry.
2. **Export Jira project permissions to CSV** -> guide 02 (tested jq/curl export of scheme grants and project-to-scheme), links to the workbook and the CSV tables in the Evidence Pack.
3. **Find projects with anonymous or broad access** -> guide 04 (grants to Anyone, Any logged-in user, tested jq), links to the explainer and the FirstTry finding.
Each guide is a complete manual solution first and mentions FirstTry once as an optional shortcut with the disclosure line. No further articles until these show impressions.

## Demand evidence to cite honestly
JRACLOUD-71967 (1,017 votes) is a public request that these guides answer. Do not post in feature-request threads or Community; if the owner answers questions there, disclose affiliation and link only when it solves the stated problem.

## Search Console
- Infrastructure exists in the OpsIQ repository (`scripts/ingest-search-console.ts`, `src/lib/integrations/search-console.ts`, migration `add_search_console_metrics`) but is **not wired to a schedule and needs a credential** (`GSC_SERVICE_ACCOUNT_KEY_JSON` / `GSC_ACCESS_TOKEN`) after the owner's GCP setup (docs/opsiq/product/GSC_INTEGRATION_SETUP.md). Default property `sc-domain:opsiq.solutions`.
- In this environment: no Google credential (`gcloud auth list`: none), and `searchconsole.googleapis.com` is not on the network allowlist. **Access status: NOT AVAILABLE; owner action required** (credential + enabling the schedule).
- Separate FirstTry reporting definition once access exists: filter by page prefix `/firsttry-evidence` (and `/resources/jira-*` if guides live there) and group by query, page, device; store with `utm_campaign` prefix `ft_` for first-party attribution; report beside, not mixed with, OpsIQ totals.
- The OpsIQ repository currently has **no FirstTry route or content** (no "firsttry" under src, content or public on main or the working branch) and opsiq.solutions cannot be reached from here: the "existing product area" must be confirmed by the owner before a website PR (see PUBLICATION_INVENTORY.md).
