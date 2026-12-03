# FirstTry search reporting: reuse of the existing Search Console mechanism (plan; nothing executed here)

Evidence: OpsIQ Actions run 45777310513 (workflow `.github/workflows/gsc-readonly-probe.yml`, Workload Identity Federation): WIF_AUTHENTICATION=PASS, TARGET_PROPERTY_FOUND=YES, PROPERTY_READ_PERMISSION=VERIFIED, SEARCH_ANALYTICS_HTTP_STATUS=200, ROWS_PRESENT, URL inspection PASS. No new key is requested. This session has no Google credential and does not need one.

## Design
1. **Authentication stays in GitHub Actions (WIF).** The probe runs only from `main` (attribute condition), so a FirstTry report is a new workflow file in the OpsIQ repository using the same provider and service account, read-only scope `webmasters.readonly`. It is added through a normal PR and runs after merge (website PR #739 is not merged; no run is claimed).
2. **Separation from the ingestion database credential.** The report job needs only the WIF token; it must not receive `DATABASE_URL`. Ingestion into `search_console_metrics` (existing job) keeps its own secret; FirstTry reporting reads that table only if the owner later wants history, otherwise the report is aggregate-only output in the job summary.
3. **FirstTry filter.** Search Analytics query with `dimensionFilterGroups` page `contains` `/firsttry-evidence`, dimensions `page,query`, 28/90-day windows. Output: clicks, impressions, CTR, position per page; no raw query text is committed because the repository is public: the job summary prints aggregates and top-N queries only in the (access-controlled) run log, never in artifacts or commits.
4. **Attribution.** Site-side campaign tagging uses the `ft_` utm_campaign prefix (already separate from OpsIQ); Search Console shows organic only and does not mix with it.
5. **Manual dispatch only**, no schedule (consistent with the removal of unused scheduled execution).

## Not done / owner-only
Merge of the website PR; adding the workflow file; first dispatch from `main`; sitemap submission of the new URLs in Search Console (interactive).
