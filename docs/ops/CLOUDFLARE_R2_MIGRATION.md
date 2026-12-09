# Cloudflare / R2 dependency audit and replacement runbook

Status key: VERIFIED (seen in repo/tools) · INFERRED · UNKNOWN. No credential values appear here.

## 1. Actual dependencies (repo scan, all branches/history)
| Item | Status | Detail |
|---|---|---|
| R2/S3 uploader | VERIFIED | `tools/ft_bench_s3.py`, called only from `tools/ft_bench_harness.py::_upload_to_s3`; optional, skips if boto3/env missing |
| Remote cache (Pro) | VERIFIED | `src/firsttry/cache/s3.py`, `run_swarm.py`; opt-in via `FT_S3_BUCKET`/`FT_S3_PREFIX` + `FIRSTTRY_REMOTE_CACHE=1`; falls back to local cache; uses default boto3 credential chain, no R2 endpoint config in repo |
| CI | VERIFIED | Only S3 workflow is `workflows-disabled/remote-cache-e2e.yml` (LocalStack, disabled). No active workflow references R2/Cloudflare secrets |
| Cloudflare as CDN in product | VERIFIED: none in code | `cdnjs.cloudflare.com` allowlist entry only (reviewer demo); subprocessor docs contradict each other (see report) |
| Bucket named `firsttry-bench` | UNKNOWN | String does not occur anywhere in repo or history; confirm in the Cloudflare dashboard |
| Customer data in bench bucket | INFERRED: no | Uploader writes benchmark JSON keyed by repo-hash; cannot be verified without listing the bucket (owner action) |
| Production dependency | VERIFIED: none in repo | Forge app / marketplace code have no R2 references. FirstTry runs fully with R2 unset |

## 2. Auth model
S3-compatible **SigV4** (boto3 `put_object`/`list_objects_v2`/`get_object`/`head_bucket`), endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, region `auto`. **Not** Cloudflare REST bearer auth.
- Claude Network Secrets inject a header (bearer) and cannot compute SigV4 signatures, so they do **not** fit this integration. Use only if a separate REST/management task is ever added.
- Use **GitHub Actions encrypted secrets** + the protected workflow `r2-bench-verify` (manual dispatch only).

## 3. Replacement configuration (separate names; legacy secrets untouched)
Create in the NEW Cloudflare account (business email):
1. R2 bucket (private, default location), e.g. `firsttry-bench-v2`. R2 free tier suffices; do not enable paid add-ons.
2. R2 API token: permission **Object Read & Write**, scope **this bucket only**, TTL e.g. 90 days, optional client-IP filter.
3. Note the S3 Access Key ID, Secret Access Key (shown once) and the account jurisdiction endpoint. Paste them ONLY into GitHub's secret form.

GitHub (repo `firsttry-solutions/firsttry`):
| Kind | Name | Value |
|---|---|---|
| Environment | `r2-bench-verify` | add yourself as required reviewer |
| Environment secret | `R2_BENCH_ACCESS_KEY_ID` | R2 access key id |
| Environment secret | `R2_BENCH_SECRET_ACCESS_KEY` | R2 secret |
| Environment secret | `R2_BENCH_ENDPOINT_URL` | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |
| Environment variable | `R2_BENCH_BUCKET` | bucket name |

Mobile links (open in browser, desktop-site mode may be needed):
- Cloudflare R2 tokens: https://dash.cloudflare.com/?to=/:account/r2/api-tokens
- Cloudflare R2 overview: https://dash.cloudflare.com/?to=/:account/r2/overview
- Token docs: https://developers.cloudflare.com/r2/api/tokens/
- GitHub environments: https://github.com/firsttry-solutions/firsttry/settings/environments
- GitHub secrets: https://github.com/firsttry-solutions/firsttry/settings/secrets/actions
- Run verification: https://github.com/firsttry-solutions/firsttry/actions/workflows/r2-bench-verify.yml

## 4. Verification (non-destructive)
- Offline fixture (no network/credentials): `python tools/r2_synthetic_check.py --local-dir ./bench_fixture --cleanup` — VERIFIED passing; also tested against a mocked S3 (moto) incl. SigV4 client path.
- Live: run workflow `r2-bench-verify`. It does head_bucket → put one synthetic JSON under `benchmarks/_synthetic/` → get + SHA-256 compare → list that prefix. `cleanup=true` removes only that object. Live result: NOT YET RUN (needs your secrets).
- Cutover proposal only after a green live run; the harness then needs `S3_*` set from the new secrets (names unchanged in code), which is a separate approved change.

## 5. Original-account compromise (owner procedure)
Treat the old credential as COMPROMISED until revoked in the original account and verified.
1. Do not use it for routine work. Same/different account: UNKNOWN until you can log in to both; compare Account IDs (dashboard → Account Home → ⋮ → Copy account ID) with the ID inside the old endpoint URL.
2. Recover login: https://dash.cloudflare.com/forgot-password for each candidate email; check Google/Apple/GitHub sign-in; else Cloudflare Support "account recovery".
3. When in: R2 → Manage API Tokens → delete the exposed token (this invalidates its S3 key). Then check Audit Log for unknown activity, list buckets/objects, rotate other tokens.
4. Verify revocation: a signed `head_bucket` with the OLD key must return 403 (do this only with the old key held by you, from a trusted shell; never in chat).
5. Remove old GitHub secrets only after step 4.
