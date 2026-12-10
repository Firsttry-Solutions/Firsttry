import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ctxOf, MemoryWriteStore, AuditSink } from '../../../support/r77/writeFakes.mts';
import { FIXTURES, C9_CONTEXT, buildC9Snapshot, buildC9Parts, contextOfSnapshot } from '../../../support/r77/governedFixtures.mts';
import { approved, makeRig, planned, run } from '../../../support/r77/governedHarness.mts';
import { permissionSchemeEngine, ADMIN_CLASS_PERMISSIONS, type PermissionSchemeWritePort, type SchemeView } from '../../../../src/domain/enterprise/writes/permissionScheme';
import { projectRoleEngine, type ProjectRoleWritePort } from '../../../../src/domain/enterprise/writes/projectRoleActors';
import { workflowScreenEngine, type WorkflowScreenWritePort } from '../../../../src/domain/enterprise/writes/workflowScreen';
import { filterDashboardEngine, type FilterDashboardWritePort } from '../../../../src/domain/enterprise/writes/filterDashboardShares';
import { configRestoreEngine, configRestoreSpec, RESTORE_COMPONENTS } from '../../../../src/domain/enterprise/writes/configRestore';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import type { EngineDeps, ChangeRecord } from '../../../../src/domain/enterprise/writes/governedWriteEngine';

const A = 1, B = 2, C = 3;
const ok = <T,>(value: T) => ({ status: 'OK' as const, value });
function depsFor<P>(port: P, flag: string, over: { store?: MemoryWriteStore<ChangeRecord> } = {}): EngineDeps<P> & { audit: AuditSink } {
  const audit = new AuditSink(); return { store: over.store ?? new MemoryWriteStore<ChangeRecord>(), port, audit, nowMs: () => Date.parse('2026-12-10T10:00:00Z'), env: () => ({ [flag]: 'true' }), killSwitchAllows: async () => true };
}
const ack = (e: { effectsHash: string }) => e.effectsHash;
const scheme = (over: Partial<SchemeView> = {}): SchemeView => ({ exists: true, name: 'Default', grantPresent: false, holdersForPermission: 3, personHoldersForPermission: 0, grantsDigest: 'g0', ...over });
const permPort = (v: SchemeView): PermissionSchemeWritePort => ({ readScheme: async () => ok(v), addGrant: async () => ok(null), removeGrant: async () => ok(null) });
const holder = { type: 'group', parameter: 'dev-team' };
const grant = (op: string, over: Record<string, unknown> = {}) => ({ op, schemeId: '10000', permission: 'BROWSE_PROJECTS', holder, ...over });

