# Logging and legacy monitoring remediation (R77, LMR-01)

Status: LOCAL_PROVEN on the branch `dev/r77-logging-monitoring-remediation` (cut from `dev/r77-lineage-int`). Nothing here is a hosted or customer observation. No customer installation was touched and no inventory or deletion was invoked against any installation.

## 1. Findings against production 3.0.0 and where each one stood on this lineage

| ID | Finding | Where |
|---|---|---|
| D1 | raw tenant key in `getStatusSnapshot` logs | `resolvers/getStatusSnapshot.ts` |
| D2 | `tenantKey.substring(0,12)` logged under the name `tenantKeyHash` | `resolvers/ensureFirstSnapshot.ts` (3 sites) |
| D3 | 8-hex prefixes of the administrator-binding hash (`tokenRef`, `storedRef`) and of the dataset fingerprint logged | `resolvers/ft_deleteSnapshots_v1.ts` |
| D4 | administrator-entered `attemptedDomains` logged | removed `resolvers/phase2_config.ts` |
| D5 | UI log relay not administrator-gated, no length cap on marker / ui_git_sha / ui_req_id, `extra` (up to 500 chars) logged | `gadget-resolver.ts` `ft_uiLogRelay_v1` |
| D6 | legacy monitoring resolvers `getMonitoringConfig` / `saveMonitoringConfig` (plain-KVS `phase2.config.webhooks`, no TTL, returns the stored webhook) | `gadget-resolver.ts`, removed `phase2_config.ts` |
| D7 | unused UI page `ui/adminConfig.tsx` | removed |
| D8 | handler passes `req` (not `req.payload`) to `saveMonitoringConfig` | moot: handler removed |
| D9 | raw exception objects / messages, raw tenant identifiers and raw request objects in 200+ `console.*` calls (static count, section 6) | many files |

Note on D6: on production 3.0.0 and on every successor both monitoring resolvers are already wrapped in `adminOnly` (verified at the cited lines); the defect is the retained credential store and its read-back, not an open gate.

## 2. Central safe-log helper (`src/shared/safeLog.ts`)

* Closed set of field names (`SAFE_LOG_ALLOWED_KEYS`); anything else is dropped and only counted (`dropped`).
* Values are numbers, booleans or strings of at most 64 characters from `[A-Za-z0-9_.:-]`; any other string is replaced by `INVALID`, never echoed. Objects, arrays, functions, symbols and bigint become `INVALID`. A hostile getter or proxy cannot make logging throw.
* Event names are fixed UPPER_SNAKE tokens; anything else becomes `LOG_EVENT_INVALID`.
* `tenantRef(tenantKey)`: 12 hex characters of HMAC-SHA256 under a key, never a prefix, never a plain hash of the tenant key, never derived from an administrator binding. Key: Forge variable `FT_LOG_PSEUDONYM_KEY` (at least 16 characters). Without it a per-runtime-instance random key is used: refs correlate only within one warm instance and are never reversible. **Owner action (not done here): set the Forge variable to make refs stable across invocations.**
* `errorFields(e)` / `safeLogError`: class name and a pattern-checked `code` only; the message, stack and cause are never logged. `safeToken(v)` reduces caller-supplied identifiers.
* `emitResolverErrorLog` no longer logs the free-text message (only the stable `error_code`) and validates `ui_req_id`.

The unkeyed `tenantKeyHash` (12 hex of SHA-256) still exists as a **response / proof field** (`resolveTenantKey`, `getBuildInfo`); it is no longer logged. Changing it is a response-contract change and is recorded as a residual, not done.

## 3. Mechanical reduction of existing call sites

Every `console.*` call that passed a raw tenant identifier, a raw caught error, an error message string or a raw request was rewritten to `tenantRef(x)` / `errorFields(e)` (about 100 files; behaviour is unchanged apart from the log content). The raw upgrade event (`lifecycle/upgraded.ts`), caller-controlled request key names and correlation / request ids (`gadget-resolver.ts`) are no longer logged raw.

