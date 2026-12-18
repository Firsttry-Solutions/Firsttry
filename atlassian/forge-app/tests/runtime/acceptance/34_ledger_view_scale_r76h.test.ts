/**
 * R76h: the administrator view of the exception ledger at 1k..100k findings, through the REAL resolver (registry guard + ft_getExceptionsView_v1): headline (summary + top 200) and the complete cursor-paged detail.
 * NEGATIVE CONTROL in every row: the pre-R76h reader (readExceptionsView, a DTO holding every actionable item) is measured as a 25 s UI invocation under the modelled 5,000,000-byte front-end response limit.
 * EVIDENCE CLASS: LOCAL HARNESS (FakeKvs, virtual clock, injected evidence descriptor): MEASURED_LOCAL, not hosted. Findings are never omitted to pass: the ledger keeps at most MAX_LEDGER_ENTRIES (20,000) and says so (FINDINGS_TRUNCATED).
 * Artifact: tests/support/scale/results/ledger_view_r76h.json (FT_WRITE_COST=1 rewrites the cases that ran; otherwise compared, wall-clock fields excluded). Sizes above 1k run with FT_SCALE_FULL=1.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { buildLedger } from '../../support/scale/ledgerWorkload.mts';
import { probe, withoutWall } from '../../support/scale/costMeter.mts';
import { request } from '../../support/enterprise/runtime.mts';
import { registerEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { governanceViewsModule } from '../../../src/resolvers/enterprise/modules/governanceViews';
import { readExceptionsView, readFullLedger, ledgerStatus } from '../../../src/domain/enterprise/exceptions/ledgerStore';

vi.setConfig({ testTimeout: 1_800_000, hookTimeout: 1_800_000 });
const FULL = process.env.FT_SCALE_FULL === '1'; const WRITE = process.env.FT_WRITE_COST === '1';
const ARTIFACT = join(__dirname, '../../support/scale/results/ledger_view_r76h.json');
const LIMIT = 5_000_000;
/** Virtual pause between two page requests of the walk (an administrator clicking, or a client that honours RATE_LIMITED): the KVS read budget of 4,000 units per minute is modelled, so an unpaced walk is correctly refused. ASSUMPTION: 1 s. */
const PAGE_PACE_MS = 1_000;
/** projects -> findings: every project carries 3 findings (anyone: two rules, any-logged-in: one). */
const CASES = [
  { name: 'findings999', projects: 333, big: false }, { name: 'findings5001', projects: 1_667, big: true }, { name: 'findings9999', projects: 3_333, big: true }, { name: 'findings19998', projects: 6_666, big: true },
  { name: 'findings20001', projects: 6_667, big: true }, { name: 'findings50001', projects: 16_667, big: true }, { name: 'findings89997', projects: 29_999, big: true },
  /** 33,334 projects exceed MAX_SUBSET_PROJECTS (30,000): the evidence subset is invalid, no rule can be evaluated, the ledger records coverage UNKNOWN with no entries (honest, never an all-clear). A product limit, not a view defect. */
  { name: 'findings100002', projects: 33_334, big: true },
] as const;