describe('C5 permission scheme: capability-specific refusals', () => {
  const E = permissionSchemeEngine;
  const propose = (items: unknown[], v: SchemeView = scheme()) => { const d = depsFor(permPort(v), 'ENTERPRISE_WRITE_PERMISSION_SCHEME'); return E.propose(d, ctxOf(A), { items, acknowledgeEffects: ack(E) }); };
  it('refuses person holders, non-configuration holder types, malformed ids and extra fields (nothing is read)', async () => {
    expect(await propose([grant('ADD_GRANT', { holder: { type: 'user', parameter: 'x' } })])).toMatchObject({ code: 'PERSON_HOLDER_REFUSED' });
    expect(await propose([grant('ADD_GRANT', { holder: { type: 'anyone' } })])).toMatchObject({ code: 'HOLDER_TYPE_REFUSED' });
    expect(await propose([grant('ADD_GRANT', { holder: { type: 'group', parameter: 'a@b.com' } })])).toMatchObject({ code: 'HOLDER_INVALID' });
    expect(await propose([grant('ADD_GRANT', { schemeId: 'abc' })])).toMatchObject({ code: 'SCHEME_ID_INVALID' });
    expect(await propose([grant('ADD_GRANT', { permission: 'browse' })])).toMatchObject({ code: 'PERMISSION_INVALID' });
    expect(await propose([grant('RENAME_SCHEME')])).toMatchObject({ code: 'OP_UNSUPPORTED' });
    expect(await propose([{ ...grant('ADD_GRANT'), extra: 1 }])).toMatchObject({ code: 'ITEM_INVALID' });
  });
  it('NEGATIVE CONTROL privilege escalation: adding an administrator-class permission is refused for every such key', async () => {
    for (const p of ADMIN_CLASS_PERMISSIONS) expect(await propose([grant('ADD_GRANT', { permission: p })])).toMatchObject({ code: 'PRIVILEGE_ESCALATION_REFUSED' });
    expect((await propose([grant('ADD_GRANT')])).ok).toBe(true);
  });
  it('NEGATIVE CONTROL lock-out guard: removing the last holder of a permission is refused; absent grant and already-present grant are refused', async () => {
    expect(await propose([grant('REMOVE_GRANT')], scheme({ grantPresent: true, holdersForPermission: 1 }))).toMatchObject({ code: 'LAST_HOLDER_REFUSED' });
    expect(await propose([grant('REMOVE_GRANT')], scheme({ grantPresent: false }))).toMatchObject({ code: 'GRANT_NOT_PRESENT' });
    expect(await propose([grant('ADD_GRANT')], scheme({ grantPresent: true }))).toMatchObject({ code: 'ALREADY_APPLIED' });
    expect((await propose([grant('REMOVE_GRANT')], scheme({ grantPresent: true, holdersForPermission: 2 }))).ok).toBe(true);
  });
  it('the exact inverse is derived from the plan (add <-> remove) and names the scope that is NOT in the manifest', async () => {
    const st = { present: true }; const port: PermissionSchemeWritePort = { readScheme: async () => ok(scheme({ grantPresent: st.present, holdersForPermission: 3 })), addGrant: async () => { st.present = true; return ok(null); }, removeGrant: async () => { st.present = false; return ok(null); } };
    const d = depsFor(port, 'ENTERPRISE_WRITE_PERMISSION_SCHEME'); const p = await E.propose(d, ctxOf(A), { items: [grant('REMOVE_GRANT')], acknowledgeEffects: ack(E) }); if (!p.ok) throw new Error(p.code);
    await E.approve(d, ctxOf(B), { changeId: p.view.changeId, planHash: p.view.planHash });
    const res = await E.execute(d, ctxOf(B), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: { planHash: p.view.planHash, effectsHash: ack(E), actions: ['PERMISSION_SCHEME'], itemCount: 1, refs: p.view.items.map((i) => i.ref) } });
    expect(res.ok && res.mode === 'EXECUTE' && res.view.rollback.steps[0]).toMatchObject({ operation: 'ADD_GRANT', requiresScope: 'write:permission:jira' }); expect(st.present).toBe(false);
  });
  it('the port exposes reads plus exactly two writes and no scheme create/rename/delete', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/permissionScheme.ts'), 'utf8'); const iface = src.slice(src.indexOf('export interface PermissionSchemeWritePort'), src.indexOf('}', src.indexOf('export interface PermissionSchemeWritePort')));
    expect([...iface.matchAll(/^\s+(\w+)\(/gm)].map((m) => m[1])).toEqual(['readScheme', 'addGrant', 'removeGrant']);
  });
});

