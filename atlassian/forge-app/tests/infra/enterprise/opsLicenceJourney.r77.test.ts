/** OPS-LICENCE (R77): measured inactive-account report plus a governed REVIEW queue; only supported outcomes, nothing executes, no saving claimed. The measured account series is the one seam that is replaced (committed collection runs are covered by the licence review tests). */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const series: { points: any[] } = { points: [] };
vi.mock('../../../src/infra/enterprise/accessIntelService', async (orig) => ({ ...(await orig<object>()), utilisationReview: async () => ({ series: series.points, unreadableRuns: 0, historyTruncated: false }) }));

import { opsLicenceModule, OPS_LICENCE_LAPSE_CLASS, UNSUPPORTED } from '../../../src/resolvers/enterprise/modules/opsLicence';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { backupWorld } from '../../support/r77/backupWorld.mts';

const point = (inactive: number) => ({ runId: 'run_1', collectedAtUtc: '2026-12-09T10:00:00Z', state: 'COMPLETE', counts: { total: 10, active: 10 - inactive, inactive, byType: { atlassian: 10, customer: 0, app: 0, other: 0 }, activeByType: { atlassian: 10 - inactive, customer: 0, app: 0, other: 0 } } });
const lc = (w: ReturnType<typeof backupWorld>, k: string, p: Record<string, unknown> = {}, who = 1) => w.invoke('licence', `ft_opsLicence${k}_v1`, p, who);

describe('ops licence review', () => {
  it('unwired: every key answers ENTERPRISE_ADAPTER_NOT_WIRED', async () => { const w = backupWorld({ wired: false }); for (const k of Object.keys(opsLicenceModule.resolvers)) expect(await w.invoke('licence', k, {}), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); });
  it('the report states measured counts only: no realised or potential saving, and lists the actions the platform does not support', async () => {
    series.points = [point(3)]; const w = backupWorld(); const r = await lc(w, 'Report'); expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.data.report.status).toBe('MEASURED'); expect(r.data.report.accounts.inactive).toBe(3); expect(r.data.report.savings).toMatchObject({ realised: 'NONE_CLAIMED', potential: 'NOT_COMPUTED' }); expect(r.data.unsupported).toEqual(UNSUPPORTED); expect(UNSUPPORTED.length).toBeGreaterThanOrEqual(5); expect(JSON.stringify(r.data)).not.toMatch(/\$|EUR|USD/);
    series.points = []; expect((await lc(w, 'Report')).data.report.status).toBe('NOT_AVAILABLE');
  });
  it('Queue stores one REVIEW_ONLY recommendation (deduped), executes nothing, and refuses when nothing is measured or nothing inactive', async () => {
    const w = backupWorld(); series.points = []; expect(await lc(w, 'Queue')).toMatchObject({ ok: false, code: 'NOT_MEASURED' }); series.points = [point(0)]; expect(await lc(w, 'Queue')).toMatchObject({ ok: false, code: 'NO_INACTIVE_ACCOUNTS_MEASURED' });
    series.points = [point(3)]; const q = await lc(w, 'Queue'); expect(q.ok, JSON.stringify(q)).toBe(true); expect(q.data).toMatchObject({ status: 'QUEUED', executable: false }); const again = await lc(w, 'Queue'); expect(again.data.status).toBe('ALREADY_QUEUED'); expect(again.data.recommendation.recId).toBe(q.data.recommendation.recId);
    const g = await lc(w, 'Get'); expect(g.data.queue).toHaveLength(1); expect((await lc(w, 'Get', { recId: q.data.recommendation.recId })).ok).toBe(true); expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
  });
  it('Decide records the outcome and changes nothing in the platform; the proposer is the same actor and is refused, a different administrator succeeds, an invalid decision is refused', async () => {
    const w = backupWorld(); series.points = [point(2)]; const q = await lc(w, 'Queue', {}, 1); const recId = q.data.recommendation.recId;
    expect(await lc(w, 'Decide', { recId, decision: 'MAYBE' }, 2)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); const self = await lc(w, 'Decide', { recId, decision: 'REVIEWED' }, 1); expect(self.ok).toBe(false);
    const d = await lc(w, 'Decide', { recId, decision: 'REVIEWED' }, 2); expect(d.ok, JSON.stringify(d)).toBe(true); expect(d.data.executable).toBe(false); expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
    const w2 = backupWorld(); const q2 = await lc(w2, 'Queue', {}, 1); const x = await lc(w2, 'Decide', { recId: q2.data.recommendation.recId, decision: 'DISMISSED' }, 2); expect(x.ok, JSON.stringify(x)).toBe(true);
  });
  it('licence table equals KEY_LAPSE_CLASS, the module validates, and the docs name every unsupported action', () => {
    for (const [k, c] of Object.entries(OPS_LICENCE_LAPSE_CLASS)) expect((KEY_LAPSE_CLASS as Record<string, string>)[k], k).toBe(c); expect(Object.keys(OPS_LICENCE_LAPSE_CLASS).sort()).toEqual(Object.keys(opsLicenceModule.resolvers).sort()); expect(validateEnterpriseModules([declareWiring(opsLicenceModule)])).toEqual([]);
    const doc = readFileSync(join(__dirname, '../../../docs/enterprise/OPEXEC_R77.md'), 'utf8'); expect(doc).toMatch(/Licence optimisation/); for (const u of UNSUPPORTED) expect(doc, u).toContain(u.slice(0, 40));
  });
});
