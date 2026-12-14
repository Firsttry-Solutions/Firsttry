/** OPS-LICENCE VARIANT (R77): the licence-utilisation review is wired ONLY by the isolated variant overlay and ONLY while ENTERPRISE_OPS_LICENCE is exactly 'true'. Real handler path (module resolvers with the wiring the overlay supplies). Adds no scope; review-only; no saving claimed; no seat figure. */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const series: { points: any[] } = { points: [] };
vi.mock('../../src/infra/enterprise/accessIntelService', async (orig) => ({ ...(await orig<object>()), utilisationReview: async () => ({ series: series.points, unreadableRuns: 0, historyTruncated: false }) }));

import { opsLicenceModule } from '../../src/resolvers/enterprise/modules/opsLicence';
import { opsLicenceWiringFor, OPS_LICENCE_FLAG } from '../../variants/ops-licence/opsLicenceFlag';
import { backupWorld } from '../support/r77/backupWorld.mts';

const APP = join(__dirname, '../..');
const point = { runId: 'run_1', collectedAtUtc: '2026-12-09T10:00:00Z', state: 'COMPLETE', counts: { total: 10, active: 7, inactive: 3, byType: { atlassian: 10, customer: 0, app: 0, other: 0 }, activeByType: { atlassian: 7, customer: 0, app: 0, other: 0 } } };
const worldFor = (env: Record<string, string | undefined>) => backupWorld({ wired: opsLicenceWiringFor(env) !== undefined });
const call = (w: ReturnType<typeof backupWorld>, k: string, p: Record<string, unknown> = {}, who = 1) => w.invoke('licence', `ft_opsLicence${k}_v1`, p, who);

describe('ops-licence variant wiring', () => {
  it('the flag is default OFF and exact: only the string true wires the step', () => {
    expect(OPS_LICENCE_FLAG).toBe('ENTERPRISE_OPS_LICENCE');
    for (const v of [undefined, '', 'false', 'TRUE', '1', 'true ']) expect(opsLicenceWiringFor({ ENTERPRISE_OPS_LICENCE: v }), String(v)).toBeUndefined();
    expect(opsLicenceWiringFor({})).toBeUndefined(); expect(opsLicenceWiringFor({ ENTERPRISE_OPS_LICENCE: 'true' })).toEqual({ enabled: true });
  });
  it('flag OFF: every key answers ENTERPRISE_ADAPTER_NOT_WIRED', async () => {
    const w = worldFor({}); for (const k of Object.keys(opsLicenceModule.resolvers)) expect(await w.invoke('licence', k, {}), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' });
  });
  it('flag ON: report, queue and an independent decision work; proposer cannot decide; no claim, no seat figure, nothing changes in Jira', async () => {
    const w = worldFor({ ENTERPRISE_OPS_LICENCE: 'true' }); series.points = [point];
    const r = await call(w, 'Report'); expect(r.ok, JSON.stringify(r)).toBe(true); expect(r.data.report.savings).toMatchObject({ realised: 'NONE_CLAIMED', potential: 'NOT_COMPUTED' });
    expect(JSON.stringify(r.data).toLowerCase()).not.toMatch(/"seats?[a-z]*":\s*[0-9]/);
    const q = await call(w, 'Queue'); expect(q.ok, JSON.stringify(q)).toBe(true); expect(q.data).toMatchObject({ status: 'QUEUED', executable: false }); const recId = q.data.recommendation.recId;
    expect((await call(w, 'Decide', { recId, decision: 'REVIEWED' }, 1)).ok).toBe(false);
    const d = await call(w, 'Decide', { recId, decision: 'REVIEWED' }, 2); expect(d.ok, JSON.stringify(d)).toBe(true); expect(d.data.executable).toBe(false);
    expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
  });
  it('isolated and scope-neutral: the shipped overlay-free tree has no wiring, the variant manifest adds comment lines only, the overlay wires only deps.opsLicence', () => {
    const shipped = readFileSync(join(APP, 'manifest.yml'), 'utf8'); const v = readFileSync(join(APP, 'variants/ops-licence/manifest.ops-licence.variant.yml'), 'utf8'); expect(v.startsWith(shipped)).toBe(true); const extra = v.slice(shipped.length).split('\n').filter((l) => l.trim() !== ''); expect(extra.length).toBeGreaterThan(0); for (const l of extra) expect(l, 'only comment lines are added: no scope, no external block').toMatch(/^#/);
    expect(JSON.parse(readFileSync(join(APP, 'variants/ops-licence/overlay.json'), 'utf8')).wires).toEqual(['deps.opsLicence']);
    for (const f of ['src/infra/enterprise/deps.ts', 'src/resolvers/enterprise/registry.ts', 'src/resolvers/enterprise/modules.ts']) expect(readFileSync(join(APP, f), 'utf8'), f).not.toMatch(/opsLicenceWiringFor|ENTERPRISE_OPS_LICENCE/);
  });
});