describe('C6 project role actors: capability-specific refusals', () => {
  const E = projectRoleEngine; const item = (op: string, over: Record<string, unknown> = {}) => ({ op, projectKey: 'OPS', roleId: '10002', groupId: 'dev', ...over });
  const port = (groupActorPresent: boolean, groupActorCount: number, personActorCount: number): ProjectRoleWritePort => ({ readRole: async () => ok({ exists: true, name: 'Developers', groupActorPresent, groupActorCount, personActorCount, actorsDigest: 'a0' }), addGroupActor: async () => ok(null), removeGroupActor: async () => ok(null) });
  const propose = (items: unknown[], p: ProjectRoleWritePort) => E.propose(depsFor(p, 'ENTERPRISE_WRITE_PROJECT_ROLE_ACTORS'), ctxOf(A), { items, acknowledgeEffects: ack(E) });
  it('person actors are refused in every spelling and never stored; malformed keys refused', async () => {
    for (const k of ['accountId', 'user', 'userId', 'email', 'users']) expect(await propose([item('ADD_GROUP_ACTOR', { [k]: 'x' })], port(false, 2, 0))).toMatchObject({ code: 'PERSON_ACTOR_REFUSED' });
    expect(await propose([item('ADD_GROUP_ACTOR', { groupId: 'a@b.com' })], port(false, 2, 0))).toMatchObject({ code: 'GROUP_INVALID' });
    expect(await propose([item('ADD_GROUP_ACTOR', { projectKey: 'ops' })], port(false, 2, 0))).toMatchObject({ code: 'PROJECT_KEY_INVALID' });
    expect(await propose([item('REPLACE_ALL')], port(false, 2, 0))).toMatchObject({ code: 'OP_UNSUPPORTED' });
  });
  it('NEGATIVE CONTROL last actor: removing the only actor (person actors counted as numbers) is refused; absent and already-present are refused', async () => {
    expect(await propose([item('REMOVE_GROUP_ACTOR')], port(true, 1, 0))).toMatchObject({ code: 'LAST_ACTOR_REFUSED' });
    expect((await propose([item('REMOVE_GROUP_ACTOR')], port(true, 1, 3))).ok).toBe(true);
    expect(await propose([item('REMOVE_GROUP_ACTOR')], port(false, 2, 0))).toMatchObject({ code: 'ACTOR_NOT_PRESENT' });
    expect(await propose([item('ADD_GROUP_ACTOR')], port(true, 2, 0))).toMatchObject({ code: 'ALREADY_APPLIED' });
  });
});

describe('C7 workflow and screen: capability-specific refusals', () => {
  const E = workflowScreenEngine;
  const port = (m: { activeProjectCount?: number; workflowExists?: boolean; mapped?: string | null; nameTaken?: boolean } = {}): WorkflowScreenWritePort => ({ readScreens: async () => ok({ nameTaken: m.nameTaken ?? false, screenCount: 3 }), createScreen: async () => ok(null),
    readSchemeMapping: async () => ok({ exists: true, name: 'S', activeProjectCount: m.activeProjectCount ?? 0, mappedWorkflow: m.mapped ?? 'Old', workflowExists: m.workflowExists ?? true, schemeDigest: 's0' }), setSchemeMapping: async () => ok(null) });
  const propose = (items: unknown[], p: WorkflowScreenWritePort) => E.propose(depsFor(p, 'ENTERPRISE_WRITE_WORKFLOW_SCREEN'), ctxOf(A), { items, acknowledgeEffects: ack(E) });
  const map = { kind: 'WORKFLOW_SCHEME_MAPPING', schemeId: '1', issueTypeId: '2', workflow: 'WF New' };
  it('NEGATIVE CONTROL a workflow scheme used by any project is refused (draft/publish not modelled); unknown workflow and no-op refused', async () => {
    expect(await propose([map], port({ activeProjectCount: 1 }))).toMatchObject({ code: 'SCHEME_IN_USE_REFUSED' });
    expect(await propose([map], port({ workflowExists: false }))).toMatchObject({ code: 'WORKFLOW_NOT_FOUND' });
    expect(await propose([map], port({ mapped: 'WF New' }))).toMatchObject({ code: 'ALREADY_APPLIED' });
    expect((await propose([map], port())).ok).toBe(true);
  });
  it('screen name taken is refused; no workflow create/edit and no screen delete is expressible; invalid names refused', async () => {
    expect(await propose([{ kind: 'SCREEN_CREATE', name: 'S1' }], port({ nameTaken: true }))).toMatchObject({ code: 'ALREADY_APPLIED' });
    expect(await propose([{ kind: 'WORKFLOW_CREATE', name: 'x' }], port())).toMatchObject({ code: 'OP_UNSUPPORTED' });
    expect(await propose([{ kind: 'SCREEN_CREATE', name: 'bad<name>' }], port())).toMatchObject({ code: 'SCREEN_NAME_INVALID' });
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/workflowScreen.ts'), 'utf8'); const iface = src.slice(src.indexOf('export interface WorkflowScreenWritePort'), src.indexOf('}', src.indexOf('export interface WorkflowScreenWritePort')));
    expect([...iface.matchAll(/^\s+(\w+)\(/gm)].map((m) => m[1])).toEqual(['readScreens', 'createScreen', 'readSchemeMapping', 'setSchemeMapping']);
  });
  it('rollback is honest: no inverse for any item, all listed as not reversible, never automated', async () => {
    const fx = FIXTURES[2]; const { r, view } = await approved(fx); expect(view.rollback.steps).toHaveLength(0); const fin = (await run(fx, r, view)) as any; expect(fin.view.rollback.notReversible).toEqual([3, 2, 1]); expect(fin.view.rollback.automated).toBe(false); expect(fin.view.disclosure.notABackup).toMatch(/No automated reversal/);
  });
});

