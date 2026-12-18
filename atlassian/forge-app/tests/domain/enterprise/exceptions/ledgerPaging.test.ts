/**
 * R76h: bounded, cursor-paged readers of the exception ledger (headline + complete detail), tested through the scale-harness FakeKvs (240 KiB value limit, 5 MB response limit modelled).
 * Negative control: the pre-R76h reader (readExceptionsView) at 10,000 actionable findings exceeds the modelled front-end response limit; the new readers do not, and pages cover the ledger exactly once.
 */
import { describe, it, expect } from 'vitest';
import { buildExceptionsView } from '../../../../src/domain/enterprise/exceptions';
import {
  bucketOf, encodeCursor, evaluateAndPersist, HEADLINE_TOP, PAGE_MAX_BUCKET_READS, PAGE_MAX_LIMIT, readExceptionsHeadline, readExceptionsPage, readExceptionsView, readFullLedger, type PageResult,
} from '../../../../src/domain/enterprise/exceptions/ledgerStore';
import { mkWorld, depsOf, drive, gen, observation } from './persistFixtures.mts';

type W = ReturnType<typeof mkWorld>;
const call = async <T>(w: W, fn: () => Promise<T>): Promise<T> => { const r = await w.runAsync(fn, { limitMs: 600_000 }); if (r.status !== 'COMPLETED') throw new Error(`${r.status}: ${(r.error as Error)?.message}`); return r.value as T; };
const ui = async <T>(w: W, fn: () => Promise<T>) => w.runUi(fn, { limitMs: 25_000 });
const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8');
const ok = (r: PageResult) => { if (r.status !== 'OK') throw new Error(`page ${r.status}`); return r; };
async function allPages(w: W, kv: ReturnType<typeof depsOf>['kv'], req: { limit?: number; scope?: 'ACTIONABLE' | 'ALL'; filter?: Record<string, unknown> }) {
  const pages: Array<Extract<PageResult, { status: 'OK' }>> = []; let cursor: string | null = null;
  for (let i = 0; i < 5000; i++) { const p = ok(await call(w, () => readExceptionsPage(kv, { ...req, cursor } as never))); pages.push(p); if (p.complete) break; cursor = p.nextCursor; }
  return pages;
}
const mixed = (n: number) => gen(n, 0, (i) => (i % 7 === 0 ? { severity: 'CRITICAL' } : i % 5 === 0 ? { exposure: 3 } : {}));

