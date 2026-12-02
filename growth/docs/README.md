# FirstTry growth assets (free, standalone, no tracking)

| Asset | Path | Status |
|---|---|---|
| Offline evidence-pack verifier (browser, no upload, network blocked by CSP) | `verifier/index.html` | Tested against 15 fixtures in Chromium; verdicts equal the Node verifier on every fixture; zero external requests; fetch blocked |
| Permission grants explainer (educational, no Jira connection) | `permission-checker/index.html` | Built; content review by owner pending |
| Jira Access Review Workbook | `workbook/Jira-Access-Review-Workbook.xlsx` | Built; recalculated in LibreOffice without errors |
| Synthetic demo (real FirstTry UI, recorded synthetic results) | `demo/index.html` | Built; run in Chromium at 1280 and 375 px: no horizontal overflow, no console errors, no external requests |
| Screenshots (synthetic) | `screens/` | Captured from the demo |
| Guides (7) | `guides/` | Written; commands run against a test site |
| Documents | `docs/` | Market evidence, flagship contract, listing draft, validation plan, cost model, trust status, acquisition |

Nothing here is published. Placement (OpsIQ site vs this repository's Pages site) is an owner decision; each page is a single self-contained file.
Regenerating the demo fixtures: run the real resolvers against a Jira double (see `tests/ci/customer_workflow_journey.test.ts` for the pattern) and rewrite the recorded build identifier to match the bundled UI.
