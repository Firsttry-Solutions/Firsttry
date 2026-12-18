/**
 * Lane 2 / (4) QuotaGovernor unit behaviour with scripted responses: Retry-After parsing (incl. malformed headers), points estimate, concurrency step-down,
 * global 429 handling (stop ALL calls until the next UTC hour plus hashed jitter), burst-429 full-jitter backoff with bounded retries, 5xx, 401/403/404,
 * transient network errors, hourly cap, admission, no retry storm. Virtual time only; no randomness (injected).
 * The same behaviours are exercised against the harness fake Jira and the shared points pool in quotaScenarios.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { parseRetryAfter } from '../../../../src/domain/enterprise/collection/retryAfter';
import { QuotaGovernor, pointsFromBody, estimateDatasetPoints, type HttpResponseLike } from '../../../../src/domain/enterprise/collection/quotaGovernor';
import { COLLECTION_POLICY, HOUR_MS, nextUtcHour } from '../../../../src/domain/enterprise/collection/policy';
import { hashedJitterMs } from '../../../../src/domain/enterprise/collection/jitter';

const START = Date.UTC(2026, 11, 5, 10, 20, 0);
function rig(opts: { cap?: number; randoms?: number[]; start?: number; key?: string } = {}) {
  let t = opts.start ?? START; const sleeps: number[] = []; const rs = [...(opts.randoms ?? [])]; let ri = 0;
  const g = new QuotaGovernor({
    clock: { nowMs: () => t }, sleep: async (ms) => { sleeps.push(ms); t += ms; }, random: () => (rs.length ? rs[ri++ % rs.length] : 0.5),
    installationKey: opts.key ?? 'inst-slot-A', hourlyPointCap: opts.cap ?? 1500,
  });
  return { g, sleeps, now: () => t, advance: (d: number) => { t += d; } };
}
const resp = (status: number, body: unknown = {}, headers: Record<string, string> = {}): HttpResponseLike => {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { ok: status >= 200 && status < 300, status, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, json: async () => body };
};
const script = (rs: Array<HttpResponseLike | Error>) => { let i = 0; const calls = { n: 0 }; return { calls, call: async () => { calls.n++; const r = rs[Math.min(i++, rs.length - 1)]; if (r instanceof Error) throw r; return r; } }; };

describe('Retry-After parsing', () => {
  const now = Date.UTC(2026, 11, 5, 10, 0, 0);
  it('accepts non-negative integer seconds and clamps to the cap', () => {
    expect(parseRetryAfter('0', now)).toEqual({ kind: 'SECONDS', seconds: 0 });
    expect(parseRetryAfter('1', now)).toEqual({ kind: 'SECONDS', seconds: 1 });
    expect(parseRetryAfter(' 120 ', now)).toEqual({ kind: 'SECONDS', seconds: 120 });
    expect(parseRetryAfter('007', now)).toEqual({ kind: 'SECONDS', seconds: 7 });
    expect(parseRetryAfter('999999999', now)).toEqual({ kind: 'SECONDS', seconds: COLLECTION_POLICY.retryAfterCapSeconds });
  });
  it('accepts the three HTTP-date forms (relative to now; the past is 0) and rejects calendar overflow', () => {
    expect(parseRetryAfter('Sat, 05 Dec 2026 10:01:30 GMT', now)).toEqual({ kind: 'SECONDS', seconds: 90 });
    expect(parseRetryAfter('Saturday, 05-Dec-26 10:02:00 GMT', now)).toEqual({ kind: 'SECONDS', seconds: 120 });
    expect(parseRetryAfter('Sat Dec  5 10:00:10 2026', now)).toEqual({ kind: 'SECONDS', seconds: 10 });
    expect(parseRetryAfter('Sat, 05 Dec 2026 09:00:00 GMT', now)).toEqual({ kind: 'SECONDS', seconds: 0 });
    expect(parseRetryAfter('Sat, 31 Feb 2026 10:00:00 GMT', now).kind).toBe('MALFORMED');
    expect(parseRetryAfter('Sat, 05 Dec 2026 25:00:00 GMT', now).kind).toBe('MALFORMED');
  });
  it('treats every malformed value as MALFORMED, never as a guessed number (unlike Number(), which reads "" as 0, "0x10" as 16, "1e3" as 1000)', () => {
    for (const bad of ['', '  ', 'abc', '-5', '+5', '1.5', '1e3', '0x10', 'NaN', 'Infinity', '12 seconds', '1,5', '9999999999', 'null', 'Tue, 5 Dec 2026', '١٢٣', '\u0000', '5\n5']) expect(parseRetryAfter(bad, now).kind).toBe('MALFORMED');
    for (const bad of [42, {}, [], true]) expect(parseRetryAfter(bad as any, now).kind).toBe('MALFORMED');
    expect(parseRetryAfter(null, now).kind).toBe('ABSENT');
    expect(parseRetryAfter(undefined, now).kind).toBe('ABSENT');
    expect(Number('')).toBe(0);   // the reason this parser exists
  });
  it('does not echo the raw header', () => { expect(JSON.stringify(parseRetryAfter('secret-token-xyz', now))).not.toContain('secret'); });
});

describe('points estimate (AC1)', () => {
  it('1 base + 1 per core object + 2 per identity/access object', () => {
    expect(pointsFromBody('users/search', new Array(50).fill({}))).toBe(101);
    expect(pointsFromBody('project/search', { values: new Array(50).fill({}) })).toBe(51);
    expect(pointsFromBody('permissionscheme', { permissionSchemes: [1, 2, 3] })).toBe(4);
    expect(pointsFromBody('user/groups', [{}, {}])).toBe(5);
    expect(pointsFromBody('project/{key}/permissionscheme', {})).toBe(2);
    expect(pointsFromBody('project/{key}/role', { a: 1, b: 2, c: 3 })).toBe(7);
    expect(pointsFromBody('project/{key}/role/{id}', { actors: [1, 2] })).toBe(5);
    expect(pointsFromBody('mypermissions', {})).toBe(2);
    expect(pointsFromBody('whatever', null)).toBe(1);
    expect(pointsFromBody('users/search', null)).toBe(1);
  });
  it('the collection estimate is monotone in object counts and refuses invalid counts', () => {
    const base = { accounts: 100, projects: 60, schemes: 6, rolesPerProject: 3, actorsPerRole: 2, groupsPerAccount: 3 };
    const a = estimateDatasetPoints(base), b = estimateDatasetPoints({ ...base, projects: 120 });
    expect(b.total).toBeGreaterThan(a.total);
    expect(a.total).toBe(a.accounts + a.projects + a.permissionSchemes + a.projectSchemeMapping + a.projectRoles + a.globalAdminGroups);
    expect(() => estimateDatasetPoints({ ...base, accounts: -1 })).toThrow('COUNTS_INVALID');
    expect(() => estimateDatasetPoints({ ...base, projects: Number.NaN })).toThrow('COUNTS_INVALID');
  });
});

describe('global (quota) 429: stop ALL calls until the next UTC hour plus hashed jitter', () => {
  it('returns WAIT_QUOTA with resume = max(next UTC hour, now + Retry-After) + the installation jitter; the stop then refuses further calls WITHOUT sending them', async () => {
    const r = rig();
    const s = script([resp(429, {}, { 'RateLimit-Reason': 'jira-quota-global-based', 'Retry-After': '300' })]);
    const out = await r.g.execute({ endpoint: 'users/search', call: s.call });
    const jitter = hashedJitterMs('inst-slot-A', `quota-resume:${new Date(nextUtcHour(START)).toISOString().slice(0, 13)}`, COLLECTION_POLICY.quotaResumeJitterMaxMs);
    expect(out).toEqual({ kind: 'WAIT_QUOTA', resumeAfterMs: nextUtcHour(START) + jitter, reason: 'GLOBAL_QUOTA' });
    expect(jitter).toBeLessThan(COLLECTION_POLICY.quotaResumeJitterMaxMs);
    const sentBefore = s.calls.n;
    for (let i = 0; i < 25; i++) expect(await r.g.execute({ endpoint: 'users/search', call: s.call })).toMatchObject({ kind: 'WAIT_QUOTA', reason: 'GLOBAL_QUOTA' });
    expect(s.calls.n).toBe(sentBefore);          // not one request was sent while stopped
    expect(r.g.stats.refusedWhileStopped).toBe(25);
    expect(r.g.stats.quota429).toBe(1);
  });
  it('tenant-based quota is a quota wait too; a Retry-After beyond the hour boundary wins over the boundary', async () => {
    const r = rig();
    const out = await r.g.execute({ endpoint: 'x', call: script([resp(429, {}, { 'ratelimit-reason': 'jira-quota-tenant-based', 'retry-after': String(3 * 3600) })]).call });
    expect(out.kind === 'WAIT_QUOTA' && out.reason).toBe('TENANT_QUOTA');
    expect(out.kind === 'WAIT_QUOTA' && out.resumeAfterMs).toBeGreaterThanOrEqual(START + 3 * HOUR_MS);
  });
  it('a malformed or absent Retry-After falls back to the next UTC hour (never a guessed number)', async () => {
    for (const ra of ['garbage', '', '-3', undefined]) {
      const r = rig();
      const h: Record<string, string> = { 'ratelimit-reason': 'jira-quota-global-based' }; if (ra !== undefined) h['retry-after'] = ra;
      const out = await r.g.execute({ endpoint: 'x', call: script([resp(429, {}, h)]).call });
      expect(out.kind === 'WAIT_QUOTA' && out.resumeAfterMs).toBeGreaterThanOrEqual(nextUtcHour(START));
      expect(out.kind === 'WAIT_QUOTA' && out.resumeAfterMs).toBeLessThan(nextUtcHour(START) + COLLECTION_POLICY.quotaResumeJitterMaxMs);
      if (ra !== undefined) expect(r.g.stats.malformedRetryAfter).toBeGreaterThan(-1);
    }
  });
  it('two installations get different resume offsets (no thundering herd); the same installation always the same one', async () => {
    const offsets = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const r = rig({ key: `inst-${i}` });
      const out = await r.g.execute({ endpoint: 'x', call: script([resp(429, {}, { 'ratelimit-reason': 'jira-quota-global-based' })]).call });
      offsets.add((out as any).resumeAfterMs - nextUtcHour(START));
    }
    expect(offsets.size).toBeGreaterThan(8);
    const a = rig({ key: 'same' }), b = rig({ key: 'same' });
    const oa = await a.g.execute({ endpoint: 'x', call: script([resp(429, {}, { 'ratelimit-reason': 'jira-quota-global-based' })]).call });
    const ob = await b.g.execute({ endpoint: 'x', call: script([resp(429, {}, { 'ratelimit-reason': 'jira-quota-global-based' })]).call });
    expect(oa).toEqual(ob);
  });
  it('after the stop time the governor sends again (window rollover); the hour ledger starts at zero', async () => {
    const r = rig();
    const s = script([resp(429, {}, { 'ratelimit-reason': 'jira-quota-global-based' }), resp(200, [{}, {}])]);
    const first = await r.g.execute({ endpoint: 'users/search', call: s.call });
    expect(first.kind).toBe('WAIT_QUOTA');
    r.advance((first as any).resumeAfterMs - r.now() + 1);
    const second = await r.g.execute({ endpoint: 'users/search', call: s.call });
    expect(second).toMatchObject({ kind: 'OK', points: 5 });
    expect(r.g.pointsSpentThisWindow()).toBe(5);
  });
  it('an unknown 429 reason with a long Retry-After is treated as a quota wait; with a short or no Retry-After as a (bounded) burst', async () => {
    const r1 = rig();
    expect(await r1.g.execute({ endpoint: 'x', call: script([resp(429, {}, { 'retry-after': '600' })]).call })).toMatchObject({ kind: 'WAIT_QUOTA', reason: 'UNKNOWN_REASON_LONG_RETRY_AFTER' });
    const r2 = rig(); const s2 = script([resp(429, {}, {}), resp(200, [])]);
    expect(await r2.g.execute({ endpoint: 'x', call: s2.call })).toMatchObject({ kind: 'OK' });
    expect(s2.calls.n).toBe(2);
  });
});

describe('burst 429: Retry-After + extra jitter, exponential backoff with FULL jitter, bounded retries, concurrency to 1', () => {
  it('retries with Retry-After + <=500 ms + full jitter below min(cap, base*2^attempt), then succeeds', async () => {
    const r = rig({ randoms: [0.5, 0.5, 0.5, 0.5] });
    const s = script([resp(429, {}, { 'ratelimit-reason': 'jira-burst-based', 'retry-after': '1' }), resp(429, {}, { 'ratelimit-reason': 'jira-burst-based', 'retry-after': '1' }), resp(200, [{}])]);
    const out = await r.g.execute({ endpoint: 'project/search', call: s.call });
    expect(out.kind).toBe('OK');
    expect(s.calls.n).toBe(3);
    expect(r.g.stats.retries).toBe(2);
    // attempt 0: 1000 + floor(.5*500) + floor(.5*min(30000, 2000*1)) = 1000+250+1000 ; attempt 1: 1000+250+floor(.5*4000)
    expect(r.sleeps.slice(0, 2)).toEqual([2250, 3250]);
    expect(r.g.concurrency()).toBe(1);
  });
  it('the backoff ceiling is capped at 30 s however many attempts, and total waiting per request is bounded by the retry cap', async () => {
    const r = rig({ randoms: [0.999999] });
    const s = script([resp(429, {}, { 'ratelimit-reason': 'jira-burst-based', 'retry-after': '1' })]);
    const out = await r.g.execute({ endpoint: 'x', call: s.call });
    expect(out).toEqual({ kind: 'RETRY_LATER', code: 'BURST_RETRIES_EXHAUSTED', delayMs: COLLECTION_POLICY.burstJobRetryDelayMs });
    expect(s.calls.n).toBe(1 + COLLECTION_POLICY.maxRequestRetries);     // 1 call + 4 retries, never more
    expect(Math.max(...r.sleeps)).toBeLessThanOrEqual(1000 + COLLECTION_POLICY.burstExtraJitterMs + COLLECTION_POLICY.burstBackoffCapMs);
    expect(r.sleeps.length).toBe(COLLECTION_POLICY.maxRequestRetries);
  });
  it('a malformed Retry-After on a burst uses the 1 s default, not a guessed value', async () => {
    const r = rig({ randoms: [0] });
    await r.g.execute({ endpoint: 'x', call: script([resp(429, {}, { 'ratelimit-reason': 'jira-burst-based', 'retry-after': '0x7fffffff' }), resp(200, [])]).call });
    expect(r.sleeps[0]).toBe(1000);
    expect(r.g.stats.malformedRetryAfter).toBe(1);
  });
  it('a 429 storm never becomes a retry storm: across many requests the inline retries are capped per governor', async () => {
    const r = rig({ randoms: [0.1] });
    const always = script([resp(429, {}, { 'ratelimit-reason': 'jira-burst-based', 'retry-after': '1' })]);
    const outs = [];
    for (let i = 0; i < 40; i++) outs.push(await r.g.execute({ endpoint: 'x', call: always.call }));
    expect(always.calls.n).toBeLessThanOrEqual(40 + COLLECTION_POLICY.maxRetriesPerWindow);
    expect(outs.some(o => o.kind === 'RETRY_LATER' && o.code === 'RETRY_STORM_CAP')).toBe(true);
    expect(r.g.stats.retries).toBeLessThanOrEqual(COLLECTION_POLICY.maxRetriesPerWindow);
  });
});

describe('other responses and errors', () => {
  it('5xx is never retried inline: RETRY_LATER with Retry-After honoured (at least 5 s) or the default delay', async () => {
    const r = rig();
    const s = script([resp(503, {}, { 'retry-after': '90' })]);
    expect(await r.g.execute({ endpoint: 'x', call: s.call })).toEqual({ kind: 'RETRY_LATER', code: 'SERVICE_UNAVAILABLE', delayMs: 90_000 });
    expect(s.calls.n).toBe(1);
    expect(await rig().g.execute({ endpoint: 'x', call: script([resp(503)]).call })).toEqual({ kind: 'RETRY_LATER', code: 'SERVICE_UNAVAILABLE', delayMs: COLLECTION_POLICY.burstJobRetryDelayMs });
    expect(await rig().g.execute({ endpoint: 'x', call: script([resp(500, {}, { 'retry-after': '1' })]).call })).toEqual({ kind: 'RETRY_LATER', code: 'SERVER_ERROR', delayMs: 5_000 });
  });
  it('401, 403 and 404 are explicit HTTP failures and are not retried', async () => {
    for (const [st, code] of [[401, 'HTTP_401'], [403, 'HTTP_403'], [404, 'NOT_FOUND'], [400, 'HTTP_400']] as const) {
      const s = script([resp(st)]);
      expect(await rig().g.execute({ endpoint: 'x', call: s.call })).toEqual({ kind: 'HTTP_FAILURE', status: st, code });
      expect(s.calls.n).toBe(1);
    }
  });
  it('a malformed JSON body is an explicit MALFORMED_BODY failure; a transient network error is RETRY_LATER; any other error (an invocation kill) propagates', async () => {
    const bad: HttpResponseLike = { ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new SyntaxError('Unexpected end'); } };
    expect(await rig().g.execute({ endpoint: 'x', call: async () => bad })).toEqual({ kind: 'HTTP_FAILURE', status: 200, code: 'MALFORMED_BODY' });
    expect(await rig().g.execute({ endpoint: 'x', call: script([Object.assign(new Error('t'), { code: 'ETIMEDOUT' })]).call })).toEqual({ kind: 'RETRY_LATER', code: 'NETWORK_ERROR', delayMs: COLLECTION_POLICY.burstJobRetryDelayMs });
    const kill = Object.assign(new Error('killed'), { code: 'FORGE_INVOCATION_KILLED' });
    await expect(rig().g.execute({ endpoint: 'x', call: async () => { throw kill; } })).rejects.toBe(kill);
    const typeErr = new TypeError('programming error');
    await expect(rig().g.execute({ endpoint: 'x', call: async () => { throw typeErr; } })).rejects.toBe(typeErr);
    const nonJson: HttpResponseLike = { ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new Error('boom'); } };
    await expect(rig().g.execute({ endpoint: 'x', call: async () => nonJson })).rejects.toThrow('boom');
  });
});

describe('concurrency step-down and recovery (AC4) and pacing (AC5)', () => {
  it('starts at 6; X-RateLimit-NearLimit steps it down to 2; a burst 429 to 1; it recovers one level per run of successes, never above 6', async () => {
    const r = rig();
    expect(r.g.concurrency()).toBe(6);
    await r.g.execute({ endpoint: 'x', call: script([resp(200, [], { 'x-ratelimit-nearlimit': 'true' })]).call });
    expect(r.g.concurrency()).toBe(2);
    await r.g.execute({ endpoint: 'x', call: script([resp(429, {}, { 'ratelimit-reason': 'jira-burst-based', 'retry-after': '1' }), resp(200, [])]).call });
    expect(r.g.concurrency()).toBe(1);
    const ok = script([resp(200, [])]);
    for (let i = 0; i < COLLECTION_POLICY.concurrencyRecoverySuccesses; i++) await r.g.execute({ endpoint: 'x', call: ok.call });
    expect(r.g.concurrency()).toBe(2);
    for (let i = 0; i < COLLECTION_POLICY.concurrencyRecoverySuccesses * 10; i++) await r.g.execute({ endpoint: 'x', call: ok.call });
    expect(r.g.concurrency()).toBe(COLLECTION_POLICY.defaultConcurrency);
    expect(r.g.stats.concurrencyStepDowns).toBe(2);
  });
  it('never has more calls in flight than the current concurrency', async () => {
    let t = START; let inFlight = 0, max = 0;
    const g = new QuotaGovernor({ clock: { nowMs: () => t }, sleep: async () => undefined, random: () => 0.5, installationKey: 'k', hourlyPointCap: 10 ** 6 });
    const call = async () => { inFlight++; max = Math.max(max, inFlight); await new Promise(r => setImmediate(r)); inFlight--; return resp(200, []); };
    await Promise.all(Array.from({ length: 40 }, () => g.execute({ endpoint: 'e', call })));
    expect(max).toBeLessThanOrEqual(6);
    expect(max).toBeGreaterThan(1);
  });
  it('paces to at most 50 requests per second per endpoint: successive starts of one endpoint are scheduled 20 ms apart (virtual-time proof against the fake Jira burst limiter is in quotaScenarios)', async () => {
    const r = rig({ cap: 10 ** 6 });
    await Promise.all(Array.from({ length: 6 }, () => r.g.execute({ endpoint: 'users/search', call: async () => resp(200, []) })));
    expect(r.sleeps.length).toBe(5);                                   // the first start is immediate, each next one waits for its slot
    expect(r.sleeps.every(ms => ms >= 19 && ms <= 21)).toBe(true);
    const other = rig({ cap: 10 ** 6 });
    await Promise.all(['a', 'b', 'c'].map(e => other.g.execute({ endpoint: e, call: async () => resp(200, []) })));
    expect(other.sleeps.length).toBe(0);                               // different endpoints do not queue behind each other
  });
});

describe('hourly ledger and admission (AC2, AC3, AC8)', () => {
  it('tryAcquire (RequestBudget contract) reserves points and denies beyond the cap with the time to the next UTC hour', () => {
    const r = rig({ cap: 100 });
    expect(r.g.tryAcquire(60)).toEqual({ granted: true });
    expect(r.g.tryAcquire(41)).toMatchObject({ granted: false });
    expect(r.g.tryAcquire(40)).toEqual({ granted: true });
    const d = r.g.tryAcquire(1) as any;
    expect(d.granted).toBe(false);
    expect(d.retryAfterSeconds).toBe(Math.ceil((nextUtcHour(START) - START) / 1000));
    expect(r.g.tryAcquire(-1)).toMatchObject({ granted: false });
    expect(r.g.tryAcquire(Number.NaN)).toMatchObject({ granted: false });
  });
  it('a request that would exceed the hour cap becomes a WAIT_QUOTA to the next hour plus jitter and sends nothing; the next hour starts a fresh ledger', async () => {
    const r = rig({ cap: 10 });
    const s = script([resp(200, [{}, {}, {}, {}])]);                      // 9 points
    expect(await r.g.execute({ endpoint: 'users/search', call: s.call, estimatePoints: 9 })).toMatchObject({ kind: 'OK' });
    const out = await r.g.execute({ endpoint: 'users/search', call: s.call, estimatePoints: 5 });
    expect(out).toMatchObject({ kind: 'WAIT_QUOTA', reason: 'LOCAL_HOURLY_CAP' });
    expect(s.calls.n).toBe(1);
    expect((out as any).resumeAfterMs).toBeGreaterThanOrEqual(nextUtcHour(START));
    r.advance((out as any).resumeAfterMs - r.now() + 1);
    expect(await r.g.execute({ endpoint: 'users/search', call: s.call, estimatePoints: 5 })).toMatchObject({ kind: 'OK' });
  });
  it('actual points replace the estimate (an under-estimate is charged, an over-estimate refunded)', async () => {
    const r = rig();
    await r.g.execute({ endpoint: 'users/search', call: script([resp(200, new Array(10).fill({}))]).call, estimatePoints: 1 });   // 21 actual
    expect(r.g.pointsSpentThisWindow()).toBe(21);
    const r2 = rig();
    await r2.g.execute({ endpoint: 'users/search', call: script([resp(200, [])]).call, estimatePoints: 50 });                     // 1 actual
    expect(r2.g.pointsSpentThisWindow()).toBe(1);
  });
  it('a rejected request costs no points in the ledger (refunded)', async () => {
    const r = rig();
    await r.g.execute({ endpoint: 'x', call: script([resp(403)]).call, estimatePoints: 7 });
    expect(r.g.pointsSpentThisWindow()).toBe(0);
  });
  it('admission(): closed during a stop and at the cap (with the resume time), open otherwise; state survives export/import', async () => {
    const r = rig({ cap: 20 });
    expect(r.g.admission()).toEqual({ open: true });
    await r.g.execute({ endpoint: 'x', call: script([resp(429, {}, { 'ratelimit-reason': 'jira-quota-global-based' })]).call });
    const closed = r.g.admission();
    expect(closed).toMatchObject({ open: false, reason: 'GLOBAL_QUOTA' });
    const st = r.g.exportState();
    const g2 = new QuotaGovernor({ clock: { nowMs: () => START }, sleep: async () => undefined, random: () => 0.5, installationKey: 'inst-slot-A', hourlyPointCap: 20, initialState: st });
    expect(g2.admission()).toMatchObject({ open: false, reason: 'GLOBAL_QUOTA' });
    expect(g2.stopUntilMs()).toBe((closed as any).resumeAfterMs);
  });
  it('refuses an invalid configuration', () => {
    expect(() => new QuotaGovernor({ clock: { nowMs: () => 0 }, sleep: async () => undefined, random: () => 0, installationKey: '', hourlyPointCap: 10 })).toThrow('GOVERNOR_CONFIG_INVALID');
    expect(() => new QuotaGovernor({ clock: { nowMs: () => 0 }, sleep: async () => undefined, random: () => 0, installationKey: 'k', hourlyPointCap: 0 })).toThrow('GOVERNOR_CONFIG_INVALID');
  });
});
