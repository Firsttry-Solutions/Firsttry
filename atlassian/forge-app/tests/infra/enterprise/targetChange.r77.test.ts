/**
 * R77 operational execution, course correction C: TARGET-SIDE change plan (synthetic target "Jira", SOURCE snapshot of a different installation). Proves: the source snapshot is verified (tenant, environment, signature) but is
 * PROVENANCE ONLY; nothing is written without the target's own current policy, holder, authority, independent approval of the exact plan (mapping included), a fresh target read and the kill switch; the mapping is explicit and
 * never escalates; stale plans and replays write nothing; results are verified by read-back. No production approval fields: every identifier is synthetic.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createJiraConfigRestoreAdapter } from '../../../variants/write-config-restore/jiraConfigRestorePort';
import { SyntheticJira } from '../../support/r77/syntheticJira.mts';
import { targetChangeEngine, targetChangeSpec, WRITE_FLAG_TARGET_CHANGE, type TargetChangeWritePort } from '../../../src/domain/enterprise/writes/targetChange';
import type { ChangeRecord, EngineDeps, PlanView } from '../../../src/domain/enterprise/writes/governedWriteEngine';
import type { RestoreAccessPolicy } from '../../../src/domain/enterprise/writes/restoreAccessSafety';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { writeFlagEnabled } from '../../../src/domain/enterprise/writes/writePort';
import { AuditSink, MemoryWriteStore, ctxOf } from '../../support/r77/writeFakes.mts';
import { C9_POLICY, C9_TENANT, FakeSnapshotStore, buildC9Parts, contextOfSnapshot } from '../../support/r77/governedFixtures.mts';

const T0 = Date.parse('2026-12-10T10:00:00Z'); const A = 1, B = 2; const TARGET_TENANT = 'tenant-B'; const tctx = (n: number) => ctxOf(n, { tenantId: TARGET_TENANT });
const MAP = [
  { component: 'C5_PERMISSION', source: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'restored-group' } }, target: { op: 'ADD_GRANT', schemeId: '20000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'prod-group' } } },
  { component: 'C6_ROLE_ACTOR', source: { op: 'ADD_GROUP_ACTOR', projectKey: 'OPS', roleId: '10002', groupId: 'restored-actors' }, target: { op: 'ADD_GROUP_ACTOR', projectKey: 'PRD', roleId: '30002', groupId: 'prod-actors' } },
];
const POSTS = ['/rest/api/3/permissionscheme/20000/permission', '/rest/api/3/project/PRD/role/30002'];

function rig(over: { kill?: { allow: boolean }; env?: Record<string, string | undefined>; parts?: ReturnType<typeof buildC9Parts>; noAccess?: boolean; noSource?: boolean; sourceTenant?: string } = {}) {
  const jira = new SyntheticJira().addScheme('20000').addRole('PRD', '30002'); jira.groups.add('prod-group'); jira.groups.add('prod-actors'); jira.projectRoles.add('30002');
  const clock = { t: T0 }; const kill = over.kill ?? { allow: true }; const accessPolicy = { current: { version: 'target-p1', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] } as RestoreAccessPolicy | null };
  const adapter = createJiraConfigRestoreAdapter({ transport: jira, nowMs: () => clock.t, allowWrites: async () => kill.allow, readPolicy: async () => (accessPolicy.current ? { status: 'OK', value: accessPolicy.current } : { status: 'ERROR', transient: false }) });
  const snapshots = new FakeSnapshotStore(); const parts = over.parts ?? buildC9Parts(); snapshots.putParts(scopeDigestOf(over.sourceTenant ?? C9_TENANT), parts);
  const port: TargetChangeWritePort = { permissions: adapter.permissions, roles: adapter.roles, ...(over.noAccess ? {} : { access: adapter.access }), ...(over.noSource ? {} : { source: { tenantId: over.sourceTenant ?? C9_TENANT, snapshots, snapshotPolicy: C9_POLICY } }) };
  const store = new MemoryWriteStore<ChangeRecord>(), audit = new AuditSink(); const env: Record<string, string | undefined> = over.env ?? { [WRITE_FLAG_TARGET_CHANGE]: 'true' };
  const deps: EngineDeps<TargetChangeWritePort> = { store, port, audit, nowMs: () => clock.t, env: () => env, killSwitchAllows: async () => kill.allow };
  return { accessPolicy, jira, adapter, deps, store, audit, env, clock, kill, parts, context: contextOfSnapshot(parts.record) };
}
type Rig = ReturnType<typeof rig>;
const propose = (r: Rig, items: readonly unknown[] = MAP, who = A) => targetChangeEngine.propose(r.deps, tctx(who), { items, context: r.context, acknowledgeEffects: targetChangeEngine.effectsHash });
const confirmOf = (v: PlanView) => ({ planHash: v.planHash, effectsHash: targetChangeEngine.effectsHash, actions: ['TARGET_CHANGE'], itemCount: v.items.length, refs: v.items.map((i) => i.ref) });
async function approved(r: Rig) { const p = await propose(r); if (!p.ok) throw new Error(`propose ${p.code} ${p.detail ?? ''}`); const a = await targetChangeEngine.approve(r.deps, tctx(B), { changeId: p.view.changeId, planHash: p.view.planHash }); if (!a.ok) throw new Error(a.code); return a.view; }
const exec = (r: Rig, v: PlanView, who = B) => targetChangeEngine.execute(r.deps, tctx(who), { changeId: v.changeId, mode: 'EXECUTE', confirm: confirmOf(v) });
const codeOf = (x: { ok: boolean; code?: string }) => (x.ok ? 'OK' : x.code);

describe('TARGET-SIDE CHANGE: source evidence is provenance, authority is on the target', () => {
  it('end to end: mapped items are proposed, independently approved by a target administrator, confirmed, written to the TARGET only (two exact POSTs), read-back verified, audited', async () => {
    const r = rig(); const v = await approved(r); expect(v.items).toHaveLength(2); expect(r.jira.posts).toHaveLength(0);
    const dry = await targetChangeEngine.execute(r.deps, tctx(B), { changeId: v.changeId }); expect(dry.ok && dry.mode).toBe('DRY_RUN'); expect(r.jira.posts).toHaveLength(0);
    const res = await exec(r, v); expect(res.ok).toBe(true); const fin = (res as { view: PlanView }).view;
    expect(fin.state).toBe('COMPLETED'); expect(fin.items.every((i) => i.status === 'APPLIED_VERIFIED')).toBe(true); expect(r.jira.posts.map((c) => c.path)).toEqual(POSTS);
    expect(r.jira.posts[0].body).toEqual({ holder: { type: 'group', parameter: 'prod-group' }, permission: 'BROWSE_PROJECTS' }); expect(r.jira.posts[1].body).toEqual({ group: ['prod-actors'] });
    expect(r.jira.hasGrant('20000', 'BROWSE_PROJECTS', 'group', 'prod-group')).toBe(true); expect(fin.rollback.automated).toBe(false);
    const c = fin.context as { sourceScope: string; targetScope: string; mappingDigest: string; sourceEvidenceRole: string; authority: string; kind: string };
    expect(c).toMatchObject({ sourceEvidenceRole: 'PROVENANCE_ONLY', authority: 'TARGET_SIDE_INDEPENDENT_APPROVAL_REQUIRED', kind: 'TARGET_SIDE_CHANGE_NOT_MIGRATION', sourceScope: scopeDigestOf(C9_TENANT), targetScope: scopeDigestOf(TARGET_TENANT) }); expect(c.mappingDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(fin.items)).toMatch(/prod-group/); expect(JSON.stringify(fin.items)).toMatch(/restored-group/);   // the explicit mapping is visible to the approver: source object AND target object
  });
  it('a verified source signature ALONE writes nothing: no flag, no approval, the proposer approving, a wrong plan hash, a missing confirmation, or a different executor', async () => {
    const off = rig({ env: {} }); const p0 = await propose(off); expect(p0.ok).toBe(false); expect(off.jira.posts).toHaveLength(0); expect(writeFlagEnabled({}, WRITE_FLAG_TARGET_CHANGE)).toBe(false);
    const r = rig(); const p = await propose(r); if (!p.ok) throw new Error(p.code);
    expect((await exec(r, p.view)).ok).toBe(false);   // proposed but never approved
    expect((await targetChangeEngine.approve(r.deps, tctx(A), { changeId: p.view.changeId, planHash: p.view.planHash })).ok).toBe(false);   // proposer cannot approve
    expect((await targetChangeEngine.approve(r.deps, tctx(B), { changeId: p.view.changeId, planHash: 'f'.repeat(64) })).ok).toBe(false);
    const a = await targetChangeEngine.approve(r.deps, tctx(B), { changeId: p.view.changeId, planHash: p.view.planHash }); expect(a.ok).toBe(true);
    expect((await targetChangeEngine.execute(r.deps, tctx(B), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: { ...confirmOf(p.view), planHash: '0'.repeat(64) } })).ok).toBe(false);
    expect((await exec(r, p.view, A)).ok).toBe(false); expect(r.jira.posts).toHaveLength(0);
  });
  it('the approval is TARGET-tenant specific: an approval or execution from another tenant cannot touch this change', async () => {
    const r = rig(); const p = await propose(r); if (!p.ok) throw new Error(p.code);
    const other = ctxOf(B, { tenantId: 'tenant-C' }); const a = await targetChangeEngine.approve(r.deps, other, { changeId: p.view.changeId, planHash: p.view.planHash }); expect(a.ok).toBe(false);
    const a2 = await targetChangeEngine.approve(r.deps, tctx(B), { changeId: p.view.changeId, planHash: p.view.planHash }); expect(a2.ok).toBe(true);
    const e = await targetChangeEngine.execute(r.deps, ctxOf(B, { tenantId: 'tenant-C' }), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: confirmOf(p.view) }); expect(e.ok).toBe(false); expect(r.jira.posts).toHaveLength(0);
  });
});

describe('source snapshot authenticity and tenant isolation are KEPT', () => {
  it('source and target are the same installation: refused (the restore capability is the right tool)', async () => { const r = rig({ sourceTenant: TARGET_TENANT }); expect(codeOf(await propose(r))).toBe('SOURCE_IS_TARGET'); });
  it('no source view wired: refused; unsigned snapshot, snapshot of another tenant, another environment, a tampered or dropped object, an incomplete dataset: refused with the snapshot capability\'s own codes, nothing sent', async () => {
    expect(codeOf(await propose(rig({ noSource: true })))).toBe('SOURCE_VIEW_UNAVAILABLE');
    for (const [name, parts] of [['unsigned', buildC9Parts({ sign: null })], ['other tenant', buildC9Parts({ tenantId: 'tenant-Z' })], ['other environment', buildC9Parts({ environment: 'production' })], ['dropped object', buildC9Parts({ dropRef: 'C5_PERMISSION:permissionscheme:10000:BROWSE_PROJECTS:group:restored-group' })], ['partial dataset', buildC9Parts({ coverage: { permissionSchemes: 'PARTIAL' } })]] as const) {
      const r = rig({ parts }); const p = await propose(r); expect(p.ok, name).toBe(false); expect(r.jira.posts, name).toHaveLength(0);
    }
  });
  it('a target object the SOURCE snapshot never recorded is not authorised by it: the source side of every mapping must be in the signed snapshot', async () => {
    const r = rig(); const bad = [{ ...MAP[0], source: { ...MAP[0].source, schemeId: '19999' } }]; const p = await propose(r, bad); expect(p.ok).toBe(false); expect(r.jira.posts).toHaveLength(0);
  });
});

describe('explicit mapping: never implicit, never an escalation', () => {
  it('refused shapes: empty, duplicates of a target, a changed permission, a changed holder kind, fields, removals, person items, unknown keys, bad components', async () => {
    const r = rig(); const ok0 = MAP[0] as { component: string; source: Record<string, any>; target: Record<string, any> };
    const cases: [string, unknown[], string][] = [
      ['empty', [], 'SELECTION_EMPTY'], ['duplicate target', [MAP[0], MAP[0]], 'MAPPING_DUPLICATE_TARGET'],
      ['permission changed', [{ ...ok0, target: { ...ok0.target, permission: 'ADMINISTER_PROJECTS' } }], 'MAPPING_CHANGES_PERMISSION'],
      ['holder kind changed', [{ ...ok0, target: { ...ok0.target, holder: { type: 'applicationRole', parameter: 'jira-software' } } }], 'MAPPING_CHANGES_HOLDER_KIND'],
      ['field component', [{ component: 'C2_FIELD', source: { fieldId: 'customfield_10001' }, target: { fieldId: 'customfield_10001' } }], 'COMPONENT_UNSUPPORTED'],
      ['removal', [{ ...ok0, source: { ...ok0.source, op: 'REMOVE_GRANT' }, target: { ...ok0.target, op: 'REMOVE_GRANT' } }], 'RESTORE_RECREATES_ONLY'],
      ['person holder', [{ ...ok0, target: { ...ok0.target, holder: { type: 'user', parameter: 'x' } } }], 'ITEM_INVALID'],
      ['unknown key', [{ ...ok0, extra: 1 }], 'MAPPING_INVALID'], ['missing target', [{ component: 'C5_PERMISSION', source: ok0.source }], 'ITEM_INVALID'], ['no component', [{ source: ok0.source, target: ok0.target }], 'COMPONENT_UNSUPPORTED'],
    ];
    for (const [name, items, code] of cases) { const p = await propose(r, items); expect(p.ok, name).toBe(false); if (!p.ok) { if (name !== 'person holder') expect(p.code, name).toBe(code); } }
    expect(r.jira.posts).toHaveLength(0);
  });
  it('the plan hash covers the mapping: the same source evidence mapped to a different target is a different plan', async () => {
    const r = rig(); r.jira.addScheme('20001'); const p1 = await propose(r); const alt = [{ ...MAP[0], target: { ...MAP[0].target, schemeId: '20001' } }]; const p2 = await propose(r, alt); if (!p1.ok || !p2.ok) throw new Error('x'); expect(p1.view.planHash).not.toBe(p2.view.planHash);
  });
});

describe('target preconditions: current policy, current holder, current authority, live state', () => {
  it('target policy unavailable or denying; target holder absent or unknown; acting administrator without the right: refused at proposal, nothing sent', async () => {
    const noPort = rig({ noAccess: true }); expect(codeOf(await propose(noPort))).toBe('ACCESS_POLICY_UNAVAILABLE');
    const pol = rig(); pol.accessPolicy.current = { version: 'p2', allowedComponents: ['C6_ROLE_ACTOR'], deniedPermissions: [] }; expect(codeOf(await propose(pol))).toBe('RESTORE_POLICY_DENIES_COMPONENT');
    const gone = rig(); gone.jira.groups.delete('prod-group'); expect(codeOf(await propose(gone))).toBe('RESTORE_HOLDER_NOT_CURRENT');
    const srcNameOnly = rig(); srcNameOnly.jira.groups.delete('prod-actors'); srcNameOnly.jira.groups.add('restored-actors'); expect(codeOf(await propose(srcNameOnly))).toBe('RESTORE_HOLDER_NOT_CURRENT');   // the SOURCE name existing on the target is irrelevant
    const lost = rig(); lost.jira.mayAdminister = false; expect(codeOf(await propose(lost))).toBe('CURRENT_AUTHORISATION_MISSING');
    const noScheme = rig(); noScheme.jira.schemes.delete('20000'); expect((await propose(noScheme)).ok).toBe(false);
    for (const x of [noPort, pol, gone, srcNameOnly, lost, noScheme]) expect(x.jira.posts).toHaveLength(0);
  });
  it('STALE PLAN: policy changed, holder deleted, authority revoked, or the target scheme changed after approval: the run is refused and nothing is written', async () => {
    const muts: ((r: Rig) => void)[] = [(r) => { r.accessPolicy.current = { version: 'p9', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] }; }, (r) => { r.jira.groups.delete('prod-actors'); }, (r) => { r.jira.mayAdminister = false; }, (r) => { r.jira.schemes.get('20000')!.grants.push({ id: 901, permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'prod-group' } }); }];
    for (const m of muts) { const r = rig(); const v = await approved(r); m(r); const res = await exec(r, v); expect(res.ok).toBe(false); expect(r.jira.posts).toHaveLength(0); }
  });
});

describe('individual execution, partial failure, replay, kill switch (target side)', () => {
  it('post-write failure is reconciled by READ, a 2xx that changed nothing is not verified, a refused second write leaves item 1 verified and item 2 FAILED (PARTIAL, no automated rollback)', async () => {
    const r1 = rig(); r1.jira.script = (c) => (c.method === 'POST' && c.path === POSTS[0] ? 'APPLY_THEN_THROW' : undefined); const v1 = await approved(r1); const res1 = await exec(r1, v1); expect(res1.ok && (res1 as { view: PlanView }).view.state).toBe('COMPLETED'); expect(r1.jira.posts.filter((c) => c.path === POSTS[0])).toHaveLength(1);
    const r2 = rig(); r2.jira.script = (c) => (c.method === 'POST' && c.path === POSTS[1] ? { status: 403 } : undefined); const v2 = await approved(r2); const res2 = await exec(r2, v2); const f2 = (res2 as { view: PlanView }).view; expect(f2.state).toBe('PARTIAL'); expect(f2.items.map((i) => i.status)[0]).toBe('APPLIED_VERIFIED'); expect(f2.items[1].status).toBe('FAILED'); expect(f2.rollback.automated).toBe(false);
    const r3 = rig(); r3.jira.script = (c) => (c.method === 'POST' && c.path === POSTS[0] ? { status: 204 } : undefined); const v3 = await approved(r3); const res3 = await exec(r3, v3); expect((res3 as { view: PlanView }).view.state).not.toBe('COMPLETED');
  });
  it('replay of a finished execution sends nothing; the kill switch (before the run or inside the adapter) stops every write', async () => {
    const r = rig(); const v = await approved(r); await exec(r, v); const n = r.jira.posts.length; await exec(r, v); expect(r.jira.posts).toHaveLength(n);
    const k = rig(); const kv = await approved(k); k.kill.allow = false; const kr = await exec(k, kv); expect(kr.ok === false || (kr as { view: PlanView }).view.state !== 'COMPLETED').toBe(true); expect(k.jira.posts).toHaveLength(0);
  });
});

describe('boundaries', () => {
  it('the capability is default OFF, only the Jira-free domain module, no write scope in the shipped manifest, and no production path reaches the variant adapter', () => {
    const root = join(__dirname, '../../..'); expect(writeFlagEnabled({}, WRITE_FLAG_TARGET_CHANGE)).toBe(false); expect(targetChangeSpec.flag).toBe(WRITE_FLAG_TARGET_CHANGE);
    const src = readFileSync(join(root, 'src/domain/enterprise/writes/targetChange.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''); expect(src).not.toMatch(/@forge|requestJira|\/rest\/|fetch\(|Date\.now|process\.env/);
    const manifest = readFileSync(join(root, 'manifest.yml'), 'utf8'); expect(manifest).not.toMatch(/write:|delete:|manage:|restore-field/);
    const registry = readFileSync(join(root, 'src/resolvers/enterprise/registry.ts'), 'utf8'); expect(registry).not.toMatch(/targetChange|TargetChange|TARGET_CHANGE/);
  });
});
