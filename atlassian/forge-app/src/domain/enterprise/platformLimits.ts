/**
 * C5 SHARED PLATFORM LIMITS: the single source of invocation, KVS, queue, response and Jira-quota limits for every enterprise module and for the scale harness
 * (contract C5; R66 integration owner). Pure data: no I/O, no clock, no module state.
 *
 * Every limit carries its provenance. DOC = stated on an Atlassian page cited in r64_scheduled_execution_feasibility.md section 2 or
 * r64_capacity_economics_model.md section 1.1 (owner-confirmed against the official docs for the headline figures: UI invocation 25 s, async/scheduled 900 s,
 * KVS value 240 KiB, front-end response 5 MB, Jira 65,000 points/hour). ASSUMPTION = not stated by any source reached; the value is a stand-in chosen to be
 * conservative and MUST be re-read before a result that depends on it is treated as validated.
 *
 * Consumers import from here: collection policy (`COLLECTION_PLATFORM_LIMITS`), `KVS_VALUE_BUDGET_BYTES`, `EXPORT_RESPONSE_LIMIT_BYTES`, and the harness
 * (tests/support/scale/limits.mts re-exports this module). Per-test overrides: `defaultLimits({ kvsValueBytes: ... })`.
 */
export type LimitSource = 'DOC' | 'ASSUMPTION';

export const KIB = 1024;
export const MIB = 1024 * 1024;
const L = (value: number, source: LimitSource, ref: string) => ({ value, source, ref }) as const;

export const LIMIT_TABLE = {
  // ---- invocation ----------------------------------------------------------------------------------------------------------------------------
  uiInvocationMs: L(25_000, 'DOC', 'limits-invocation: UI modules invoked by Forge Remote 25 s (applicability to a Custom UI resolver is UNVERIFIED per feasibility section 2; owner confirmed 25 s)'),
  asyncInvocationMs: L(900_000, 'DOC', 'limits-invocation / async-events-api: async events and scheduled triggers up to 900 s (timeoutSeconds)'),
  asyncDefaultInvocationMs: L(55_000, 'DOC', 'scheduled-trigger / function module: default 55 s'),
  frontendResponseBytes: L(5_000_000, 'ASSUMPTION', 'limits-invocation: front-end invocation response "5 MB" (decimal MB assumed: the smaller of 5,000,000 and 5 MiB)'),
  frontendRequestBytes: L(500_000, 'ASSUMPTION', 'limits-invocation: front-end request 500 KB (decimal KB assumed)'),
  // ---- KVS / Custom Entity Store -------------------------------------------------------------------------------------------------------------
  kvsValueBytes: L(240 * KIB, 'DOC', 'limits-kvs-ce: value 240 KiB raw'),
  kvsKeyChars: L(500, 'DOC', 'limits-kvs-ce: key 500 characters'),
  kvsReadsPerMinute: L(4_000, 'DOC', 'limits-kvs-ce: 4,000 reads per installation per minute, counted in 10 KB units'),
  kvsWritesPerMinute: L(4_000, 'DOC', 'limits-kvs-ce: 4,000 writes per installation per minute, counted in 10 KB units'),
  kvsOpsPerSecond: L(1_000, 'DOC', 'limits-kvs-ce: 1,000 requests per second'),
  kvsUnitBytes: L(10 * KIB, 'ASSUMPTION', 'limits-kvs-ce says "10 KB units"; KiB assumed'),
  kvsTxMaxOps: L(25, 'DOC', 'limits-kvs-ce: transaction up to 25 operations, each key once'),
  kvsTxMaxBytes: L(4 * MIB, 'ASSUMPTION', 'limits-kvs-ce: transaction up to 4 MB (MiB assumed). Unit cost of a transaction: ceil(bytes / unit) units, at least 1 (the doc says it counts as one write operation; the size-based reading is the conservative one)'),
  kvsEntitiesPerApp: L(20, 'DOC', 'limits-kvs-ce: 20 entities per app'),
  kvsAttributesPerEntity: L(50, 'DOC', 'limits-kvs-ce: 50 attributes per entity'),
  kvsConditionsPerQuery: L(100, 'DOC', 'limits-kvs-ce: 100 conditions per complex query'),
  kvsTtlMaxMs: L(365 * 86_400_000, 'DOC', 'kvs-api: TTL maximum 1 year from setting'),
  kvsPhysicalDeleteLagMs: L(48 * 3_600_000, 'DOC', 'kvs-api: physical deletion of expired keys up to 48 h later; reads may return expired values unless EXPIRE_TIME metadata is requested'),
  kvsQueryMaxPageSize: L(100, 'ASSUMPTION', 'query page size maximum is NOT stated on the pages reached (feasibility section 2: UNVERIFIED). The product asks for 50.'),
  kvsQueryDefaultPageSize: L(10, 'ASSUMPTION', 'default page size when .limit() is not called is NOT stated (UNVERIFIED)'),
  kvsLatencyMs: L(20, 'ASSUMPTION', 'per KVS operation latency; no measurement exists in the repo'),
  // ---- queue ---------------------------------------------------------------------------------------------------------------------------------
  queueEventsPerPush: L(50, 'DOC', 'limits-async-events: 50 events per push'),
  queueBytesPerPush: L(200_000, 'DOC', 'limits-async-events: 200 KB per push (decimal assumed)'),
  queueEventsPerMinute: L(500, 'DOC', 'limits-async-events: 500 events per minute'),
  queueBytesPerEventLongConsumer: L(100_000, 'DOC', 'limits-async-events: 100 KB per event for functions with a timeout above 55 s'),
  queueRetryDataBytes: L(4_000, 'DOC', 'async-events-api: retryData max 4 KB'),
  queueCyclicPushes: L(1_000, 'DOC', 'limits-async-events: cyclic limit 1,000 push requests per initial invocation'),
  queueMaxDelaySeconds: L(900, 'DOC', 'async-events-api: delayInSeconds up to 15 minutes'),
  queueRetryMaxAfterSeconds: L(900, 'DOC', 'async-events-api: retryAfter capped at 900 s'),
  // ---- Jira rate limiting --------------------------------------------------------------------------------------------------------------------
  jiraPointsPerHourGlobal: L(65_000, 'DOC', 'rate-limiting: Tier 1 pool 65,000 points per hour, shared by ALL tenants of the app by default (owner confirmed)'),
  jiraBurstGetPerSecond: L(100, 'ASSUMPTION', 'rate-limiting: burst GET 100 req/s per tenant, per endpoint, per method; the page contradicts itself (10 tokens/s example), see model U2'),
  jiraPointDeniedCost: L(0, 'ASSUMPTION', 'points charged for a request denied with 429: not documented, 0 assumed'),
} as const;

export type LimitName = keyof typeof LIMIT_TABLE;
export type PlatformLimits = { [K in LimitName]: number };

export const PLATFORM_LIMITS: Readonly<PlatformLimits> = Object.freeze(
  Object.fromEntries(Object.entries(LIMIT_TABLE).map(([k, v]) => [k, v.value])) as PlatformLimits,
);

/** The limits with optional per-test overrides. */
export function defaultLimits(overrides: Partial<PlatformLimits> = {}): PlatformLimits {
  return { ...PLATFORM_LIMITS, ...overrides };
}

/** Provenance of every limit, for reports. */
export function limitProvenance(): Array<{ name: LimitName; value: number; source: LimitSource; ref: string }> {
  return (Object.keys(LIMIT_TABLE) as LimitName[]).map((name) => ({ name, value: LIMIT_TABLE[name].value, source: LIMIT_TABLE[name].source, ref: LIMIT_TABLE[name].ref }));
}
