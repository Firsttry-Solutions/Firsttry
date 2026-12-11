/**
 * R76 AUDIT3: configurable audit retention, the COMPUTED effective retention and the customer-visible truncation warning. Domain math, the store's age + cap trim, and ft_auditRetention_v1 through the real registry
 * (administrator only; reductions in every licence state; increases need an entitlement and the cost acknowledgement; every change is a MANDATORY audit event). LOCALLY_REACHABLE, no hosted claim.
 */
import { describe, it, expect } from 'vitest';
import { AuditCapableGovernanceStore } from '../support/runtime/auditCapableStore.mts';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { CLOUD_A } from '../support/enterprise/runtime.mts';
import { createAuditStore } from '../../src/infra/enterprise/auditStore';
import { normalizeInstallation } from '../../src/domain/enterprise/assurance/authorize';
import { AUDIT_CAP_MAX, AUDIT_CAP_MIN, AUDIT_RETENTION_DEFAULTS, AUDIT_TTL_MAX_DAYS, AUDIT_TTL_MIN_DAYS, classifyChange, projectCost, retentionView, trimAgeDays, validateRetentionSettings, EMPTY_RETENTION_STATS, DAY_MS } from '../../src/domain/enterprise/auditRetention';
import { MANDATORY_AUDIT_KEYS } from '../../src/domain/enterprise/auditedKeys';

const T = 'tenant-A'; const T0 = Date.UTC(2026, 0, 1);
const input = (i: number, atMs: number) => ({ tenantId: T, class: 'BEST_EFFORT' as const, kind: 'CAMPAIGN_ASSIGNED', outcome: 'ALLOWED' as const, subjectRef: null, operationId: `op-test-${String(i).padStart(7, '0')}`, occurredAtUtc: new Date(atMs).toISOString() });
const tenant = (): string => (normalizeInstallation(CLOUD_A) ?? CLOUD_A) as string;