describe('C8 filter and dashboard shares: capability-specific refusals', () => {
  const E = filterDashboardEngine; const port = (sharePresent: boolean): FilterDashboardWritePort => ({ readShares: async () => ok({ exists: true, name: 'F', sharePresent, shareCount: 2, sharesDigest: 'x' }), removeShare: async () => ok(null) });
  const item = (over: Record<string, unknown> = {}) => ({ op: 'REMOVE_SHARE', kind: 'FILTER', objectId: '1', share: { type: 'global' }, ...over });
  const propose = (items: unknown[], p = port(true)) => E.propose(depsFor(p, 'ENTERPRISE_WRITE_FILTER_DASHBOARD'), ctxOf(A), { items, acknowledgeEffects: ack(E) });
  it('NEGATIVE CONTROL owner change is refused in every spelling (person data, privacy decision pending); widening a share is not expressible', async () => {
    expect(await propose([{ op: 'CHANGE_OWNER', kind: 'FILTER', objectId: '1' }])).toMatchObject({ code: 'OWNER_CHANGE_BLOCKED' });
    for (const k of ['owner', 'ownerAccountId', 'accountId', 'newOwner']) expect(await propose([item({ [k]: 'x' })])).toMatchObject({ code: 'OWNER_CHANGE_BLOCKED' });
    expect(await propose([item({ op: 'ADD_SHARE' })])).toMatchObject({ code: 'OP_UNSUPPORTED' });
    expect(await propose([item({ share: { type: 'user', parameter: 'x' } })])).toMatchObject({ code: 'SHARE_TYPE_REFUSED' });
    expect(await propose([item({ share: { type: 'group' } })])).toMatchObject({ code: 'SHARE_INVALID' });
    expect(await propose([item({ share: { type: 'global', parameter: 'x' } })])).toMatchObject({ code: 'SHARE_INVALID' });
  });
  it('a share that is not present is refused; the inverse re-adds exactly the recorded share', async () => {
    expect(await propose([item()], port(false))).toMatchObject({ code: 'SHARE_NOT_PRESENT' });
    const fx = FIXTURES[3]; const { r, view } = await approved(fx); const fin = (await run(fx, r, view)) as any; expect(fin.view.rollback.steps.map((s: any) => s.operation)).toEqual(['ADD_SHARE', 'ADD_SHARE', 'ADD_SHARE']); expect(fin.view.rollback.steps[0].requiresScope).toBe('write:dashboard:jira');
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/filterDashboardShares.ts'), 'utf8'); const iface = src.slice(src.indexOf('export interface FilterDashboardWritePort'), src.indexOf('}', src.indexOf('export interface FilterDashboardWritePort')));
    expect([...iface.matchAll(/^\s+(\w+)\(/gm)].map((m) => m[1])).toEqual(['readShares', 'removeShare']);
  });
});

