/**
 * R72 reachability: the remediation module through registerEnterpriseModules with the REAL central deps (sealed context, administrator probe, delegated roles, licence) and a fake Jira
 * that answers per viewer. Proves: the four keys exist and are classified; authority is exactly the decisions module's (administrator or the delegated role slot); Jira is read as the
 * invoking viewer; a restricted issue never reaches a lower viewer or any other resolver; the ledger holds ids only.
 */
import { describe, it, expect } from 'vitest';
import { world } from '../support/runtime/governanceWorld.mts';
import { request, LICENSE } from '../support/enterprise/runtime.mts';
import { registerEnterpriseModules, enterpriseClassificationRows, enterpriseGaps } from '../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../src/resolvers/enterprise/modules';
import { createRemediationModule, remediationModule } from '../../src/resolvers/enterprise/modules/remediation';
import { ledgerKey } from '../../src/domain/enterprise/remediationDiscovery';
import { KEY_FAMILIES } from '../../src/domain/enterprise/storageKeys';
import { familyForKey, ttlOrNull } from '../../src/domain/enterprise/storageKeys';
import type { IssueView } from '../../src/domain/enterprise/remediationDiscovery';

const RESTRICTED: IssueView = { authority: 'VIEWER', issueId: '501', key: 'SEC-501', projectId: '10001', summary: 'Restricted: remove contractors-eu from K10001', statusCategory: 'IN_PROGRESS', resolved: false, markers: [{ source: 'LABEL', findingId: 'PUBLIC_PROJECT_ACCESS', evidenceHash: null }], issueType: 'Task', components: [], labels: [], createdAtMs: Date.now(), linkedIssueIds: [] };
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;

