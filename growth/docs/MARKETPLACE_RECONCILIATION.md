# Marketplace zero-appearance reconciliation (2026-12-03)

**Result: the "0 appearances in 365 days" report was WRONG (my query error). The platform shows 8 appearances in 365 days and 0 in the last 90 days. No indexing or reporting defect is demonstrated, so no Atlassian support request is justified.** Sanitised raw responses: `evidence/` (developer and app identifiers replaced).

| Check | Method | Result |
|---|---|---|
| Correct product identifier | The official parameter is `{productId}`; the response maps the app key and a UUID to each other. Passing the key returned `allSearchAppearances: 0` with `productId` = the key and `addonKey` = the UUID (a different mapping); passing the **UUID** returned the real series. | Use the UUID. Earlier report superseded. |
| Developer-space identifier | Resolved from the vendor id with `GET /rest/3/developer-space/vendor/{vendorId}`; all calls returned HTTP 200 for it; an unknown product key returns 404, so the identifier and product are valid. | OK |
| Returned app identity | `addonName` "FirstTry - Audit Evidence for Jira", `addonKey` com.firsttry.audit-evidence-jira | OK |
| Windows | 30 d: 0; 90 d: 0; 365 d: 8; since 2026-03-01: 8 | 0 is an explicit zero in recent windows, not an empty/failed response |
| Partner-level vs app-level | `/search-keywords?aggregation=week|month`: total 8 searchAppearances, one add-on; app level: 8 | Reconciled (equal) |
| Marketplace vs embedded-Marketplace | `search-keywords-v2` source=marketplace and embedded-marketplace (top-500 share lists): no FirstTry-related keyword rows in either; `zero-search-results-keywords-v2` accepts only source=marketplace | No embedded coverage for this app |
| Appearance detail (365 d) | exact app key (2: 2026-03-15), exact app name (2: 2026-05-10, 2026-07-19), "firsttry" (1: 2026-03-22), "average time to first response" (1: 2026-05-31), "iso audit" cloud filter (1: 2026-06-07), "first citizens" (1: 2026-08-16) | Mostly brand/own searches; one relevant category query |
| Exact-name search | public Marketplace search: "FirstTry" returns the app at position 1; "firsttry audit evidence" position 1 | Visible |
| Publisher-name search | "FirstTry Solutions" position 4 of 50 (401 results) | Visible |
| Category keywords (cloud, Jira, first 50 results) | "audit evidence" 7; "audit evidence for jira" 7; "iso audit" 36; "governance snapshot" 41; **not in the top 50:** "access review", "jira access audit", "permission report", "group project access", "jira permissions export", "soc 2 jira" | Discoverable only for audit-evidence terms; absent for the access/permission terms the product is now about |
| Listing status | API `status: public`; `lastModified` 2026-02-20; `storesPersonalData: false`; category Jira Software; not archived | Published; metadata not updated since February |
| Partner verification / programs | vendor `programs.topVendor.status = not-requested`; no verification flag exposed by the public API | Not a Top Vendor; partner verification status not determinable from the public API |
| Indexing/reporting defect | The reporting numbers agree with public search visibility (appears for brand and "audit evidence" terms; one logged "iso audit" appearance) | **Not plausible**; no support request prepared |

**Reading:** the listing is public and findable by name and by "audit evidence" terms, but ranks outside the first 50 for access/permission terms, and recorded 0 appearances in the last 90 days. The relevant discovery defect is relevance/metadata (the live name, tagline and summary describe "governance snapshots", not access audit), which the revised listing addresses once approved. Do not edit the listing repeatedly to diagnose: the evidence does not point at a platform defect.