Ratchet (`tests/ci/log_hygiene_ratchet_r77.test.ts`, scanner `tools/log_hygiene_scan.mjs`, AST based): rules TENANT_RAW, ERROR_RAW, REQUEST_RAW, HASH_MISLABEL; the committed baseline `tests/ci/log_hygiene_baseline_r77.json` is **empty** and may not be exceeded or be below actual. There is no suppression comment, ignore list or allowlist (asserted by the test). Limits of the scanner: it inspects `console.*` calls only (not logs routed through other helpers such as `emitResolverErrorLog`, covered by their own tests) and recognises error variables by name; a differently named error variable is not detected.

## 4. UI log relay: secured, not removed

`ft_uiLogRelay_v1` is used by the shipped UI bundle for proof markers, and the dist invoke-allowlist gate and `tests/ui_prod_runtime_proof_markers_contract.test.ts` require it, so it is **secured** (no UI rebuild needed):

* registered through `adminOnly` (and re-checked inside the handler); a non-administrator or a failed permission check is refused and nothing from the payload is logged;
* strict schema (`src/shared/uiRelayValidation.ts`): marker from a closed enumeration of the eight markers the UI emits; `ui_git_sha` lowercase hex 7..64 or `UNSET`; `ui_req_id` of the form `ui_<digits>_<hex>` (at most 40 characters); any unknown top-level key, non-object payload or payload over 8192 bytes is rejected; the legacy nested `{payload:{payload}}` shape is no longer accepted;
* `extra` (accepted so deployed bundles keep working) is discarded and never logged; no free text reaches the log.

Consequence to disclose: a non-administrator viewing the dashboard no longer produces relay lines (the relay is diagnostic only). Removing the relay and its UI calls instead is an option for a later UI-rebuild batch (requirement row LMR-02).

## 5. Legacy monitoring resolver: removed; inventory and procedure

Removed from the shipped runtime: resolvers `getMonitoringConfig`, `saveMonitoringConfig`, module `resolvers/phase2_config.ts`, page `ui/adminConfig.tsx`, and their rows in the resolver classification, audit policy, audited keys, caller classification, URL allowlist and trust text.

Legacy key families (written only by earlier versions): `phase2.config.webhooks` (JSON with `allowedDomains` and the Slack and generic webhook URLs, no TTL) and `phase2.config.allowedDomains` (read by the unmounted continuous-drift detector; no shipped writer found). `LEGACY_MONITORING_EXACT_KEYS` (`src/domain/enterprise/legacyMonitoringInventory.ts`) is the single constant feeding the existing delete-all engine (`POINTER_KEYS`, `LEGACY_POINTER_KEYS`, `STORAGE_REGISTRY`, `DELETION_COVERAGE`); `phase2.config.allowedDomains` was previously **not** covered by delete-all and now is. No new legacy family row was added to `legacyStorageFamilies.ts`: the monitoring keys are exact pointer rows like the other legacy pointers, and adding a family would have required re-deriving the R77 family inventories without any new behaviour.

`inventoryLegacyMonitoringConfig(reader)`: read-only (`get` of the two exact keys only), returns presence, shape, domain count, whether a Slack / generic webhook is set, approximate size and a recommended action; never a value, never an error message. Not called by any shipped code (asserted).

Procedure (`LEGACY_MONITORING_PROCEDURE`; **not executed**; needs owner approval of a named installation):

1. Owner approves a named installation.
2. The administrator runs the inventory (read-only).
3. Any stored webhook is treated as a credential to rotate at the provider; the app cannot rotate it and it may already have appeared in earlier logs or storage.
4. The administrator runs the existing delete-all PREVIEW then CONFIRM (`ft_deleteSnapshots_v1`: confirmation bound to the administrator, verified deletion, signed receipt).
5. The administrator reruns the inventory and expects `recordsFound = 0`.