async function measure(projects: number, tag: string) {
  const { a, converged } = await buildLedger(projects, projects, tag, (w) => { H.world = w; });
  const defs: Record<string, (r: unknown) => Promise<any>> = {};
  registerEnterpriseModules({ define: (k: string, f: any) => { defs[k] = f; } }, [declareWiring(governanceViewsModule)], a.deps); a.transport.script = 'ADMIN';
  const world = a.rt.world; const st = await ledgerStatus(a.rt.kv); const full = await readFullLedger(a.rt.kv); const entries = Object.keys(full!.entries).length;
  const callView = async (payload: Record<string, unknown>) => { const d = probe(world); const r: any = await world.runUi(() => defs.ft_getExceptionsView_v1(request({ payload, accountId: 'SYN_admin', license: LICENSE.active as unknown })), { limitMs: 25_000 }); return { r, d: d() }; };
  // NEGATIVE CONTROL: the pre-R76h reader as the administrator view response
  const d0 = probe(world); const old: any = await world.runUi(() => readExceptionsView(a.rt.kv), { limitMs: 25_000 }); const oldD = d0();
  const oldReader = { status: old.status, responseBytes: old.responseBytes, virtualMs: old.elapsedMs, kvsReads: oldD.kvsReads, bytesRead: oldD.bytesRead };
  await world.advance(61_000);                                   // a fresh minute of the modelled KVS read budget for each phase
  const head = await callView({}); const hd = head.r.value?.data;
  const headline = { status: head.r.status, responseBytes: head.r.responseBytes, virtualMs: head.r.elapsedMs, kvsReads: head.d.kvsReads, bytesRead: head.d.bytesRead, items: hd?.items.length, notShown: hd?.notShown, summaryActionable: hd?.summary.actionable, bySeverity: hd?.summary.bySeverity, byFinding: hd?.summary.byFinding, projectsDistinct: hd?.summary.projectsDistinct, topProjectsListed: hd?.summary.topProjects.length };
  await world.advance(61_000);
  // complete paged detail through the resolver
  const seen = new Set<string>(); let cursor: string | null = null, pages = 0, maxBytes = 0, totalBytes = 0, maxMs = 0, reads = 0, bytesRead = 0, dups = 0, versions = new Set<number>(), pageStatuses = new Set<string>();
  for (let i = 0; i < 20_000; i++) {
    const p = await callView({ page: { limit: 100, ...(cursor ? { cursor } : {}) } }); const pd = p.r.value?.data; pageStatuses.add(`${p.r.status}/${pd?.pageStatus}`);
    if (p.r.status !== 'COMPLETED' || pd?.pageStatus !== 'OK') throw new Error(`page ${i}: ${p.r.status} ${pd?.pageStatus} ${JSON.stringify(p.r.value).slice(0, 300)}`);
    pages++; maxBytes = Math.max(maxBytes, p.r.responseBytes); totalBytes += p.r.responseBytes; maxMs = Math.max(maxMs, p.r.elapsedMs); reads += p.d.kvsReads; bytesRead += p.d.bytesRead; versions.add(pd.snapshot.version);
    for (const it of pd.items) { if (seen.has(it.ref)) dups++; seen.add(it.ref); }
    cursor = pd.nextCursor; if (pd.complete) break; await world.advance(PAGE_PACE_MS);
  }
  await world.advance(61_000);
  // an UNPACED burst of page requests is refused by the modelled KVS budget with RATE_LIMITED + a retry hint (never LEDGER_UNAVAILABLE / an empty page), and the same cursor works after waiting
  let rl: any = null, rlCursor: string | null = null; for (let i = 0; i < 400 && !rl; i++) { const p = await callView({ page: { limit: 100, ...(rlCursor ? { cursor: rlCursor } : {}) } }); const pd = p.r.value; if (pd?.ok === false) rl = { code: pd.code, reasons: pd.reasons, afterPages: i }; else { rlCursor = pd.data.nextCursor; if (pd.data.complete) break; } }
  if (rl) { await world.advance(61_000); const again = await callView({ page: { limit: 100, ...(rlCursor ? { cursor: rlCursor } : {}) } }); rl.recovered = again.r.value?.data?.pageStatus === 'OK'; }
  const actionableExpected = hd?.summary.actionable;
  const detail = { pacingMsBetweenPages: PAGE_PACE_MS, pages, itemsReturned: seen.size, duplicates: dups, maxPageResponseBytes: maxBytes, totalResponseBytes: totalBytes, maxPageVirtualMs: maxMs, totalKvsReads: reads, totalBytesRead: bytesRead, snapshotVersions: [...versions], statuses: [...pageStatuses] };
  await world.advance(61_000);
  // server-side filter equals the summary count
  const sev = Object.keys(hd?.summary.bySeverity ?? {})[0]; let filtered = 0, fc: string | null = null, fpages = 0;
  for (let i = 0; i < 20_000 && sev; i++) { const p = await callView({ page: { limit: 200, filter: { severity: sev }, ...(fc ? { cursor: fc } : {}) } }); const pd = p.r.value?.data; fpages++; filtered += pd.items.length; fc = pd.nextCursor; if (pd.complete) break; await world.advance(PAGE_PACE_MS); }
  return { projects, findingsGenerated: projects * 3, pumpsToConverge: converged, ledgerEntries: st.entryCount, entriesInFullRead: entries, ledgerCoverage: { state: full!.coverage.state, unknownScopes: [...full!.coverage.unknownScopes].filter((x: string) => x.startsWith('FINDINGS_TRUNCATED')) }, oldReader, headline, detail, unpacedBurst: rl, actionableExpected, filter: { severity: sev, itemsReturned: filtered, summaryCount: hd?.summary.bySeverity[sev], pages: fpages } };
}

