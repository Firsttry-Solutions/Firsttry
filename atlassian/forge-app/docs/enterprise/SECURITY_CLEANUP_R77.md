# Security cleanup r77 (tree only; no history rewrite)

No credential or PII values are recorded here. Classification source: firsttry-private/r77/security/secret_history_triage.md.

| Removed / changed path | Class | Action |
|---|---|---|
| audit_artifacts/repo_audit/_raw/rg_secrets.txt | GENUINE_CREDENTIAL (cloud storage secret key, status of revocation UNKNOWN) | git rm; README/manifest lines updated; .gitignore + guard |
| .playwright-smoke-artifacts/smoke_trace.zip | EXPIRED_TOKEN + PII (session token, email/accountId) | git rm; directory ignored (e2e/scripts/auth_smoke.mjs still writes locally, now untracked) |
| .playwright-smoke-artifacts/smoke_screenshot.png | possible PII (same capture) | git rm |
| tests/credibility/gap1_pii_logging.test.ts | UNRESOLVED (24-hex accountId, real vs synthetic unproven) | value replaced by a synthetic constant (2 places) |

Guard: tools/security/forbidden_tracked_paths.sh (pre-commit via .githooks/pre-commit) and tests/security/forbidden_tracked_artifacts.test.ts (CI).

Not done (owner decisions): credential revocation/rotation, access-log review, history purge. Values remain reachable in git history and public refs; rotation is the real control.
