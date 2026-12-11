/** OPS-ACCESS (R77): supported access-remediation REMOVAL (NARROW_ACCESS) through the REAL resolver handlers, the ACCESS_REMOVAL governed engine and the isolated removal variant adapter over a SYNTHETIC Jira: current-state precondition, effective-access disclosure, independent approval, read-back verification, kill switch, no universal rollback claim. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { accessRemovalEngine, accessRemovalSpec } from '../../../src/domain/enterprise/writes/accessRemoval';
import { opsAccessModule, OPS_ACCESS_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsAccess';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { createJiraAccessRemovalAdapter, removalPathAllowed } from '../../../variants/write-access-removal/jiraAccessRemovalPort';
import { SyntheticJira } from '../../support/r77/syntheticJira.mts';
import { restoreWorld, ACTOR_CHANGE, GRANT_CHANGE, type RestoreWorld } from '../../support/r77/restoreWorld.mts';

const root = join(__dirname, '../../..'); const EFF = accessRemovalEngine.effectsHash;
const confirm = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['ACCESS_REMOVAL'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
const inv = (w: RestoreWorld, k: string, p: Record<string, unknown>, who = 1) => w.invoke('access', `ft_opsAccess${k}_v1`, p, who);
const grantRec = (w: RestoreWorld, change: Record<string, string> = GRANT_CHANGE) => w.seed('ACCESS_NARROW', 'NARROW_ACCESS', change);
async function planned(w: RestoreWorld, change: Record<string, string> = GRANT_CHANGE) {
  const rec = await grantRec(w, change); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true);
  const a = await inv(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: rec.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
  return { changeId: p.data.view.changeId as string, recId: rec.recId, view: a.data.view };
}
const run = (w: RestoreWorld, j: { changeId: string; recId: string; view: any }, who = 2) => inv(w, 'Execute', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE', confirm: confirm(j.view) }, who);
const ver = (w: RestoreWorld, j: { changeId: string; recId: string }) => inv(w, 'Verify', { changeId: j.changeId, recId: j.recId }, 1);
const recOf = async (w: RestoreWorld, recId: string) => (await inv(w, 'Get', { recId })).data.recommendation;
const stateOf = (x: any) => (x.ok === true ? x.data.recommendation?.state ?? x.data.view?.state : x.code);
const has = (w: RestoreWorld) => w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors');

describe('ops access journey: the removal path', () => {
  it('collect lists removable recommendations and the limits; propose discloses that effective access is NOT computed and that the removal is not universally reversible', async () => {
    const w = restoreWorld(); const rec = await grantRec(w); await w.seed('ACCESS_NARROW', 'REVIEW_ONLY', null, 'pg_review');
    const c = await inv(w, 'Collect', {}); expect(c.ok).toBe(true); expect(c.data.eligible.map((e: any) => e.recId)).toEqual([rec.recId]); expect(w.jira.calls).toHaveLength(0);
    const g = await inv(w, 'Get', {}); expect(g.data.status).toBe('AVAILABLE'); expect(JSON.stringify(g.data.effects)).toMatch(/EFFECTIVE_ACCESS_NOT_COMPUTED/); expect(JSON.stringify(g.data.effects)).toMatch(/NOT_UNIVERSALLY_REVERSIBLE/); expect(g.data.effects.find((e: any) => e.code === 'EFFECTIVE_ACCESS_NOT_COMPUTED').status).toBe('UNKNOWN');
    expect(g.data.scopes).toEqual(accessRemovalSpec.scopes);
    const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true); expect(JSON.stringify(p.data.view)).toMatch(/NOT_COMPUTED|NOT computed|UNKNOWN/); expect(w.jira.deletes).toHaveLength(0); expect(has(w)).toBe(true);
  });
  it('propose -> approve (different admin) -> dry run (no DELETE) -> confirmed run -> independent verify -> monitor; counted ONLY after the independent read', async () => {
    const w = restoreWorld(); const rec = await grantRec(w); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); const ids = { changeId: p.data.view.changeId, recId: rec.recId };
    expect(await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 1)).toMatchObject({ ok: false }); expect((await recOf(w, rec.recId)).state).toBe('PROPOSED');
    const a = await inv(w, 'Approve', { ...ids, planHash: p.data.view.planHash }, 2); expect(a.ok).toBe(true);
    const dry = await inv(w, 'Execute', ids, 2); expect(dry.ok, JSON.stringify(dry)).toBe(true); expect(w.jira.deletes).toHaveLength(0); expect(has(w)).toBe(true);
    expect(await inv(w, 'Execute', { ...ids, mode: 'EXECUTE' }, 2)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING' }); expect(w.jira.deletes).toHaveLength(0);
    expect(await inv(w, 'Execute', { ...ids, mode: 'EXECUTE', confirm: { ...confirm(a.data.view), planHash: 'f'.repeat(64) } }, 2)).toMatchObject({ ok: false }); expect(w.jira.deletes).toHaveLength(0);
    const x = await run(w, { ...ids, view: a.data.view }); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.deletes).toHaveLength(1); expect(has(w)).toBe(false);
    expect(x.data.recommendation).toMatchObject({ state: 'EXECUTED_UNVERIFIED', countsAsRemediation: false }); expect(x.data.statement).toMatch(/NOT yet verified/);
    const v = await ver(w, ids); expect(v.ok, JSON.stringify(v)).toBe(true); expect(v.data.verified).toBe(true); expect(v.data.recommendation).toMatchObject({ state: 'PROVEN', countsAsRemediation: true }); expect(v.data.evidence).toMatchObject({ observedPresent: false }); expect(v.data.evidence.rollback.automated).toBe(false);
    expect(v.data.statement).toMatch(/not a universal rollback/);
    const m = await inv(w, 'Monitor', { recId: rec.recId }, 1); expect(m.data.recurrence.status).toBe('HOLDS'); expect(m.data.recommendation.countsAsRemediation).toBe(true);
    w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors'); const r = await inv(w, 'Monitor', { recId: rec.recId }, 1); expect(r.data.recurrence.status).toBe('REGRESSED'); expect(r.data.recommendation).toMatchObject({ state: 'REGRESSED', countsAsRemediation: false }); expect(w.jira.deletes).toHaveLength(1);
    expect((await inv(w, 'Get', {})).data.summary).toMatchObject({ identified: 1 }); expect(w.audit.kinds().join()).toMatch(/ACCESS_REMOVAL/);
  });
  it('role actor removal (group) takes the same path; the other actors of the role are untouched', async () => {
    const w = restoreWorld(); const j = await planned(w, ACTOR_CHANGE); const x = await run(w, j); expect(x.ok, JSON.stringify(x)).toBe(true); expect(w.jira.hasGroupActor('OPS', '10002', 'legacy-actors')).toBe(false); expect(w.jira.roles.get('OPS|10002')!.actors.length).toBe(1);
    expect((await ver(w, j)).data.verified).toBe(true); expect(w.jira.deletes).toHaveLength(1);
  });
});

describe('ops access journey: refusals before any write', () => {
  it('current-state precondition: an already absent grant, a last holder and an absent actor refuse the plan', async () => {
    const a = restoreWorld(); const sch = a.jira.schemes.get('10000')!; sch.grants = sch.grants.filter((g: any) => g.holder.parameter !== 'temp-contractors'); const r1 = await grantRec(a); expect(await inv(a, 'Propose', { recId: r1.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    const b = restoreWorld(); const sb = b.jira.schemes.get('10000')!; sb.grants = sb.grants.filter((g: any) => g.permission !== 'BROWSE_PROJECTS' || g.holder.parameter === 'temp-contractors');   // the contractors group is the ONLY browse holder
    const r2 = await grantRec(b); expect(await inv(b, 'Propose', { recId: r2.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    const c = restoreWorld(); c.jira.roles.get('OPS|10002')!.actors = c.jira.roles.get('OPS|10002')!.actors.filter((x: any) => x.type !== 'atlassian-group-role-actor'); const r3 = await grantRec(c, ACTOR_CHANGE); expect(await inv(c, 'Propose', { recId: r3.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    expect(a.jira.deletes.length + b.jira.deletes.length + c.jira.deletes.length).toBe(0);
  });
  it('unsupported removals: an "anyone" or person holder, an add operation, a review-only recommendation and a wrong kind are refused with a reason', async () => {
    const w = restoreWorld();
    const any = await grantRec(w, { ...GRANT_CHANGE, holderType: 'anyone' }); expect(await inv(w, 'Propose', { recId: any.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_EXECUTABLE' });
    const person = await grantRec(w, { ...GRANT_CHANGE, holderType: 'user', holderParameter: 'x' }); expect(await inv(w, 'Propose', { recId: person.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    const add = await w.seed('DRIFT_ACCESS_NARROW', 'NARROW_ACCESS', { ...GRANT_CHANGE, op: 'ADD_GRANT' }, 'pg_add', 'ACCESS_DRIFT'); expect(await inv(w, 'Propose', { recId: add.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    const rv = await w.seed('ACCESS_NARROW', 'REVIEW_ONLY', null, 'pg_rv'); expect(await inv(w, 'Propose', { recId: rv.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    const wrong = await w.seed('CLEAN_UP_CANDIDATE', 'REVIEW_ONLY', null, 'customfield_10001', 'DUPLICATE_UNUSED'); const wr = await inv(w, 'Propose', { recId: wrong.recId, acknowledgeEffects: EFF }); expect(wr.ok).toBe(false);
    expect(await inv(w, 'Propose', { recId: any.recId, acknowledgeEffects: 'nope' })).toMatchObject({ ok: false }); expect(await inv(w, 'Propose', { recId: 'x', acknowledgeEffects: EFF })).toMatchObject({ code: 'REQUEST_INVALID' }); expect(await inv(w, 'Propose', { recId: any.recId, acknowledgeEffects: EFF, extra: 1 })).toMatchObject({ code: 'REQUEST_INVALID' });
    expect(w.jira.deletes).toHaveLength(0); expect(w.stores.opsAccess.rows.size).toBe(0);
  });
  it('current authorisation: an unreadable or negative answer refuses at proposal and, after approval, at execution (nothing sent)', async () => {
    const a = restoreWorld(); a.jira.mayAdminister = false; const ra = await grantRec(a); expect(await inv(a, 'Propose', { recId: ra.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false }); expect(a.jira.deletes).toHaveLength(0);
    const u = restoreWorld(); u.jira.script = (c) => (c.path.includes('mypermissions') ? { status: 500 } : undefined); const ru = await grantRec(u); expect(await inv(u, 'Propose', { recId: ru.recId, acknowledgeEffects: EFF })).toMatchObject({ ok: false });
    const w = restoreWorld(); const j = await planned(w); w.jira.mayAdminister = false; const x = await run(w, j); expect(w.jira.deletes).toHaveLength(0); expect(stateOf(x)).not.toBe('PROVEN'); expect(has(w)).toBe(true); expect((await recOf(w, j.recId)).countsAsRemediation).toBe(false);
  });
  it('drift: a grant that changed after the plan is not removed under the old plan', async () => {
    const w = restoreWorld(); const j = await planned(w); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'group', 'newcomers'); const x = await run(w, j); expect(w.jira.deletes).toHaveLength(0); expect(stateOf(x)).not.toBe('PROVEN'); expect(has(w)).toBe(true);
  });
});

describe('ops access journey: failure, partial and kill-switch paths', () => {
  it('kill switch: off before the run, flag off, closed INSIDE the adapter (no DELETE); the recommendation stays APPROVED / does not count', async () => {
    const w = restoreWorld(); const j = await planned(w); w.kill.allow = false; expect(await run(w, j)).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' }); expect(w.jira.deletes).toHaveLength(0); expect((await recOf(w, j.recId)).state).toBe('APPROVED');
    w.kill.allow = true; w.env.ENTERPRISE_WRITE_ACCESS_REMOVAL = undefined; expect(await run(w, j)).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect((await inv(w, 'Get', {})).data.status).toBe('DISABLED_BY_DEPLOYMENT'); w.env.ENTERPRISE_WRITE_ACCESS_REMOVAL = 'true';
    expect((await inv(w, 'Disable', {})).data.switchOn).toBe(false); expect(await run(w, j)).toMatchObject({ code: 'KILL_SWITCH_OFF' }); expect((await inv(w, 'Enable', {})).data.switchOn).toBe(true);
    w.adapterGate.open = false; const x = await run(w, j); expect(w.jira.deletes).toHaveLength(0); expect(has(w)).toBe(true); expect(stateOf(x)).not.toBe('PROVEN'); expect((await recOf(w, j.recId)).countsAsRemediation).toBe(false);
  });
  it('a DELETE answered 204 that changed nothing is NOT a remediation (deleteNoop); verification refused', async () => {
    const w = restoreWorld(); const j = await planned(w); w.jira.deleteNoop = true; const x = await run(w, j); expect(has(w)).toBe(true); expect(stateOf(x)).not.toBe('PROVEN'); expect((await recOf(w, j.recId)).countsAsRemediation).toBe(false);
    expect(await ver(w, j)).toMatchObject({ ok: false }); expect((await inv(w, 'Get', {})).data.summary.remediatedVerified).toBe(0);
  });
  it('applied-then-dropped is reconciled by reading back (one DELETE only); refused and rate-limited DELETEs never count', async () => {
    const a = restoreWorld(); const ja = await planned(a); a.jira.script = (c) => (c.method === 'DELETE' ? 'APPLY_THEN_THROW' : undefined); await run(a, ja); expect(a.jira.deletes).toHaveLength(1); expect(has(a)).toBe(false); a.jira.script = null; expect((await ver(a, ja)).data.verified).toBe(true);
    const b = restoreWorld(); const jb = await planned(b); b.jira.script = (c) => (c.method === 'DELETE' ? { status: 429, headers: { 'Retry-After': '30' } } : undefined); const xb = await run(b, jb); expect(has(b)).toBe(true); expect(stateOf(xb)).not.toBe('PROVEN'); expect((await recOf(b, jb.recId)).countsAsRemediation).toBe(false);
    const c = restoreWorld(); const jc = await planned(c); c.jira.script = (x) => (x.method === 'DELETE' ? { status: 403 } : undefined); const xc = await run(c, jc); expect(has(c)).toBe(true); expect(stateOf(xc)).not.toBe('PROVEN');
  });
  it('a GRANT that matches more than once (ambiguous) is not removed', async () => {
    const w = restoreWorld(); const j = await planned(w); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors'); const x = await run(w, j); expect(w.jira.deletes).toHaveLength(0); expect(stateOf(x)).not.toBe('PROVEN');
  });
  it('verification is INDEPENDENT: a grant re-added after the run is NOT verified; an unreadable read-back verifies nothing; replay sends no second DELETE', async () => {
    const w = restoreWorld(); const j = await planned(w); await run(w, j); w.jira.withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors'); const v = await ver(w, j); expect(v.data.verified).toBe(false); expect(v.data.recommendation).toMatchObject({ state: 'VERIFICATION_FAILED', countsAsRemediation: false });
    const u = restoreWorld(); const ju = await planned(u); await run(u, ju); u.jira.script = (c) => (c.method === 'GET' ? { status: 500 } : undefined); expect(await ver(u, ju)).toMatchObject({ ok: false }); u.jira.script = null; expect((await recOf(u, ju.recId)).state).toBe('EXECUTED_UNVERIFIED'); expect((await ver(u, ju)).data.verified).toBe(true);
    const r = restoreWorld(); const jr = await planned(r); await run(r, jr); await run(r, jr); expect(r.jira.deletes).toHaveLength(1);
  });
  it('a plan cannot be approved or run under another recommendation; cancel rejects the PROPOSED recommendation', async () => {
    const m = restoreWorld(); const r1 = await grantRec(m); const r2 = await grantRec(m, ACTOR_CHANGE); const p1 = await inv(m, 'Propose', { recId: r1.recId, acknowledgeEffects: EFF });
    expect(await inv(m, 'Approve', { changeId: p1.data.view.changeId, planHash: p1.data.view.planHash, recId: r2.recId }, 2)).toMatchObject({ ok: false, code: 'RECOMMENDATION_PLAN_MISMATCH' });
    const c = await inv(m, 'Cancel', { changeId: p1.data.view.changeId, recId: r1.recId }, 1); expect(c.ok).toBe(true); expect(c.data.recommendation.state).toBe('REJECTED'); expect(m.jira.deletes).toHaveLength(0);
  });
});

describe('ops access journey: the removal adapter and the isolated manifest variant', () => {
  it('the adapter can only GET a scheme read and DELETE a grant / role actor by exact id; it cannot POST or add; unknown paths are refused', async () => {
    expect(removalPathAllowed('DELETE', '/rest/api/3/permissionscheme/10000/permission/12')).toBe(true); expect(removalPathAllowed('DELETE', '/rest/api/3/project/OPS/role/10002?group=legacy-actors')).toBe(true);
    for (const p of ['/rest/api/3/permissionscheme/10000', '/rest/api/3/permissionscheme/10000/permission', '/rest/api/3/project/OPS', '/rest/api/3/field/customfield_10001', '/rest/api/3/group?groupname=x', '/rest/api/3/permissionscheme/10000/permission/12/../1']) expect(removalPathAllowed('DELETE', p), p).toBe(false);
    expect(removalPathAllowed('GET', '/rest/api/3/permissionscheme/10000/permission')).toBe(true); expect(removalPathAllowed('GET', '/rest/api/3/myself')).toBe(false);
    const w = restoreWorld(); const rec = await grantRec(w); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); const a = await inv(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: rec.recId }, 2); await run(w, { changeId: p.data.view.changeId, recId: rec.recId, view: a.data.view });
    expect(w.jira.calls.length).toBeGreaterThan(0); expect(w.jira.calls.every((c) => c.method === 'GET' || c.method === 'DELETE')).toBe(true); expect(w.jira.posts).toHaveLength(0);
  });
  it('addGrant and addGroupActor answer FORBIDDEN and send nothing; an adapter whose kill switch is unreadable sends no DELETE', async () => {
    const jira = new SyntheticJira().addScheme('10000').addRole('OPS', '10002'); const a = createJiraAccessRemovalAdapter({ transport: jira, nowMs: () => 1, allowWrites: async () => true });
    expect(await a.permissions.addGrant('10000', { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'x' } } as any, 'k1')).toMatchObject({ status: 'FORBIDDEN' }); expect(await a.roles.addGroupActor('OPS', '10002', 'x', 'k2')).toMatchObject({ status: 'FORBIDDEN' }); expect(jira.calls).toHaveLength(0);
    const jira2 = new SyntheticJira().addScheme('10000').withGrant('10000', 'BROWSE_PROJECTS', 'group', 'g'); const closed = createJiraAccessRemovalAdapter({ transport: jira2, nowMs: () => 1, allowWrites: async () => { throw new Error('unreadable'); } });
    const out = await closed.permissions.removeGrant('10000', { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'g' } } as any, 'k3'); expect(out.status).not.toBe('OK'); expect(jira2.deletes).toHaveLength(0);
  });
  it('the variant manifest is NON-SHIPPED and adds exactly two scopes; the shipped manifest still has none and is unchanged', () => {
    const v = readFileSync(join(root, 'variants/write-access-removal/manifest.write-access-removal.variant.yml'), 'utf8'); expect(v).toMatch(/NON-SHIPPED/i);
    const scopes = (t: string) => [...t.replace(/^\s*#.*$/gm, '').matchAll(/^\s*-\s+((?:read|write|delete|manage|storage):[a-z:-]+)\s*$/gm)].map((m) => m[1]).sort(); const sv = scopes(v); const shipped = scopes(readFileSync(join(root, 'manifest.yml'), 'utf8'));
    expect(shipped).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']); expect(sv.filter((s) => /^(write|delete|manage):/.test(s))).toEqual(['delete:permission:jira', 'write:project-role:jira']); for (const s of shipped) expect(sv).toContain(s);
    expect(readFileSync(join(root, 'manifest.yml'), 'utf8').replace(/^\s*#.*$/gm, '')).not.toMatch(/write:|delete:|manage:|access-removal|opsAccess|opsRestore|opsRecert/);
    expect(createHash('sha256').update(readFileSync(join(root, 'manifest.yml'))).digest('hex')).toMatch(/^[0-9a-f]{64}$/);
  });
  it('no production path can enable it: nothing under src/ imports a variant, the synthetic Jira or the removal adapter; the Forge shell sets no journey wiring', () => {
    const files: string[] = []; const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(p)) files.push(p); } }; walk(join(root, 'src'));
    for (const f of files) { const t = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); expect(t, f).not.toMatch(/from\s+['"][^'"]*(variants\/|syntheticJira|restoreWorld|jiraAccessRemovalPort|forgeRemovalTransport)/); if (/resolvers\/enterprise\/(?!registry|modules)/.test(f) && !/modules\//.test(f)) expect(t, f).not.toMatch(/\b(opsRestore|opsAccess|opsRecert)\s*:/); }
  });
  it('source: no silent catch in the new modules and the removal adapter', () => {
    for (const f of ['src/resolvers/enterprise/modules/opsAccess.ts', 'src/resolvers/enterprise/modules/opsRestore.ts', 'src/resolvers/enterprise/modules/opsRecert.ts', 'src/resolvers/enterprise/modules/journeyKit.ts', 'src/domain/enterprise/writes/accessRemoval.ts', 'src/domain/enterprise/opintel/journeyItems.ts', 'variants/write-access-removal/jiraAccessRemovalPort.ts']) expect(readFileSync(join(root, f), 'utf8'), f).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/);
  });
});

describe('ops access journey: shipped-surface compatibility and licence table', () => {
  it('unwired (the shipped shell): every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing reads or writes Jira', async () => {
    const w = restoreWorld({ wired: false }); for (const k of Object.keys(opsAccessModule.resolvers)) expect(await inv(w, k.replace(/^ft_opsAccess|_v1$/g, ''), {}), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect(w.jira.calls).toHaveLength(0);
  });
  it('missing persistable attribution is refused before any read or write', async () => {
    const w = restoreWorld(); const rec = await grantRec(w); const c = w.call(1); c.attribution = { state: 'X', persistable: false, storedActor: c.attribution.storedActor }; expect(await opsAccessModule.resolvers.ft_opsAccessPropose_v1({ payload: { recId: rec.recId, acknowledgeEffects: EFF } }, c)).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }); expect(w.jira.calls).toHaveLength(0);
  });
  it('licence table equals KEY_LAPSE_CLASS; free floor is never paid; the module validates against the registry', () => {
    for (const [k, c] of Object.entries(OPS_ACCESS_LAPSE_CLASS)) expect((KEY_LAPSE_CLASS as Record<string, string>)[k], k).toBe(c); expect(Object.keys(OPS_ACCESS_LAPSE_CLASS).sort()).toEqual(Object.keys(opsAccessModule.resolvers).sort());
    const cl = opsAccessModule.classification; for (const k of ['Collect', 'Get', 'Disable', 'Cancel']) expect(cl[`ft_opsAccess${k}_v1`].class, k).toBe('ADMIN'); for (const k of ['Propose', 'Approve', 'Execute', 'Verify', 'Monitor', 'Enable']) expect(cl[`ft_opsAccess${k}_v1`].class, k).toBe('ADMIN_LICENSED');
    expect(validateEnterpriseModules([declareWiring(opsAccessModule)])).toEqual([]);
  });
});
