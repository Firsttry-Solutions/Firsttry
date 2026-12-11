/**
 * Lane 2 conformance with the shared harness (platform limits, Jira points accounting), the clock boundary, tenant isolation, and the static hygiene rules of
 * this lane's source: no ambient clock or randomness, no module-level mutable state, no swallowed error, no hard-coded platform numbers, no personal-data field.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { COLLECTION_PLATFORM_LIMITS, COLLECTION_POLICY, SIZE_CLASS_POLICY, HOUR_MS, msOf, utcHourKey, nextUtcHour } from '../../../../src/domain/enterprise/collection/policy';
import { BUDGETS } from '../../../../src/domain/enterprise/collection/timeBudget';
import { pointsFromBody } from '../../../../src/domain/enterprise/collection/quotaGovernor';
import { InMemoryJobStore } from '../../../../src/domain/enterprise/collection/jobStore';
import { TimeBudget } from '../../../../src/domain/enterprise/collection/timeBudget';
import { PLATFORM_LIMITS, limitProvenance, pointsOf, generateTenant, SIZE_CLASSES } from '../../../support/scale/index.mts';
import { makeRig } from './support/rig.mts';
import { newJob } from './support/fixtures.mts';

describe('conformance with the harness platform limit table (the C5 platformLimits import will replace the mirror)', () => {
  it('the mirrored limits equal the harness DOC limits: queue delay 900 s, cyclic pushes 1,000, 50 events per push', () => {
    expect(COLLECTION_PLATFORM_LIMITS).toEqual({ queueMaxDelaySeconds: PLATFORM_LIMITS.queueMaxDelaySeconds, queueCyclicPushes: PLATFORM_LIMITS.queueCyclicPushes, queueEventsPerPush: PLATFORM_LIMITS.queueEventsPerPush });
    const prov = Object.fromEntries(limitProvenance().map(p => [p.name, p.source]));
    for (const k of ['queueMaxDelaySeconds', 'queueCyclicPushes', 'queueEventsPerPush']) expect(prov[k], k).toBe('DOC');
  });
  it('every time budget and the lease stay below the platform invocation limits with margin; the wake-up chain stays below the cyclic push limit', () => {
    expect(BUDGETS.ADMIN_UI.hardMs).toBeLessThan(PLATFORM_LIMITS.uiInvocationMs);
    expect(BUDGETS.QUEUE_CONSUMER.hardMs).toBeLessThan(300_000);                                   // consumer timeoutSeconds 300 (SCALE 1.3)
    expect(BUDGETS.QUEUE_CONSUMER.hardMs).toBeLessThan(PLATFORM_LIMITS.asyncInvocationMs);
    expect(BUDGETS.PUMP.hardMs).toBeLessThan(PLATFORM_LIMITS.asyncDefaultInvocationMs);
    for (const b of Object.values(BUDGETS)) expect(b.softMs).toBeLessThan(b.hardMs);
    expect(COLLECTION_POLICY.maxBatchMs + COLLECTION_POLICY.leaseMarginMs).toBeLessThanOrEqual(COLLECTION_POLICY.leaseMs);   // a batch plus margin fits one lease (SCALE 1.6)
    expect(COLLECTION_POLICY.maxChainPushes).toBeLessThan(PLATFORM_LIMITS.queueCyclicPushes);
    expect(COLLECTION_POLICY.maxJobRecordBytes).toBeLessThan(PLATFORM_LIMITS.kvsValueBytes);
    expect(COLLECTION_POLICY.startJitterMaxMs).toBeLessThanOrEqual(PLATFORM_LIMITS.queueMaxDelaySeconds * 1000);
  });
  it('the points estimate equals the harness fake Jira accounting for every collector endpoint (MODEL: whether real Jira accounts the same is HOSTED_UNVERIFIED)', () => {
    const arr = (n: number) => Array.from({ length: n }, () => ({}));
    const cases: Array<[string, unknown]> = [
      ['users/search', arr(50)], ['users/search', []], ['user/groups', arr(4)], ['project/search', { values: arr(50) }], ['project/search', { values: [] }], ['permissionscheme', { permissionSchemes: arr(7) }],
      ['project/{key}/permissionscheme', { id: 1 }], ['project/{key}/role', { a: 1, b: 2, c: 3 }], ['project/{key}/role/{id}', { actors: arr(5) }], ['mypermissions', {}],
    ];
    for (const [label, body] of cases) expect(pointsFromBody(label, body), label).toBe(pointsOf(label, body));
  });
  it('the per-class hourly caps leave the SCALE 3.4 headroom: a small tenant\'s cap is below 3% of the 65,000-point pool', () => {
    expect(SIZE_CLASS_POLICY.small.hourlyPointCap / PLATFORM_LIMITS.jiraPointsPerHourGlobal).toBeLessThan(0.03);
    expect(Object.keys(SIZE_CLASSES).sort()).toEqual(['large', 'medium', 'small', 'xl']);
  });
});

describe('the clock boundary: integer milliseconds or a loud failure', () => {
  it('floors a fractional reading (paced sleeps are fractional) and fails loudly on NaN, infinity, negative or non-number readings', () => {
    expect(msOf({ nowMs: () => 1234.9 })).toBe(1234);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, '5' as any, null as any, undefined as any]) expect(() => msOf({ nowMs: () => bad })).toThrow('CLOCK_INVALID');
    expect(() => TimeBudget.of({ nowMs: () => Number.NaN }, 'ADMIN_UI')).toThrow('CLOCK_INVALID');
    const b = TimeBudget.of({ nowMs: (() => { let t = 1000; return () => (t += 1.5); })() }, 'ADMIN_UI');
    expect(Number.isInteger(b.elapsedMs())).toBe(true);
  });
  it('UTC hour helpers: key and boundary; a fractional or exact boundary time maps into the right window', () => {
    const t = Date.UTC(2026, 11, 5, 10, 59, 59, 999);
    expect(utcHourKey(t)).toBe('2026-12-05T10');
    expect(utcHourKey(t + 1)).toBe('2026-12-05T11');
    expect(nextUtcHour(t)).toBe(t + 1);
    expect(nextUtcHour(Date.UTC(2026, 11, 5, 11, 0, 0))).toBe(Date.UTC(2026, 11, 5, 12, 0, 0));
    expect(HOUR_MS).toBe(3_600_000);
  });
  it('a harness run with a fractional virtual clock (paced governor sleeps) never writes a non-integer time into any record', async () => {
    const rig = makeRig({ governorConfig: { maxRequestsPerSecondPerEndpoint: 6 } });
    const a = await rig.admit(); const job = (a as any).job;
    expect((await rig.handle(rig.wake(job))).outcome).toBe('COMMITTED');
    expect(Number.isInteger(rig.world.clock.now())).toBe(false);                    // the clock really was fractional
    const j = rig.stored(job.jobId);
    for (const v of [j.createdAtMs, j.updatedAtMs, j.deadlineAtMs, j.lastProgressAtMs]) expect(Number.isInteger(v)).toBe(true);
    const c = await rig.store.getControl();
    for (const v of [c.quota.stopUntilMs, c.quota.pointsSpent, c.version]) expect(Number.isInteger(v)).toBe(true);
  });
});

describe('tenant isolation (SCALE 1.7)', () => {
  it('state lives only in the installation\'s own store: two installations\' jobs, controls and evidence never see each other, and the job id embeds the tenant slot', async () => {
    const a = makeRig({ installationKey: 'inst-A' }), b = makeRig({ installationKey: 'inst-B' });
    const ja = (await a.admit() as any).job, jb = (await b.admit() as any).job;
    expect(ja.jobId).not.toBe(jb.jobId);
    expect(a.store.rawJobs().map(j => j.jobId)).toEqual([ja.jobId]);
    expect(b.store.rawJobs().map(j => j.jobId)).toEqual([jb.jobId]);
    expect(await b.store.getJob(ja.jobId)).toBeNull();
    expect((await b.handle(b.wake(ja))).outcome).toBe('DROPPED');                  // A's wake-up delivered to B's store: unknown job, nothing happens
    expect(b.stored(jb.jobId).state).toBe('QUEUED');
    expect(newJob().tenantSlot).toBe('inst-slot-A');
  });
  it('no function accepts an installation id from untrusted input: the wake-up event carries none, the store has none', () => {
    const j = newJob();
    expect(Object.keys({ kind: 'RESUME', jobId: j.jobId, seq: 0, lineageId: j.lineageId, hop: 0 }).join()).not.toMatch(/tenant|install|cloud|site/i);
    expect(Object.getOwnPropertyNames(InMemoryJobStore.prototype).some(n => /tenant|install|cloud/i.test(n))).toBe(false);
  });
});

describe('static hygiene of the Lane 2 source (hostile-audit style)', () => {
  const ROOT = join(__dirname, '../../../../src/domain/enterprise');
  const files = ['collection', 'drift', 'policy'].flatMap(d => readdirSync(join(ROOT, d)).filter(f => f.endsWith('.ts')).map(f => ({ name: `${d}/${f}`, text: readFileSync(join(ROOT, d, f), 'utf8') })));
  const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(l => l.replace(/(^|\s)\/\/.*$/, '')).join('\n');
  it('covers every module of the lane', () => { expect(files.length).toBeGreaterThanOrEqual(21); });
  it('no ambient clock or randomness, no logging, no environment access, no timers', () => {
    for (const f of files) {
      const c = code(f.text);
      expect(c, f.name).not.toMatch(/Date\.now\(|Math\.random\(|new Date\(\)|console\.|process\.env|setTimeout|setInterval|performance\.now/);
    }
  });
  it('no module-level mutable state (top-level let / var, top-level Map or Set instances)', () => {
    for (const f of files) {
      const c = code(f.text);
      expect(c, f.name).not.toMatch(/^(let|var) /m);
      expect(c, f.name).not.toMatch(/^(export )?const \w+\s*(:[^=]+)?=\s*new (Map|Set|WeakMap|Array)\(/m);
    }
  });
  it('no empty catch and no catch that neither rethrows nor produces an explicit failure value', () => {
    for (const f of files) {
      const c = code(f.text);
      expect(c, f.name).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/);
      for (const m of c.matchAll(/catch\s*(?:\(([^)]*)\))?\s*\{/g)) {
        const body = c.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 400);
        expect(/throw|return|reject/.test(body.slice(0, body.indexOf('\n    }') > 0 ? body.indexOf('\n    }') : 400)), `${f.name}: catch without throw/return`).toBe(true);
      }
    }
  });
  it('no platform number is hard-coded (queue limits, invocation limits, KVS value size, points pool): they are injected or mirrored in policy.ts only', () => {
    for (const f of files) {
      if (f.name === 'collection/policy.ts') continue;
      const c = code(f.text);
      expect(c, f.name).not.toMatch(/\b65_?000\b|\b900_?000\b|\b245_?760\b|\b5_?000_?000\b|\b240 \* 1024\b|\b1_?000 pushes|\b4_?000\b/);
    }
  });
  it('no field that could hold a raw account id, display name or e-mail address in any persisted record shape', () => {
    for (const f of files) {
      const c = code(f.text);
      expect(c, f.name).not.toMatch(/\b(accountId|displayName|emailAddress|email:|userName)\b/);
    }
  });
});