describe('R76h exception-ledger administrator view at scale (LOCAL HARNESS, MEASURED_LOCAL)', () => {
  const results: Record<string, unknown> = {};
  for (const c of CASES) {
    ((FULL || !c.big) ? it : it.skip)(`${c.name}: headline and the complete paged detail stay under the response limit; every ledger entry is returned exactly once; the old reader is the negative control`, async () => {
      const r: any = await measure(c.projects, `view-${c.name}`); results[c.name] = r;
      if (c.projects > 30_000) { expect(r.ledgerEntries).toBe(0); expect(r.ledgerCoverage.state, 'nothing evaluable: UNKNOWN, never an all-clear').toBe('UNKNOWN'); expect(r.headline.status).toBe('COMPLETED'); expect(r.headline.responseBytes).toBeLessThan(5_000); return; }
      expect(r.pumpsToConverge).toBeGreaterThan(0);
      expect(r.headline.status).toBe('COMPLETED'); expect(r.headline.responseBytes).toBeLessThan(LIMIT / 10); expect(r.headline.items).toBeLessThanOrEqual(200); expect(r.headline.items + r.headline.notShown).toBe(r.actionableExpected);
      expect(r.detail.statuses).toEqual(['COMPLETED/OK']); expect(r.detail.maxPageResponseBytes).toBeLessThan(LIMIT / 10); expect(r.detail.duplicates).toBe(0); expect(r.detail.snapshotVersions).toHaveLength(1);
      expect(r.detail.itemsReturned, 'no omission: every actionable ledger entry is retrievable').toBe(r.actionableExpected); expect(r.actionableExpected).toBe(r.ledgerEntries);
      if (r.unpacedBurst) { expect(r.unpacedBurst).toMatchObject({ code: 'RATE_LIMITED', recovered: true }); expect(r.unpacedBurst.reasons[0]).toMatch(/try again in \d+ second/); }
      expect(r.filter.itemsReturned).toBe(r.filter.summaryCount);
      if (r.findingsGenerated > 20_000) { expect(r.ledgerCoverage.state).toBe('PARTIAL'); expect(r.ledgerCoverage.unknownScopes).toEqual([`FINDINGS_TRUNCATED:${r.findingsGenerated - 20_000}`]); expect(r.ledgerEntries).toBe(20_000); }
      if (r.ledgerEntries >= 10_000) expect(r.oldReader.status, 'negative control: the pre-R76h reader cannot be returned').toBe('RESPONSE_TOO_LARGE');
      if (r.ledgerEntries < 5_000) expect(r.oldReader.status).toBe('COMPLETED');
    });
  }
  it('the resolver refuses hostile or malformed page requests and never returns more than the limit; a one-item page walk covers every entry exactly once across bucket boundaries', async () => {
    const { a } = await buildLedger(40, 40, 'view-hostile', (w) => { H.world = w; }); const defs: Record<string, (r: unknown) => Promise<any>> = {};
    registerEnterpriseModules({ define: (k: string, f: any) => { defs[k] = f; } }, [declareWiring(governanceViewsModule)], a.deps); a.transport.script = 'ADMIN';
    const call = async (payload: Record<string, unknown>) => { await a.rt.world.advance(1_000); const r: any = await a.rt.world.runUi(() => defs.ft_getExceptionsView_v1(request({ payload, accountId: 'SYN_admin', license: LICENSE.active as unknown })), { limitMs: 25_000 }); return r.value; };
    for (const bad of [{ page: { limit: 0 } }, { page: { limit: 201 } }, { page: { limit: 1.5 } }, { page: { scope: 'EVERYTHING' } }, { page: { cursor: '../../etc' } }, { page: { cursor: 'x'.repeat(513) } }, { page: { filter: { severity: 'high' } } }, { page: { filter: { projectId: 'a b' } } }, { page: { filter: { sql: '1' } } }, { page: { extra: 1 } }, { notpage: 1 }, { page: 'x' }])
      expect(await call(bad as never), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const seen: string[] = []; let cursor: string | null = null;
    for (let i = 0; i < 400; i++) { const r = await call({ page: { limit: 1, scope: 'ALL', ...(cursor ? { cursor } : {}) } }); expect(r.data.items.length).toBeLessThanOrEqual(1); seen.push(...r.data.items.map((x: any) => x.ref)); cursor = r.data.nextCursor; if (r.data.complete) break; }
    const full = await readFullLedger(a.rt.kv); expect(seen.length).toBe(Object.keys(full!.entries).length); expect(new Set(seen).size).toBe(seen.length);
    const first = await call({ page: { limit: 1, scope: 'ALL' } }); expect(await call({ page: { limit: 1, scope: 'ACTIONABLE', cursor: first.data.nextCursor } })).toMatchObject({ ok: false, code: 'REQUEST_INVALID', reasons: ['CURSOR_REQUEST_MISMATCH'] });
  });
  it('the committed artifact equals the fresh measurement (wall-clock fields excluded); FT_WRITE_COST=1 rewrites the entries that ran', () => {
    const stored = existsSync(ARTIFACT) ? JSON.parse(readFileSync(ARTIFACT, 'utf8')) : { cases: {} }; const fresh = withoutWall(results);
    if (WRITE) { writeFileSync(ARTIFACT, JSON.stringify({ evidenceClass: 'LOCAL_HARNESS', label: 'MEASURED_LOCAL', note: 'FakeKvs, virtual time, injected evidence descriptor; not hosted; wall-clock fields excluded from comparison', cases: { ...stored.cases, ...JSON.parse(JSON.stringify(results)) } }, null, 1) + '\n'); return; }
    for (const c of Object.keys(fresh)) expect(fresh[c], c).toEqual(withoutWall(stored.cases[c]));
  });
});
