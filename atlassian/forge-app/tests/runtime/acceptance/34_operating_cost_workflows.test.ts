/**
 * R76d: operating-cost measurement, part 3: customer workflows per installation size. (a) collection as an async job, the dashboard read and the evidence-pack export through the shipped resolver (small / medium
 * always, large with FT_SCALE_FULL=1); (b) the remediation list (`ft_remDiscover_v1`) at 20 / 300 / 990 campaign items, first page, second page, and with 8 rows linked. Per workflow: storage reads and writes,
 * bytes read and written (storage value bytes), Jira calls and points, serialized response bytes, virtual invocation time (harness latency constants) and harness wall time (CPU of the simulation).
 * EVIDENCE CLASS: LOCAL HARNESS. NOT hosted. Artifact: tests/support/scale/results/operating_cost_workflows.json (FT_WRITE_COST=1 rewrites; otherwise compared, wall-clock fields excluded).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/api', async () => (await import('../../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/resolver', async () => (await import('../../support/scale/product.mts')).resolverMock());
process.env.FT_VERIFY_NO_MAIN = '1';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorld, JiraQuotaPool } from '../../support/scale/index.mts';
import { runReview, exportPack, dashboard, latestSnapshot, warmUp } from '../../support/scale/product.mts';
import { probe, withoutWall } from '../../support/scale/costMeter.mts';
import { listWorld } from '../../support/enterprise/remediationListWorld.mts';
import type { IssueView } from '../../../src/domain/enterprise/remediationDiscovery';

vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });
const FULL = process.env.FT_SCALE_FULL === '1'; const WRITE = process.env.FT_WRITE_COST === '1';
const ARTIFACT = join(__dirname, '../../support/scale/results/operating_cost_workflows.json');
const START = Date.UTC(2026, 11, 5, 10, 0, 0);
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
const bytes = (v: unknown): number | null => (v === undefined ? null : Buffer.byteLength(JSON.stringify(v), 'utf8'));

async function measureProduct(cls: 'small' | 'medium' | 'large') {
  H.world = createWorld({ tenant: cls, onTick: (ms) => vi.setSystemTime(ms), startMs: START, pool: new JiraQuotaPool(1e12, 'global') }); const w = H.world;
  await warmUp();
  const dc = probe(w); const rc = await runReview(w, 'async'); const collection = { status: rc.status, virtualInvocationMs: rc.elapsedMs, responseBytes: bytes((rc as any).value), ...dc() };
  const snap = latestSnapshot(w);
  const dd = probe(w); const rd = await w.runUi(() => dashboard()); const dash = { status: rd.status, virtualInvocationMs: rd.elapsedMs, responseBytes: bytes((rd as any).value), ...dd() };
  const de = probe(w); const re = snap ? await w.runUi(() => exportPack(snap.snapshotId)) : null; const exp = re ? { status: re.status, virtualInvocationMs: re.elapsedMs, responseBytes: (re as any).responseBytes ?? bytes((re as any).value), ...de() } : null;
  const dui = probe(w); const rui = await (async () => { const w2 = createWorld({ tenant: cls, onTick: (ms) => vi.setSystemTime(ms), startMs: START, pool: new JiraQuotaPool(1e12, 'global') }); H.world = w2; const d = probe(w2); const r = await runReview(w2, 'ui'); return { status: r.status, virtualInvocationMs: r.elapsedMs, ...d() }; })();
  void dui;
  return { collectionAsync900s: collection, dashboardRead: dash, exportPack: exp, collectionAsUi25s: rui, storedSnapshotBytes: snap ? bytes(snap) : null };
}

const marker = (id: string, findingId: string): IssueView => ({ authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary: 'task', statusCategory: 'TODO', resolved: false, markers: [{ source: 'LABEL', findingId, evidenceHash: null }] });
async function measureList(n: number) {
  const w = await listWorld(n); const out: Record<string, unknown> = {}; w.reset();
  const slim = (c: any, r: { bytes: number; ms: number }) => ({ kvsReads: c.storageReads, kvsWrites: c.storageWrites, bytesRead: c.storageBytesRead, listCalls: c.storageListCalls, jiraSearch: c.jiraSearch, jiraBatchedSearch: c.jiraBatchedSearch, jiraDirectReads: c.jiraGet, jiraProjectKey: c.jiraProjectKey, responseBytes: r.bytes, wallMs: Math.round(r.ms) });
  const p1 = await w.call(); out.page1Unlinked = { visibleRows: p1.result.data.rows.length, ...slim(p1.counts, p1) };
  if (p1.result.data.nextCursor) { w.reset(); const p2 = await w.call(p1.result.data.nextCursor); out.page2Unlinked = { visibleRows: p2.result.data.rows.length, ...slim(p2.counts, p2) }; }
  const ids = p1.result.data.rows.map((r: { reviewItemId: string; findingId: string }) => ({ id: r.reviewItemId, f: r.findingId }));
  [...new Set(ids.map((x: { f: string }) => x.f))].forEach((f, i) => w.issues.push(marker(String(100 + i), f as string)));
  w.reset(); for (const x of ids) await w.discover(x.id); out.discoverEightRows = { kvsReads: w.counts.storageReads, kvsWrites: w.counts.storageWrites, bytesRead: w.counts.storageBytesRead, jiraSearch: w.counts.jiraSearch, jiraDirectReads: w.counts.jiraGet };
  w.reset(); const p1l = await w.call(); out.page1EightLinked = { visibleRows: p1l.result.data.rows.length, ...slim(p1l.counts, p1l) };
  return { campaignItems: w.campaignItems, ...out };
}

describe('R76d customer-workflow operating-cost measurement (LOCAL HARNESS)', () => {
  const results: Record<string, unknown> = {};
  for (const cls of ['small', 'medium', 'large'] as const) {
    ((FULL || cls !== 'large') ? it : it.skip)(`${cls}: collection (async and UI), dashboard read, evidence-pack export`, async () => {
      const r: any = await measureProduct(cls); results[`product_${cls}`] = r;
      expect(r.collectionAsync900s.status).toBe('COMPLETED'); expect(r.dashboardRead.status).toBe('COMPLETED');
    });
  }
  for (const n of [20, 300, 990]) {
    it(`remediation list at ${n} campaign items`, async () => { const r: any = await measureList(n); results[`remediationList_${n}`] = r; expect(r.page1Unlinked.visibleRows).toBeGreaterThan(0); });
  }
  it('the committed artifact equals the fresh measurement (wall-clock fields excluded); FT_WRITE_COST=1 rewrites the entries that ran', () => {
    const stored = existsSync(ARTIFACT) ? JSON.parse(readFileSync(ARTIFACT, 'utf8')) : { cases: {} };
    const fresh = withoutWall(results);
    if (WRITE) { writeFileSync(ARTIFACT, JSON.stringify({ evidenceClass: 'LOCAL_HARNESS', note: 'FakeKvs/FakeJira and in-memory governance doubles, virtual time; not hosted; wall-clock fields excluded from comparison', cases: { ...stored.cases, ...JSON.parse(JSON.stringify(results)) } }, null, 1) + '\n'); return; }
    for (const c of Object.keys(fresh)) expect(fresh[c], c).toEqual(withoutWall(stored.cases[c]));
  });
});
