# Lane 5 scale harness (`tests/support/scale`)

Deterministic, fully local simulation of one Forge installation so the real FirstTry code paths can be run at SMALL / MEDIUM / LARGE / XL tenant sizes
under the documented platform limits. No network, no real clock, no real Jira, no secrets, no spend. Spec: `r64_capacity_economics_model.md` section 3
and `r64_scheduled_execution_feasibility.md` section 2.

Files are `.mts` on purpose: the repository's vitest config treats every `tests/**/*.ts` as a test file, and a helper without tests fails as "no test
suite". `.mts` files are imported explicitly (`import ... from '../support/scale/index.mts'`) and are never collected.

## Use

```ts
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/api', async () => (await import('../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/resolver', () => resolverMock());                       // product.mts

vi.useFakeTimers({ toFake: ['Date'] });                                 // never fake setImmediate: the virtual-time driver needs it
H.world = createWorld({ tenant: 'medium', onTick: (ms) => vi.setSystemTime(ms) });
const r = await runReview(H.world, 'ui');                               // product.mts: the real RUN_ACCESS_REVIEW path, 25 s limit
H.world.meter.jira.calls / .points ; H.world.kvs.rawKeys('ft:') ; H.world.faults.failWrite(4, { when: 'before' })
```

## Exports (`index.mts`)

| Export | What it is |
|---|---|
| `createWorld(opts)` | clock + invocation runner + meter + faults + tenant + fake Jira + fake KVS (+ `world.queue(consumer)`); `world.runUi / runAsync / run` |
| `generateTenant(specOrClass, { seed })`, `mutateTenant` | deterministic tenant by index (users, groups, projects, roles, schemes, grants, planted findings) with ground truth in `tenant.expected`; `fixtureDigest()` proves T10 |
| `SIZE_CLASSES`, `STAGING_REFERENCE_SPEC`, `customSpec` | class volumes; the measured hosted staging site; derived custom sizes |
| `FakeJira`, `JiraQuotaPool`, `STAGING_LATENCY`, `scaleLatency`, `pointsOf` | the 8 collector endpoints; points quota (hourly, shareable between tenants); 429 + Retry-After to the next UTC hour; burst limit; latency profile calibrated on the staging run |
| `FakeKvs`, `KvsError`, `kvsModuleOf` | KVS + Custom Entity Store: value 240 KiB, key length, TTL, transactions (25 ops, 4 MB, each key once), rate (4,000 units/min, 1,000/s), query page size, expired-but-unswept records, FAIL_IF_EXISTS, conditional entity transactions; every write numbered |
| `FakeQueue` | async-events queue: 50 events / 200 KB per push, 100 KB per event, 500 events/min, retryData 4 KB, 1,000 cyclic pushes; at-least-once, duplicate delivery, retry |
| `InvocationRunner`, `PlatformKilledError` | 25 s UI / 900 s async limit; a killed function can make no further platform call, its return value is discarded, applied writes stay applied; 5 MB response limit |
| `VirtualClock` | virtual time; concurrent calls overlap; `run(promise \| () => promise)` drives time; `autoDrive` for direct calls from tests |
| `FaultPlan` (`world.faults`) | `jiraFault` (429, 5xx, timeout, truncated, malformed, duplicate, empty-not-last), `failWrite(n, { when })`, `killAfterWrite(n)`, `killBeforeWrite(n)`, `failRead(n)`, `duplicateDelivery(n)`; `unfired()` reports rules that never happened |
| `PLATFORM_LIMITS`, `limitProvenance()` | every limit with its provenance: DOC (cited) or ASSUMPTION (stand-in, re-read before relying on it) |
| `product.mts` | drives the shipped resolvers: `runReview`, `dashboard`, `exportPack`, `deleteEverything`, `stateOf`, `warmUp` |

## Rules

* Preload lazy imports (`warmUp()`): a first `await import()` is real I/O, which looks idle to the virtual-time driver.
* Doubles that await latency must run inside `world.run*` / `clock.run(...)` (or a world created with `autoDrive: true`).
* To start several invocations that must overlap, pass a factory: `world.clock.run(() => Promise.all([...]))`.
* A result obtained here is MODEL or REPRODUCED (a deterministic test), never HOSTED. Limits marked ASSUMPTION in `limits.mts` carry through to the result.
* No error is swallowed anywhere in the harness (the repository's silent-failure audit forbids catch-and-continue).