describe('domain: bounds, the effective-retention formula and the warning', () => {
  it('defaults are unchanged (365 days, 5,000 events); bounds are TTL 30-365 and cap 1,000-20,000; out-of-range and non-integers are refused', () => {
    expect(AUDIT_RETENTION_DEFAULTS).toEqual({ ttlDays: 365, cap: 5000 }); expect([AUDIT_TTL_MIN_DAYS, AUDIT_TTL_MAX_DAYS, AUDIT_CAP_MIN, AUDIT_CAP_MAX]).toEqual([30, 365, 1000, 20000]);
    for (const [v, code] of [[{ ttlDays: 29, cap: 5000 }, 'TTL_OUT_OF_RANGE'], [{ ttlDays: 366, cap: 5000 }, 'TTL_OUT_OF_RANGE'], [{ ttlDays: 100, cap: 999 }, 'CAP_OUT_OF_RANGE'], [{ ttlDays: 100, cap: 20001 }, 'CAP_OUT_OF_RANGE'], [{ ttlDays: 1.5, cap: 5000 }, 'SETTINGS_INVALID'], [null, 'SETTINGS_INVALID'], [{ ttlDays: '30', cap: 5000 }, 'SETTINGS_INVALID']] as const)
      expect(validateRetentionSettings(v)).toEqual({ ok: false, code });
    expect(validateRetentionSettings({ ttlDays: 30, cap: 1000 }).ok).toBe(true); expect(validateRetentionSettings({ ttlDays: 365, cap: 20000 }).ok).toBe(true);
  });
  it('the maintenance trims one day before the platform ceiling (364 for 365); reductions and increases are classified from both limits', () => {
    expect(trimAgeDays(365)).toBe(364); expect(trimAgeDays(100)).toBe(100);
    const base = { ttlDays: 200, cap: 5000 };
    expect(classifyChange(base, { ttlDays: 100, cap: 5000 })).toBe('REDUCTION'); expect(classifyChange(base, { ttlDays: 200, cap: 5001 })).toBe('INCREASE'); expect(classifyChange(base, { ttlDays: 100, cap: 9000 })).toBe('INCREASE'); expect(classifyChange(base, base)).toBe('UNCHANGED');
  });
  it('effective = min(trim age, cap / rate): the cap shortens retention at a high rate (never advertised as 365), the TTL binds at a low rate, an unknown rate is an UPPER BOUND', () => {
    const s = { ttlDays: 365, cap: 5000 }; const head = (count: number, spanDays: number) => ({ count, seq: count, firstAtUtc: new Date(T0 - spanDays * DAY_MS).toISOString() });
    const hi = retentionView({ settings: s, head: head(4000, 10), stats: EMPTY_RETENTION_STATS, nowMs: T0 });   // 400 events/day -> 12.5 days
    expect(hi).toMatchObject({ eventsPerDay: 400, bindingLimit: 'CAP', effectiveRetentionDays: 12.5, effectiveIsUpperBound: false, warning: true }); expect(hi.warningText).toMatch(/cap is reached in about \d+ days/); expect(hi.warningText).toMatch(/not 365/);
    const lo = retentionView({ settings: s, head: head(300, 100), stats: EMPTY_RETENTION_STATS, nowMs: T0 });   // 3/day -> cap 1666 days; TTL binds
    expect(lo).toMatchObject({ eventsPerDay: 3, bindingLimit: 'TTL', effectiveRetentionDays: 364, warning: false, projectedTruncationInDays: 264 });
    const young = retentionView({ settings: s, head: head(40, 1), stats: EMPTY_RETENTION_STATS, nowMs: T0 });
    expect(young).toMatchObject({ rateBasis: 'INSUFFICIENT_HISTORY', eventsPerDay: null, effectiveRetentionDays: 364, effectiveIsUpperBound: true, bindingLimit: 'NONE_OBSERVED' });
    const none = retentionView({ settings: s, head: null, stats: EMPTY_RETENTION_STATS, nowMs: T0 }); expect(none).toMatchObject({ retainedEvents: 0, warning: false, effectiveIsUpperBound: true });
  });
  it('a warning is raised when events were ALREADY dropped (by counters, or by the head flag alone when the counters are unreadable) or the next drop is within 30 days; not otherwise', () => {
    const s = { ttlDays: 365, cap: 5000 }; const h = (extra: object = {}) => ({ count: 100, seq: 100, firstAtUtc: new Date(T0 - 20 * DAY_MS).toISOString(), ...extra });
    expect(retentionView({ settings: s, head: h(), stats: { droppedByCap: 7, droppedByAge: 3, lastTrimAtUtc: null }, nowMs: T0 })).toMatchObject({ warning: true, droppedTotal: 10, projectedTruncationInDays: 0 });
    const flagOnly = retentionView({ settings: s, head: h({ truncated: true }), stats: EMPTY_RETENTION_STATS, nowMs: T0 }); expect(flagOnly.warning).toBe(true); expect(flagOnly.warningText).toMatch(/not recorded/);
    const near = retentionView({ settings: s, head: { count: 100, seq: 100, firstAtUtc: new Date(T0 - 350 * DAY_MS).toISOString() }, stats: EMPTY_RETENTION_STATS, nowMs: T0 }); expect(near.warning).toBe(true); expect(near.warningText).toMatch(/age limit in about 14 days/);
    expect(retentionView({ settings: s, head: h(), stats: EMPTY_RETENTION_STATS, nowMs: T0 }).warning).toBe(false);
  });
  it('the cost control states projected storage and writes; an unknown rate gives the worst case (cap full), never a guess', () => {
    expect(projectCost({ ttlDays: 365, cap: 5000 }, null)).toMatchObject({ basis: 'WORST_CASE_CAP_FULL', retainedEventsMax: 5000, kvsWritesPerDay: null });
    const c = projectCost({ ttlDays: 100, cap: 20000 }, 50); expect(c).toMatchObject({ basis: 'OBSERVED_RATE', retainedEventsMax: 5000, kvsWritesPerDay: 150 }); expect(c.storedBytesMax).toBe(5000 * 600);
  });
});

