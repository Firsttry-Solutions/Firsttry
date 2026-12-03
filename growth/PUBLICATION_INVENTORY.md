# Publication inventory (PREPARED; nothing is authorised for publication)

`growth/publish/` is the ONLY directory intended for a website PR. Everything else under `growth/` stays internal.

| Asset | Path in publish/ | Notes / conditions |
|---|---|---|
| Offline evidence verifier | tools/offline-verifier/index.html | Self-contained; CSP blocks all network; limits stated on page. Claim "processed locally, never uploaded" is backed by test evidence (see below). |
| Permission grants explainer | tools/permission-explainer/index.html | Educational; no Jira connection; no claim of live assessment. |
| Access-review workbook | downloads/Jira-Access-Review-Workbook.xlsx | Free template; works without FirstTry. |
| Synthetic demo | demo/ (index.html, app.js, css, fixtures.js) | Banner states SYNTHETIC; fictional "Acme Synthetic Ltd"; real UI bundle. Must be regenerated if the product UI changes. |
| Approved sample evidence package | downloads/synthetic-sample-evidence-pack.zip | Synthetic data only; passes the verifier. The "before remediation" pack is internal. |
| Guides (7) | guides/*.md | Priority entry points: 01 (group access), 02 (export permissions), 04 (public/anonymous and broad access). Rendered by the website. |
| Product screenshots | screenshots/*.png | Real UI, synthetic data; must carry the caption "synthetic data". |

## Excluded (never publish)
`verifier/fixtures/*` (malformed archives, a ZIP-bomb fixture, tampered packs), `verifier/tests/`, `docs/` (market evidence, cost model, validation plan, trust status), `demo/synthetic-sample-evidence-pack-before-remediation.zip`, `demo/fixtures.json` (not present), `screens/` desktop-1/mobile-1/2/desktop-3 working captures, any acquisition record, `tests`/tooling.

## Verification of claims (run `bash growth/publish/verify_publish_set.sh`)
Static checks: no forbidden files in publish/; HTML tools contain no fetch/XMLHttpRequest/WebSocket/sendBeacon/EventSource/importScripts and no external script/style/img/iframe URLs; each tool carries a CSP meta with `connect-src 'none'` (verifier, explainer) ; every guide link and image reference resolves inside the set or to an `https://` reference; sample pack verifies with the Node verifier (if available). Dynamic checks (Chromium): see growth/verifier/tests/browser_verifier_parity.cjs (15 fixtures, fetch blocked, zero external requests).

## Website integration (OpsIQ repository): BLOCKED on a fact
The task assumes an existing opsiq.solutions/firsttry-evidence product area. In the checked-out OpsIQ repository (arnab-netizen/OPsIq, main 27e4000 plus branch fix/transactional-reply-to) there is **no FirstTry route, content or sitemap entry** (no occurrence of "firsttry" under src, content or public), and opsiq.solutions is not reachable from the automation network, so the live site could not be inspected. A separately reviewable website PR needs the owner to confirm where that area lives (another branch, another repository or a not-yet-created route). The OpsIQ repository also has its own CLAUDE.md gates (tsc, build, vitest, lint, response format) that apply to that PR. Until confirmed, the publish/ set is the handover artefact. Headers, sitemap, canonical URLs, analytics separation (utm_campaign prefix ft_), accessibility and link checks are listed for that PR; none could be run against a site that does not contain the pages.
