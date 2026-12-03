# Staging evidence record (public Marketplace app, staging environment) - 3 December 2026

Source: forge logs -e staging for app 21f0bae2-05f4-49ab-96a6-cc4f245bde86 (manifest id of the request), 240 lines, 14:36:15Z to 15:00:56Z. Staging environment b4f77793-245c-413b-805f-50a3576ecb79 (key staging, verified earlier through the Forge GraphQL API; the CLI log output does not print the environment id). This is staging evidence for the public application, not the separate development application 59d86182.

| Item | Observed |
|---|---|
| Build identity (backend) | buildSha ab65b5be0eb8, build time 2026-12-03T08:07:32Z; package version label 2.14.0 (the Forge deployment version is 2.0.0: two different labels) |
| Build identity (UI) | ui_git_sha ab65b5be0eb8677140e7d6c5a98e395cfc89aea6 (full), uiShort ab65b5b; no footer warning; UI bundle hash reported UNAVAILABLE by the UI, so asset bytes are proven only by the deployed overlay digest 85084d0fdd6f8aa8e52506a11f11717f3e13008fcab4edb4919e403d60e93cbb (two overlay copies identical) |
| Collection 1 | invocation 30139062-a209-4faf-b040-c4d9f3e14e64, RUN_ACCESS_REVIEW, 14:36:37.43 to 14:36:48.44Z (11.0 s), snapshot ft:snapshot:governance:1796308608141, chain index 0 |
| Collection 2 | invocation 78aa6736-f440-42cd-8d92-8b1670cbe1f9, 14:36:54.43 to 14:37:03.09Z (8.7 s), snapshot ft:snapshot:governance:1796308622780 created 2026-12-03T14:37:02.780Z (= the "Evidence collected 14:37 UTC" on the owner screenshot), chain index 1; 216 users fetched in 0.76 s; 25 projects; 20 administrator-group members; 12 external; grants status EVALUATED projects=25/25 findings=4; 0 public projects; risk score 0.243 |
| Persistence | later dashboard invocations 6007580d-ee6e-41b7-864c-64f0946cf9bf (14:37:06) and 1c22d5f3-9af8-4d95-94ea-0aa2597e9d29 (15:00:56) returned AVAILABLE for snapshot 1796308622780 with export gate OK and a 64-character canonical hash |
| Log privacy | 0 matches in 240 lines for email addresses, accountId, displayName or account-id prefixes (one session; not a guarantee) |
| Jira call count | not recorded by this build (no marker) |
| Cost | no usage or billing API reachable; not measured |
| Export | no export or pack-generated invocation up to 15:00:56Z; the ZIP has not been received; no second scan is needed: Download Evidence Pack on the existing snapshot |
| Admin vs non-admin | only an administrator session is evidenced; non-admin behaviour is simulated in tests only |
| Findings reconciliation | owner screenshot (216 accounts, 25 projects, 14 projects with broad signed-in Browse grants, 2 with individual-user grants, 12 customer portal accounts, 2 unevaluated checks) agrees with the log totals (216, 25, 12, 25/25 evaluated). An independent Jira REST re-derivation was not possible this round (the demo site is not reachable through the available Atlassian connector); a derivation on the same collector code was done earlier on the development application's site (215 accounts then) |