describe('store: age and cap trim, counters, truncation flag, chain, defaults on an unreadable setting', () => {
  const mk = (settings: () => Promise<{ ttlDays: number; cap: number }>, now: () => number) => { const gs = new AuditCapableGovernanceStore() as any; return { gs, st: createAuditStore({ store: gs, kv: gs, binder: null, nowMs: now, retention: settings }) }; };
  it('CAP: 1,010 events with a 1,000 cap are trimmed to 1,000 in one run; the head says truncated; the counters say 10 by cap; the chain still verifies from the new base; the coverage carries the warning', async () => {
    const { st } = mk(async () => ({ ttlDays: 365, cap: 1000 }), () => T0 + 10 * DAY_MS);
    for (let i = 0; i < 1010; i++) expect((await st.append(input(i, T0 + i * 60_000))).status).toBe('APPENDED');
    const r = await st.reconcile(T); expect(r).toMatchObject({ trimmed: 10, failed: 0 });
    const pg = await st.page({ tenantId: T, limit: 100 }) as any;
    expect(pg.chain).toEqual({ verified: true, problems: [] }); expect(pg.coverage).toMatchObject({ truncatedByRetention: true, total: 1000 });
    expect(pg.coverage.retention).toMatchObject({ droppedByCap: 10, droppedByAge: 0, droppedTotal: 10, warning: true, cap: 1000, ttlDays: 365 }); expect(pg.coverage.statement).toMatch(/RETENTION WARNING/);
    expect((await st.reconcile(T)).trimmed).toBe(0);   // idempotent
  });
  it('AGE: events past the configured age are trimmed (declared in the head, counted by age); the newest event is never trimmed; a 30-day setting is enforced as 30', async () => {
    let now = T0 + 5 * DAY_MS; const { st } = mk(async () => ({ ttlDays: 30, cap: 5000 }), () => now);
    for (let i = 0; i < 5; i++) await st.append(input(i, T0 + i * DAY_MS));          // days 0-4
    await st.append(input(50, T0 + 39 * DAY_MS)); await st.append(input(51, T0 + 40 * DAY_MS)); now = T0 + 41 * DAY_MS;
    const r = await st.reconcile(T); expect(r.trimmed).toBe(5);                    // days 0-4 are older than 30 days at day 41; days 39-40 stay
    const pg = await st.page({ tenantId: T, limit: 100 }) as any; expect(pg.records).toHaveLength(2); expect(pg.chain.verified).toBe(true);
    expect(pg.coverage.retention).toMatchObject({ droppedByAge: 5, droppedByCap: 0, ttlDays: 30, trimAgeDays: 30 });
    now = T0 + 400 * DAY_MS; expect((await st.reconcile(T)).trimmed).toBe(1);        // one more is old; the LAST retained event is kept (the head keeps an anchored successor)
    expect(((await st.page({ tenantId: T, limit: 100 })) as any).records).toHaveLength(1);
  });
  it('the default 365-day setting trims at 364 days, before the platform expiry (an expiry that bypassed the head would read as an undeclared omission)', async () => {
    let now = T0; const { st } = mk(async () => ({ ttlDays: 365, cap: 5000 }), () => now);
    await st.append(input(1, T0)); await st.append(input(2, T0 + 10 * DAY_MS)); now = T0 + 364 * DAY_MS - 1000; expect((await st.reconcile(T)).trimmed).toBe(0);
    now = T0 + 364 * DAY_MS + 1000; expect((await st.reconcile(T)).trimmed).toBe(1);
  });
  it('an unreadable or invalid stored setting enforces the DEFAULTS (never an unbounded retention, never a silently shorter one)', async () => {
    for (const bad of [async () => { throw new Error('CORRUPT'); }, async () => ({ ttlDays: 1, cap: 1 }), async () => ({ ttlDays: 100000, cap: 999999 })]) {
      const { st } = mk(bad as never, () => T0 + 10 * DAY_MS); for (let i = 0; i < 1010; i++) await st.append(input(i, T0 + i));
      expect((await st.reconcile(T)).trimmed).toBe(0);   // the default cap 5,000 is not exceeded
      expect(((await st.retentionStatus()) as any)).toMatchObject({ ttlDays: 365, cap: 5000 });
    }
  });
});