describe('R76h bounded exception-ledger readers', () => {
  it('NEGATIVE CONTROL: the old reader at 10,000 findings is over the 5 MB response limit; headline and every page are not', async () => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('n1', 1, gen(10_000, 0, () => ({ severity: 'HIGH' }))));
    const old = await ui(w, () => readExceptionsView(deps.kv)); expect(old.status).toBe('RESPONSE_TOO_LARGE'); expect(old.responseBytes).toBeGreaterThan(5_000_000);
    const head = await ui(w, () => readExceptionsHeadline(deps.kv)); expect(head.status).toBe('COMPLETED'); expect(head.responseBytes!).toBeLessThan(400_000);
    expect(head.value!.actionableTotal).toBe(10_000); expect(head.value!.view.actionable.length).toBe(HEADLINE_TOP);
    const page = await ui(w, () => readExceptionsPage(deps.kv, { limit: PAGE_MAX_LIMIT })); expect(page.status).toBe('COMPLETED'); expect(page.responseBytes!).toBeLessThan(400_000);
  }, 120_000);

  it('headline: top items equal the head of the full priority order; summary counts equal a recount of the full ledger; quiet counts equal the full view', async () => {
    const w = mkWorld(), deps = depsOf(w);
    await drive(w, deps, observation('h1', 1, [...mixed(1500), ...gen(6, 9000, () => ({ severity: 'CRITICAL' }))])); await drive(w, deps, observation('h2', 2, [...mixed(1500).map((f, i) => (i % 40 === 3 ? { ...f, exposure: 9 } : f)), ...gen(6, 9000, () => ({ severity: 'CRITICAL' }))]));
    const full = (await call(w, () => readFullLedger(deps.kv)))!; const expected = buildExceptionsView(full); const h = (await call(w, () => readExceptionsHeadline(deps.kv, 50)))!;
    expect(JSON.stringify(h.view.actionable)).toBe(JSON.stringify(expected.actionable.slice(0, 50))); expect(h.view.quiet).toEqual(expected.quiet); expect(h.actionableTotal).toBe(expected.actionable.length);
    const count = (f: (x: typeof expected.actionable[number]) => string) => { const o: Record<string, number> = {}; for (const x of expected.actionable) o[f(x)] = (o[f(x)] ?? 0) + 1; return o; };
    expect(h.summary.bySeverity).toEqual(count((x) => x.severity)); expect(h.summary.byState).toEqual(count((x) => x.state)); expect(h.summary.byFinding).toEqual(count((x) => x.findingId)); expect(h.summary.byGroup).toEqual(count((x) => String(x.group)));
    expect(Object.values(h.summary.bySeverity).reduce((a, b) => a + b, 0)).toBe(h.actionableTotal);
    const proj = count((x) => x.projectId); expect(h.summary.projectsDistinct).toBe(Object.keys(proj).length);
    expect(h.summary.topProjects.reduce((s, p) => s + p.count, 0) + h.summary.otherProjectsActionable).toBe(h.actionableTotal);
  }, 120_000);

  it.each([{ scope: 'ALL' as const }, { scope: 'ACTIONABLE' as const }])('complete detail ($scope): pages cover every entry exactly once in the stable (bucket, identityKey) order', async ({ scope }) => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('p1', 1, mixed(2500))); await drive(w, deps, observation('p2', 2, mixed(2500).slice(0, 2200)));
    const full = (await call(w, () => readFullLedger(deps.kv)))!; const expected = buildExceptionsView(full);
    const want = (scope === 'ALL' ? Object.keys(full.entries) : expected.actionable.map((x) => x.identityKey)).sort((a, b) => (bucketOf(a) < bucketOf(b) ? -1 : bucketOf(a) > bucketOf(b) ? 1 : a < b ? -1 : a > b ? 1 : 0));
    const pages = await allPages(w, deps.kv, { limit: 97, scope }); const got = pages.flatMap((p) => p.items.map((i) => i.identityKey));
    expect(got).toEqual(want); expect(new Set(got).size).toBe(got.length); expect(pages.every((p) => p.items.length <= 97 && p.bucketsRead <= PAGE_MAX_BUCKET_READS)).toBe(true);
    expect(pages.every((p) => p.snapshot.version === pages[0].snapshot.version)).toBe(true); expect(pages[pages.length - 1].complete).toBe(true);
    if (scope === 'ALL') expect(want.length).toBe(Object.keys(full.entries).length);
  }, 120_000);

  it('server-side filter pages return exactly the matching entries; a filter that matches nothing terminates with complete=true and no items; each call is bounded', async () => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('f1', 1, mixed(3000)));
    const full = (await call(w, () => readFullLedger(deps.kv)))!; const crit = Object.values(full.entries).filter((e) => e.severity === 'CRITICAL').map((e) => e.identityKey).sort();
    const pages = await allPages(w, deps.kv, { limit: 50, scope: 'ALL', filter: { severity: 'CRITICAL' } }); expect(pages.flatMap((p) => p.items.map((i) => i.identityKey)).sort()).toEqual(crit);
    const none = await allPages(w, deps.kv, { limit: 50, scope: 'ALL', filter: { projectId: 'no-such-project' } }); expect(none.flatMap((p) => p.items)).toHaveLength(0); expect(none[none.length - 1].complete).toBe(true);
    expect(none.every((p) => p.bucketsRead <= PAGE_MAX_BUCKET_READS)).toBe(true); expect(none.length).toBeGreaterThan(1);                      // the bound forces several empty pages (cursor advances), never one unbounded read
  }, 120_000);

  it('the cursor pins one snapshot: a newer committed ledger gives SNAPSHOT_CHANGED (naming both versions), never a mixed page set; the first page of the new snapshot works', async () => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('s1', 1, mixed(1200)));
    const p1 = ok(await call(w, () => readExceptionsPage(deps.kv, { limit: 30, scope: 'ALL' }))); expect(p1.nextCursor).not.toBeNull();
    await drive(w, deps, observation('s2', 2, mixed(1200).slice(0, 1000)));
    const r = await call(w, () => readExceptionsPage(deps.kv, { limit: 30, scope: 'ALL', cursor: p1.nextCursor }));
    expect(r).toMatchObject({ status: 'SNAPSHOT_CHANGED', pinned: { version: p1.snapshot.version }, current: { version: p1.snapshot.version + 1 } });
    const fresh = ok(await call(w, () => readExceptionsPage(deps.kv, { limit: 30, scope: 'ALL' }))); expect(fresh.snapshot.version).toBe(p1.snapshot.version + 1);
  }, 120_000);

  it('hostile cursors are refused without a read of attacker-chosen keys: malformed, wrong scope, other filter, forged version', async () => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('c1', 1, mixed(600)));
    const p1 = ok(await call(w, () => readExceptionsPage(deps.kv, { limit: 10, scope: 'ALL' }))); const c = p1.nextCursor!;
    for (const bad of ['!!!', 'a'.repeat(600), Buffer.from('{"v":"x"}').toString('base64url'), Buffer.from('not json').toString('base64url')]) expect(await call(w, () => readExceptionsPage(deps.kv, { cursor: bad, scope: 'ALL' }))).toMatchObject({ status: 'CURSOR_INVALID' });
    expect(await call(w, () => readExceptionsPage(deps.kv, { cursor: c, scope: 'ACTIONABLE' }))).toMatchObject({ status: 'CURSOR_INVALID', reason: 'CURSOR_REQUEST_MISMATCH' });
    expect(await call(w, () => readExceptionsPage(deps.kv, { cursor: c, scope: 'ALL', filter: { severity: 'HIGH' } }))).toMatchObject({ status: 'CURSOR_INVALID', reason: 'CURSOR_REQUEST_MISMATCH' });
    const forged = encodeCursor({ ...(JSON.parse(Buffer.from(c, 'base64url').toString()) as never), v: 99 }); expect(await call(w, () => readExceptionsPage(deps.kv, { cursor: forged, scope: 'ALL' }))).toMatchObject({ status: 'SNAPSHOT_CHANGED' });
  }, 120_000);

  it('no ledger yet is NO_LEDGER (never an empty all-clear page)', async () => {
    const w = mkWorld(), deps = depsOf(w);
    expect((await call(w, () => readExceptionsView(deps.kv)))?.coverage.state, 'old reader: an empty ledger looks like a COMPLETE all-clear').toBe('COMPLETE'); expect(await call(w, () => readExceptionsPage(deps.kv, {}))).toEqual({ status: 'NO_LEDGER' }); expect(await call(w, () => readExceptionsHeadline(deps.kv))).toBeNull(); void evaluateAndPersist;
  });
});