Unmounted code still reading the key: `continuous-drift/scheduled.ts` and `detector.ts` (no manifest module loads them; `alerting.ts` sends nothing). They are read-only and stay as inert source until a later removal.

## 6. Replacement mapping and gap

| Removed capability | Existing secure surface in this lineage | Status |
|---|---|---|
| Admin-entered domain allow-list | none was ever consumed by a shipped path | no replacement needed |
| Slack / generic webhook alert delivery | none: the manifest declares no external egress; `continuous-drift/alerting.ts` is a documented no-op; `domain/enterprise/briefing/delivery.ts` is in-product only (`BRIEFING_DELIVERY_OPTIONS.md`) | **GAP**: requirement row LMR-03 (external alert / notification delivery); needs owner approval of egress, a stored-credential design (secret store, not plain KVS) and a privacy review. Not invented here |
| In-product drift / change visibility | enterprise modules (changes since review, governance views, briefing) are untouched | preserved |

No other enterprise notification module was removed.

## 7. Lineage table (static check, nothing modified)

`git grep` and the scanner at each tree: 4628a279 (production 3.0.0), 2b649016 (lineage-int head before this change), f66c46ce (write-caps head), a6de5b14 (8h tree), 9c9a196b (Hotfix4). C = contains, L = lacks.

| Defect | 4628a279 | 2b649016 | f66c46ce | a6de5b14 | 9c9a196b | this branch |
|---|---|---|---|---|---|---|
| D1 raw tenantKey in getStatusSnapshot (L125, L134) | C | C | C | C | C | L |
| D2 prefix labelled hash (ensureFirstSnapshot, 3 sites) | C | C | C | C | C | L |
| D3 tokenRef / storedRef / fingerprintRef logged | C | C | C | C | C | L |
| D4 attemptedDomains logged | C | C | C | C | C | L (module removed) |
| D5 relay not admin-gated, extra logged, no caps | C | C | C | C | C | L |
| D6 monitoring resolvers + credential store | C | C | C | C | C | L (resolvers removed; legacy data inventoried) |
| D7 adminConfig.tsx present | C | C | C | C | C | L |
| D8 handler passes req | C | C | C | C | C | L |
| D9 scanner totals ERROR_RAW / TENANT_RAW / REQUEST_RAW / HASH_MISLABEL | 242 / 52 / 2 / 3 | 245 / 52 / 2 / 3 | 245 / 52 / 2 / 3 | 243 / 52 / 2 / 3 | 241 / 52 / 2 / 3 | 0 / 0 / 0 / 0 |

Every maintained lineage contains every defect; none is fixed there. Production 3.0.0 is affected for customers with the app installed (the logs are in the customer's Forge log stream; the credential record exists only if an administrator saved a configuration, no UI page that saves it is mounted in this lineage, but earlier versions or a direct invoke may have written one: whether any record exists is UNKNOWN until an owner-approved inventory runs).

## 8. Tests

`tests/logging/safeLog_hostile_r77.test.ts` (secret / e-mail / account injection, excessive payloads, hostile objects, tenantRef properties and cross-tenant distinctness), `ui_relay_hostile_r77.test.ts` (non-admin, failed check, forged hints, injection, oversize, nested shape, enumeration vs the shipped UI), `legacy_monitoring_inventory_r77.test.ts` (removal, value-free inventory, storage failure, hostile stored shapes, only the two exact keys read, delete-all coverage reuse), `delete_logs_r77.test.ts`, `resolver_logs_r77.test.ts` (storage failure carrying a secret / e-mail / tenant key, two tenants), `tests/ci/log_hygiene_ratchet_r77.test.ts` (static ratchet with negative controls), and the delete-all test extended to both legacy keys.

## 9. Residuals

LMR-02 remove the relay and its UI calls in a UI-rebuild batch; LMR-03 external alert delivery gap; set `FT_LOG_PSEUDONYM_KEY`; the unkeyed `tenantKeyHash` response field; the scanner covers `console.*` only; owner-approved inventory and deletion on named installations; hosted verification that Forge log lines match.
