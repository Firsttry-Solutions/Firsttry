# Acquisition infrastructure reuse and measurement (status 2026-12-02)

## Existing infrastructure found (OpsIQ repository, read-only inspection)
- `docs/opsiq/acquisition/ACQUISITION_POLICY.md` and `ACQUISITION_LEDGER.md`: standing policy (cold first-touch paused from opsiq.solutions; zero spend; evidence-only ledger with result classes NO EXPOSURE / EXPOSURE-NO TRAFFIC / TRAFFIC-NO CONVERSION / CONVERSION / INSUFFICIENT DATA / NOT MEASURED).
- First-party attribution on `beta_requests` (utm_*, landing_path, referrer_host); Vercel Web Analytics page views (Hobby: no custom events; UTM breakdown needs a paid plan and is not purchased); Search Console ingestion (`scripts/ingest-search-console.ts`, migration `add_search_console_metrics`); daily report cron; consent-gated Clarity analytics.
- Reuse plan: add FirstTry assets as new ledger rows with `utm_campaign` prefix `ft_` so FirstTry attribution is reported separately from OpsIQ; reuse the existing daily report for page views and Search Console clicks. **No new marketing automation is built.**
- The ledger itself warns that all pre-2026-11-20 accounts were owner test data: nothing from it may be counted as customer evidence.

## Marketplace-side measurement (VERIFIED available)
Weekly pull from the reporting API with the owner's API token: search appearances per product (`products/{addonKey}/search-keywords`), top-500 keyword shares, licences (counts by tier/status only), conversion and evaluation series, feedback metrics. Customer e-mail is not requested. This is an owner-run or token-authorised read-only job; it is **not scheduled** here and nothing was written to any external system.

## In-product measurement: deliberately none
No telemetry, pixel or external egress was added to the Forge app. Activation can be observed without egress from (a) Marketplace licences and evaluations, (b) the app's own Forge logs for installations the vendor can see, and (c) voluntary feedback from pilots. Adding egress changes the Marketplace data-egress/badge position and needs separate assessment and approval.

## Recurring work prepared (not executed)
Daily: Search Console impressions/clicks and page views for the ft_ pages. Weekly: Marketplace search appearances, licence counts by status, new evaluations, support enquiries to the contact mailbox, failures seen in Forge logs. Reviews only requested from pilots after a successful export, never incentivised.