describe('ft_auditRetention_v1 through the real registry', () => {
  const a0 = () => makeAcceptance({ identity: 'ON', auditRetention: true });
  const admin = (a: ReturnType<typeof a0>, p: Record<string, unknown>, ...lic: unknown[]) => { a.transport.script = 'ADMIN'; return a.call('ft_auditRetention_v1', p, { accountId: 'SYN_admin', license: lic.length > 0 ? lic[0] : LICENSE.active } as never); };   // an explicit undefined is the 'no licence' case
  const events = async (a: ReturnType<typeof a0>) => {   // every retained record (all pages) with the first page's coverage and the chain verdict of all of them
    const au = a.deps.audit as NonNullable<typeof a.deps.audit>; const records: any[] = []; let cursor: string | null = null; let first: any = null; let verified = true;
    do { const pg: any = await au.page({ tenantId: tenant(), limit: 100, cursor }); if ('status' in pg) throw new Error('x'); first = first ?? pg; verified = verified && pg.chain.verified; records.push(...pg.records); cursor = pg.nextCursor; } while (cursor !== null);
    return { records, coverage: first.coverage, chain: { verified } };
  };
  const seed = async (a: ReturnType<typeof a0>, n: number) => { const au = a.deps.audit as NonNullable<typeof a.deps.audit>; for (let i = 0; i < n; i++) await au.append({ ...input(i, a.rt.ports.clock.nowMs() - (n - i) * 1000), tenantId: tenant() }); };

  it('GET returns the settings, bounds, the computed retention and the cost, records nothing and changes nothing; the defaults are 365 / 5,000', async () => {
    const a = a0(); const r = await admin(a, { action: 'GET' });
    expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { settings: { ttlDays: 365, cap: 5000 }, seq: 0, settingReadable: true, bounds: { ttlDaysMin: 30, ttlDaysMax: 365, capMin: 1000, capMax: 20000 }, retention: { effectiveIsUpperBound: true, warning: false } } });
    expect((await events(a)).records).toHaveLength(0);
  });
  it('a REDUCTION is allowed in every licence state (expired, inactive, undefined), applies at once, is audited as MANDATORY AUDIT_RETENTION_CHANGED, and trims within the bounded run', async () => {
    for (const lic of [LICENSE.expired, LICENSE.inactive, LICENSE.undefined, LICENSE.active]) {
      const a = a0(); await seed(a, 1100);
      const r = await admin(a, { action: 'SET', ttlDays: 200, cap: 1000, expectedSeq: 0 }, lic); expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED', change: 'REDUCTION', settings: { ttlDays: 200, cap: 1000 }, seq: 1 } });
      const pg = await events(a); expect(pg.records.some((e) => e.kind === 'AUDIT_RETENTION_CHANGED' && e.class === 'MANDATORY' && e.outcome === 'ALLOWED')).toBe(true);
      expect(pg.coverage.retention).toMatchObject({ cap: 1000, ttlDays: 200, warning: true }); expect(pg.coverage.total as number).toBeLessThanOrEqual(1001); expect(pg.chain.verified).toBe(true);   // 1,100 + the change event, trimmed to the new cap
    }
  });
  it('an INCREASE needs a valid entitlement AND the cost acknowledgement; without either nothing changes', async () => {
    const a = a0(); await admin(a, { action: 'SET', ttlDays: 100, cap: 2000, expectedSeq: 0 });
    for (const lic of [LICENSE.expired, LICENSE.inactive, LICENSE.undefined, LICENSE.malformed])
      expect(await admin(a, { action: 'SET', ttlDays: 300, cap: 2000, expectedSeq: 1, acknowledgeProjectedCost: true }, lic)).toMatchObject({ ok: false, code: 'INCREASE_NEEDS_ENTITLEMENT', status: 'LICENSE_REQUIRED' });
    expect(await admin(a, { action: 'SET', ttlDays: 300, cap: 2000, expectedSeq: 1 })).toMatchObject({ ok: false, code: 'INCREASE_NEEDS_COST_ACKNOWLEDGEMENT' });
    expect((await admin(a, { action: 'GET' })).data.settings).toEqual({ ttlDays: 100, cap: 2000 });   // unchanged
    expect(await admin(a, { action: 'SET', ttlDays: 300, cap: 2000, expectedSeq: 1, acknowledgeProjectedCost: true }, LICENSE.trial)).toMatchObject({ ok: true, data: { status: 'APPLIED', change: 'INCREASE', settings: { ttlDays: 300, cap: 2000 }, seq: 2 } });
  });
  it('PREVIEW states the change class and the projected cost and writes nothing; a stale view, bad bounds and unknown fields are refused', async () => {
    const a = a0(); const p = await admin(a, { action: 'PREVIEW', ttlDays: 365, cap: 20000 });
    expect(p).toMatchObject({ ok: true, data: { proposal: { change: 'INCREASE', needsEntitlement: true, needsCostAcknowledgement: true, cost: { basis: 'WORST_CASE_CAP_FULL', retainedEventsMax: 20000 } } } }); expect((await admin(a, { action: 'GET' })).data.seq).toBe(0);
    expect(await admin(a, { action: 'SET', ttlDays: 100, cap: 2000, expectedSeq: 7 })).toMatchObject({ ok: false, code: 'STALE_VIEW' });
    expect(await admin(a, { action: 'SET', ttlDays: 10, cap: 2000, expectedSeq: 0 })).toMatchObject({ ok: false, code: 'TTL_OUT_OF_RANGE' });
    expect(await admin(a, { action: 'SET', ttlDays: 100, cap: 50, expectedSeq: 0 })).toMatchObject({ ok: false, code: 'CAP_OUT_OF_RANGE' });
    expect(await admin(a, { action: 'SET', ttlDays: 100, cap: 2000, expectedSeq: 0, accountId: 'x' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await admin(a, { action: 'DROP' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });
  it('administrators only (server-side): a non-administrator is refused and nothing changes; GET / PREVIEW record no audit event, SET records exactly one', async () => {
    const a = a0(); a.transport.script = 'NOT_ADMIN'; const r = await a.call('ft_auditRetention_v1', { action: 'SET', ttlDays: 100, cap: 2000, expectedSeq: 0 }, { accountId: 'SYN_user' } as never); expect(r.ok).toBe(false);
    a.transport.script = 'ADMIN'; expect((await admin(a, { action: 'GET' })).data.seq).toBe(0);
    await admin(a, { action: 'PREVIEW', ttlDays: 100, cap: 2000 }); expect((await events(a)).records).toHaveLength(0);
    await admin(a, { action: 'SET', ttlDays: 100, cap: 2000, expectedSeq: 0 }); expect((await events(a)).records.filter((e) => e.kind === 'AUDIT_RETENTION_CHANGED')).toHaveLength(1);
  });
  it('the key is wired and classified: MANDATORY kind, free-floor capability, and the setting store is deleted with the installation data (control record family)', async () => {
    expect(MANDATORY_AUDIT_KEYS.ft_auditRetention_v1).toBe('AUDIT_RETENTION_CHANGED');
    const { KEY_LAPSE_CLASS } = await import('../../src/domain/enterprise/licenceLapsePolicy'); expect(KEY_LAPSE_CLASS.ft_auditRetention_v1).toBe('FREE_FLOOR');
    const { entityKeyOf } = await import('../../src/infra/enterprise/entityStore'); const { controlRecordKey } = await import('../../src/domain/enterprise/storageKeys');
    expect(entityKeyOf(controlRecordKey('auditret'))).toEqual({ family: 'CONTROL_RECORD', entityKey: 'auditret' });
  });
});