describe('C9 configuration restore: composition of C2, C5 and C6 with honest re-creation semantics', () => {
  const fx = FIXTURES[4]; const E = configRestoreEngine;
  const base = (items: unknown[], context: unknown = C9_CONTEXT) => { const r = makeRig(fx); return E.propose(r.deps, ctxOf(A), { items, context, acknowledgeEffects: E.effectsHash }); };
  it('NEGATIVE CONTROL a snapshot reference is required and well-formed; it is VERIFIED against the store (see snapshotProvenance.r77.test.ts); the plan says it is a re-creation, not a rollback', async () => {
    expect(await E.propose(makeRig(fx).deps, ctxOf(A), { items: fx.items, acknowledgeEffects: E.effectsHash })).toMatchObject({ code: 'SNAPSHOT_REFERENCE_REQUIRED' });   // no context at all
    for (const bad of [null, 'snap', { ...C9_CONTEXT, extra: 1 }]) expect(await base(fx.items as unknown[], bad)).toMatchObject({ code: 'SNAPSHOT_REFERENCE_REQUIRED' });
    for (const bad of [{}, { snapshotId: 'snap_0123456789abcdef' }]) expect(await base(fx.items as unknown[], bad)).toMatchObject({ code: 'SNAPSHOT_REFERENCE_INVALID' });
    expect(await base(fx.items as unknown[], { snapshotId: 'x', snapshotDigest: 'a'.repeat(64) })).toMatchObject({ code: 'SNAPSHOT_REFERENCE_INVALID' }); expect(await base(fx.items as unknown[], { snapshotId: C9_CONTEXT.snapshotId, snapshotDigest: 'A'.repeat(64) })).toMatchObject({ code: 'SNAPSHOT_REFERENCE_INVALID' });
    const p = await base(fx.items as unknown[]); expect(p.ok && p.view.context).toMatchObject({ ...C9_CONTEXT, digestVerifiedAgainstStore: true, kind: 'RECREATION_NOT_ROLLBACK', snapshot: { collectedAtUtc: '2026-12-10T06:00:00Z', provenance: 'SIGNED_TRUSTED', signature: 'VALID_TRUSTED_KEY', environment: 'staging', objectsMatched: 3 } });
    expect(p.ok && p.view.effects.map((e) => e.code)).toEqual(expect.arrayContaining(['RE_CREATION_NOT_ROLLBACK', 'SNAPSHOT_PROVENANCE_VERIFIED', 'SNAPSHOT_ORIGIN', 'C5_ACCESS_CHANGE', 'C6_ACCESS_CHANGE']));
  });
  it('the snapshot reference is part of the hash-bound plan: a different (valid) snapshot is a different plan, and a digest that is not the stored one is refused', async () => {
    const r = makeRig(fx); const otherParts = buildC9Parts({ snapshotId: 'snap_fedcba9876543210', collectedAtUtc: '2026-12-10T07:00:00Z' }); const other = otherParts.record; r.world.snapshots!.putParts(scopeDigestOf('tenant-A'), otherParts);
    const a = await E.propose(r.deps, ctxOf(A), { items: fx.items, context: C9_CONTEXT, acknowledgeEffects: E.effectsHash }); const b = await E.propose(r.deps, ctxOf(A), { items: fx.items, context: contextOfSnapshot(other), acknowledgeEffects: E.effectsHash });
    expect(a.ok && b.ok && a.view.planHash !== b.view.planHash).toBe(true);
    expect(await base(fx.items as unknown[], { ...C9_CONTEXT, snapshotDigest: 'b'.repeat(64) })).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH' });
  });
  it('components other than C2/C5/C6 and any removing operation are refused (a restore only re-creates)', async () => {
    expect(RESTORE_COMPONENTS).toEqual(['C2_FIELD', 'C5_PERMISSION', 'C6_ROLE_ACTOR']);
    expect(await base([{ component: 'C7_WORKFLOW', item: {} }])).toMatchObject({ code: 'COMPONENT_UNSUPPORTED' }); expect(await base([{ component: 'C8_SHARE', item: {} }])).toMatchObject({ code: 'COMPONENT_UNSUPPORTED' });
    expect(await base([{ component: 'C5_PERMISSION', item: { op: 'REMOVE_GRANT', schemeId: '1', permission: 'BROWSE_PROJECTS', holder } }])).toMatchObject({ code: 'RESTORE_RECREATES_ONLY' });
    expect(await base([{ component: 'C6_ROLE_ACTOR', item: { op: 'REMOVE_GROUP_ACTOR', projectKey: 'OPS', roleId: '1', groupId: 'g' } }])).toMatchObject({ code: 'RESTORE_RECREATES_ONLY' });
    expect(await base([{ component: 'C2_FIELD', item: { fieldId: 'notafield' } }])).toMatchObject({ code: 'FIELD_ID_INVALID' });
    const esc = [{ component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '1', permission: 'ADMINISTER_PROJECTS', holder } }]; const escParts = buildC9Parts({ items: esc }); const snap = escParts.record; const re = makeRig(fx); re.world.snapshots!.putParts(scopeDigestOf('tenant-A'), escParts);
    expect(await E.propose(re.deps, ctxOf(A), { items: esc, context: contextOfSnapshot(snap), acknowledgeEffects: E.effectsHash })).toMatchObject({ code: 'PRIVILEGE_ESCALATION_REFUSED' });   // a recorded snapshot does not bypass the component's own guards
    expect(await base([{ component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '1', permission: 'BROWSE_PROJECTS', holder: { type: 'user', parameter: 'x' } } }])).toMatchObject({ code: 'PERSON_HOLDER_REFUSED' });
  });
  it('a field that is not trashed cannot be restored (C2 precondition reused); the rollback of a restored field is the C3 trash, scope named but not held', async () => {
    const r = makeRig(fx); r.world.setApplied(0, true); expect(await E.propose(r.deps, ctxOf(A), { items: fx.items, context: C9_CONTEXT, acknowledgeEffects: E.effectsHash })).toMatchObject({ code: 'FIELD_NOT_TRASHED' });
    const { r: r2, view } = await approved(fx); const fin = (await run(fx, r2, view)) as any; const steps = fin.view.rollback.steps; expect(steps.map((s: any) => s.operation)).toEqual(['REMOVE_GROUP_ACTOR', 'REMOVE_GRANT', 'TRASH_FIELD']); expect(steps[2].requiresScope).toMatch(/delete:field:jira/);
    expect(configRestoreSpec.scopes.status).toBe('BLOCKED_BY_PERMISSION_DECISION'); expect(configRestoreSpec.scopes.write).toEqual(expect.arrayContaining(['write:field:jira', 'write:permission:jira', 'write:project-role:jira']));
  });
});

describe('defence in depth: a store that ignores the tenant scope still cannot leak another installation\'s change', () => {
  it('a record of tenant A returned for tenant B is refused as not found (every capability)', async () => {
    for (const fx of FIXTURES) {
      const real = makeRig(fx); const { view } = await planned(fx, real); const rec = [...real.store.rows.values()][0].record;
      const leaky = { get: async () => ({ record: JSON.parse(JSON.stringify(rec)) as ChangeRecord, version: 1 }), create: async () => true, replace: async () => 1, reserveDaily: async () => true };
      const rig = makeRig(fx); (rig.deps as any).store = leaky;
      expect(await fx.engine.get(rig.deps, ctxOf(C, { tenantId: 'tenant-B' }), { changeId: view.changeId })).toMatchObject({ code: 'CHANGE_NOT_FOUND' });
      expect(await fx.engine.get(rig.deps, ctxOf(C), { changeId: view.changeId })).toMatchObject({ ok: true }); void scopeDigestOf; void B;
    }
  });
});