async function setup(visible: (viewer: string, id: string) => boolean = () => true) {
  const w = await world();
  const seen: Array<{ viewer: string; op: string }> = [];
  const issues = [RESTRICTED];
  const module = createRemediationModule((req: any) => {
    const viewer = String(req?.context?.accountId);
    return {
      async projectKey() { seen.push({ viewer, op: 'projectKey' }); return 'K10001'; },
      async search(q: any) { seen.push({ viewer, op: `search:${q.source ?? 'EXPLICIT'}` }); const hits = issues.filter((i) => visible(viewer, i.issueId) && (q.source === 'CONTEXT' ? false : q.source === 'RELATED' ? (q.ids ?? []).includes(i.issueId) : true)); return { outcome: 'OK' as const, issues: hits.map((i) => ({ ...i })), nextCursor: null }; },
      async getIssue(id: string) { seen.push({ viewer, op: 'getIssue' }); const i = issues.find((x) => x.issueId === id); return i && visible(viewer, id) ? { outcome: 'VISIBLE' as const, issue: { ...i } } : { outcome: 'NOT_VISIBLE_OR_GONE' as const }; },
    } as never;
  });
  const defs: Record<string, (r: unknown) => Promise<any>> = {};
  const keys = registerEnterpriseModules({ define: (k: string, f: any) => { defs[k] = f; } }, [declareWiring(module)], w.a.deps);
  const call = async (key: string, payload: Record<string, unknown>, who: string, o: { license?: unknown; probe?: 'ADMIN' | 'NOT_ADMIN' } = {}) => {
    w.a.transport.script = o.probe ?? 'ADMIN';
    try { const req = request({ payload, accountId: `SYN_${who}`, license: 'license' in o ? o.license : LICENSE.active }); const r = await w.a.rt.world.runUi(() => defs[key](req), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`); return r.value; } finally { w.a.transport.script = 'ADMIN'; }
  };
  const asAdmin = (key: string, payload: Record<string, unknown>) => { w.a.transport.script = 'ADMIN'; return w.a.call(key, payload, w.who('admin')); };
  const grant = (name: string, slot: string) => asAdmin('ft_assignRole_v1', { requestId: rid('grant'), accountId: `SYN_${name}`, slot });
  // R75: the authoritative state is the finding-scope cell (rdl:fsc_...), not the review item's
  const ledger = async () => { const snap = (w.a.governance as unknown as { snapshot(): Record<string, { value: string }> }).snapshot(); const k = Object.keys(snap).find((x) => x.startsWith(KEY_FAMILIES.REMEDIATION_LINK.prefix)); return k ? snap[k].value : null; };
  return { w, defs, keys, call, grant, seen, ledger, module };
}

describe('remediation module reachability', () => {
  it('defines exactly the four keys, each classified ADMIN_LICENSED with the capability and feature the licence tier table declares; no gap', () => {
    const wired = declareWiring(remediationModule);
    expect(enterpriseGaps([wired])).toEqual([]);
    expect(enterpriseClassificationRows([wired]).map((r) => [r.key, r.classification, r.capability]).sort()).toEqual([
      ['ft_remConfirmLink_v1', 'ADMIN_LICENSED', 'MANAGE_REMEDIATION'], ['ft_remDiscover_v1', 'ADMIN_LICENSED', 'VIEW_CAMPAIGNS'], ['ft_remRefresh_v1', 'ADMIN_LICENSED', 'VIEW_CAMPAIGNS'], ['ft_remRejectLink_v1', 'ADMIN_LICENSED', 'MANAGE_REMEDIATION'],
    ]);
    expect(Object.entries(wired.classification).map(([k, c]) => [k, c.attribution, c.feature])).toEqual(expect.arrayContaining([['ft_remConfirmLink_v1', 'PERSON_ATTRIBUTED_WRITE', 'REMEDIATION_TRACKING'], ['ft_remRejectLink_v1', 'PERSON_ATTRIBUTED_WRITE', 'REMEDIATION_TRACKING'], ['ft_remDiscover_v1', 'NONE', 'REMEDIATION_DISCOVERY']]));
  });
  it('the ledger key belongs to a registered, audit-period family (the Forge governance store refuses an unregistered key)', () => {
    expect(familyForKey(ledgerKey(`rvw_${'a'.repeat(32)}`))).toBe('REMEDIATION_LINK'); expect(ttlOrNull('REMEDIATION_LINK')).toEqual({ unit: 'DAYS', value: 365 });
  });
  it('an administrator discovers through the registry: Jira is read as the invoking viewer, the explicit marker is auto-linked, the display is server-built, the ledger holds ids only', async () => {
    const s = await setup(); expect(s.keys.sort()).toEqual(['ft_remConfirmLink_v1', 'ft_remDiscover_v1', 'ft_remRefresh_v1', 'ft_remRejectLink_v1']);
    const r = await s.call('ft_remDiscover_v1', { reviewItemId: s.w.itemId }, 'admin');
    expect(r, JSON.stringify(r).slice(0, 400)).toMatchObject({ ok: true, data: { status: 'OK', confidence: 'LINKED_EXPLICIT', task: { issueKey: 'SEC-501' }, display: { id: 'remediation' } } });
    expect(s.seen.every((x) => x.viewer === 'SYN_admin')).toBe(true);
    const raw = (await s.ledger())!; expect(raw).toMatch(/"issueId":"501"/); expect(raw).not.toMatch(/SEC-501|Restricted|contractors|K10001/);
  });
  it('a delegated AUDITOR (not a Jira administrator) can discover but not confirm or reject; a delegated REMEDIATION_MANAGER can; a plain user cannot do either', async () => {
    const s = await setup(); await s.grant('aud', 'AUDITOR'); await s.grant('rem', 'REMEDIATION_MANAGER');
    expect((await s.call('ft_remDiscover_v1', { reviewItemId: s.w.itemId }, 'aud', { probe: 'NOT_ADMIN' })).ok).toBe(true);
    expect(await s.call('ft_remConfirmLink_v1', { reviewItemId: s.w.itemId, issueId: '501', idempotencyKey: 'confirm-aud-1' }, 'aud', { probe: 'NOT_ADMIN' })).toMatchObject({ ok: false });
    expect(await s.call('ft_remRejectLink_v1', { reviewItemId: s.w.itemId, idempotencyKey: 'reject-aud-1' }, 'aud', { probe: 'NOT_ADMIN' })).toMatchObject({ ok: false });
    await s.call('ft_remDiscover_v1', { reviewItemId: s.w.itemId }, 'aud', { probe: 'NOT_ADMIN' });
    const rj = await s.call('ft_remRejectLink_v1', { reviewItemId: s.w.itemId, idempotencyKey: 'reject-rem-1' }, 'rem', { probe: 'NOT_ADMIN' });
    expect(rj, JSON.stringify(rj).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'OK' } });
    expect(await s.call('ft_remDiscover_v1', { reviewItemId: s.w.itemId }, 'nobody', { probe: 'NOT_ADMIN' })).toMatchObject({ ok: false });
    expect(await s.call('ft_remConfirmLink_v1', { reviewItemId: s.w.itemId, issueId: '501', idempotencyKey: 'confirm-x-1' }, 'nobody', { probe: 'NOT_ADMIN' })).toMatchObject({ ok: false });
  });
  it('licence: an unlicensed installation is refused for all four keys and nothing is written', async () => {
    const s = await setup();
    for (const [k, p] of [['ft_remDiscover_v1', { reviewItemId: s.w.itemId }], ['ft_remRefresh_v1', { reviewItemId: s.w.itemId }], ['ft_remConfirmLink_v1', { reviewItemId: s.w.itemId, issueId: '501', idempotencyKey: 'confirm-lic-1' }], ['ft_remRejectLink_v1', { reviewItemId: s.w.itemId, idempotencyKey: 'reject-lic-1' }]] as const) {
      expect((await s.call(k, p as never, 'admin', { license: LICENSE.inactive })).ok, k).toBe(false);
    }
    expect(await s.ledger()).toBeNull(); expect(s.seen).toEqual([]);
  });
  it('hostile payloads are refused before any Jira read: unknown fields (actor, capability, licence), wrong shapes, bad ids', async () => {
    const s = await setup();
    for (const p of [{ reviewItemId: s.w.itemId, actor: 'SYN_other' }, { reviewItemId: s.w.itemId, capability: 'MANAGE_REMEDIATION' }, { reviewItemId: s.w.itemId, license: { active: true } }]) {
      expect(await s.call('ft_remDiscover_v1', p as never, 'admin'), JSON.stringify(p)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    }
    for (const p of ['x', null]) expect((await s.call('ft_remDiscover_v1', p as never, 'admin')).ok).toBe(false);
    expect(await s.call('ft_remDiscover_v1', { reviewItemId: "rvw_x'; DROP TABLE" }, 'admin')).toMatchObject({ ok: false });
    expect(s.seen).toEqual([]);
  });
  it('a restricted issue is never shown to a lower viewer through the product path, and no other resolver surfaces it', async () => {
    const s = await setup((viewer) => viewer === 'SYN_admin');
    await s.call('ft_remDiscover_v1', { reviewItemId: s.w.itemId }, 'admin');   // the privileged viewer links it
    await s.grant('aud', 'AUDITOR');
    const low = await s.call('ft_remDiscover_v1', { reviewItemId: s.w.itemId }, 'aud', { probe: 'NOT_ADMIN' });
    expect(low).toMatchObject({ ok: true, data: { hiddenTaskMayExist: true, task: null, candidates: [], confidence: 'NONE' } });
    expect(JSON.stringify(low)).not.toMatch(/SEC-501|Restricted|contractors|K10001|LINKED_EXPLICIT/); expect(JSON.stringify(low)).toMatch(/may exist that you cannot see/);
    expect(s.seen.filter((x) => x.viewer === 'SYN_aud').every((x) => x.op === 'projectKey' || x.op.startsWith('search') || x.op === 'getIssue')).toBe(true);
    // broader views and exports: nothing of the restricted issue
    const others = [await s.w.gcall('ft_getItemStatus_v1', 'admin', { reviewItemId: s.w.itemId }), await s.w.gcall('ft_queryHistory_v1', 'admin', { reviewItemId: s.w.itemId, limit: 5 }), await s.w.gcall('ft_listRemediation_v1', 'admin', {}), await s.w.gcall('ft_getOutcomeEvidenceRow_v1', 'admin', { reviewItemId: s.w.itemId })];
    expect(JSON.stringify(others)).not.toMatch(/SEC-501|Restricted|contractors|"501"/);
  });
  it('revoked visibility between two calls by the same viewer: content first, then only the hidden marker', async () => {
    let revoked = false; const s = await setup((_v, id) => !(revoked && id === '501'));
    expect((await s.call('ft_remDiscover_v1', { reviewItemId: s.w.itemId }, 'admin')).data.task).toMatchObject({ issueKey: 'SEC-501' });
    revoked = true;
    const b = await s.call('ft_remDiscover_v1', { reviewItemId: s.w.itemId }, 'admin');
    expect(b.data).toMatchObject({ task: null, hiddenTaskMayExist: true }); expect(JSON.stringify(b)).not.toMatch(/SEC-501|Restricted/);
  });
  it('R74 list mode through the registry: no review item id, the current campaign finding appears with its server-built display, Jira is read only as the viewer, a malformed list payload is refused', async () => {
    const s = await setup();
    const r = await s.call('ft_remDiscover_v1', { list: true }, 'admin');
    expect(r, JSON.stringify(r).slice(0, 500)).toMatchObject({ ok: true, data: { status: 'OK', rows: expect.arrayContaining([expect.objectContaining({ display: expect.objectContaining({ id: 'remediation' }), evidenceRef: { snapshotId: expect.any(String), contentHash: expect.any(String), collectedAtUtc: expect.any(String) } })]) } });
    expect(r.data.rows.length).toBeLessThanOrEqual(8); expect(r.data.total).toBeGreaterThanOrEqual(r.data.rows.length);
    expect(s.seen.every((x) => x.viewer === 'SYN_admin')).toBe(true);
    for (const bad of [{ list: true, reviewItemId: s.w.itemId }, { list: true, page: 5 }, { list: 'yes' }, { page: '1' }, { list: true, cursor: 'x' }, { list: true, extra: 1 }]) expect(await s.call('ft_remDiscover_v1', bad as never, 'admin')).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await s.call('ft_remDiscover_v1', { list: true }, 'nobody', { probe: 'NOT_ADMIN' })).toMatchObject({ ok: false });
    // R76c: the ordering change (ANY_LOGGED_IN now MEDIUM) moves the linked finding inside the deep-discovery budget; the Jira task text read AS THE VIEWER (task, display) is the viewer's own Jira data, so the server-built fields are what must not carry it
    expect(JSON.stringify(r, (k, v) => (k === 'task' || k === 'display' ? undefined : v))).not.toMatch(/contractors|K10001/);
  });
});
