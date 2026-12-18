/**
 * R77 operational execution, capability (a): governed configuration restoration from a signed snapshot through the REAL C9 engine and the Jira-backed variant adapter, over a SYNTHETIC in-memory Jira.
 * Covers: end-to-end DISCOVER-to-PROVE path, dry run without any write, idempotent replay, post-write failures (the platform applied the write and then the connection dropped / the answer was an error / the answer was 200 and nothing
 * changed), partial failure, rate limit pause, kill switch (before the run, mid-run, and inside the adapter), refusal of a snapshot of another site or environment, closed request allowlist, and the manifest boundary.
 * Synthetic fixtures only: no production approval fields, no customer data.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createJiraConfigRestoreAdapter, pathAllowed, type RestoreAdapterDeps } from '../../../variants/write-config-restore/jiraConfigRestorePort';
import { SyntheticJira, type Call } from '../../support/r77/syntheticJira.mts';
import { configRestoreEngine, configRestoreSpec, type ConfigRestoreWritePort } from '../../../src/domain/enterprise/writes/configRestore';
import type { ChangeRecord, EngineDeps, PlanView } from '../../../src/domain/enterprise/writes/governedWriteEngine';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { writeFlagEnabled } from '../../../src/domain/enterprise/writes/writePort';
import type { RestoreAccessPolicy } from '../../../src/domain/enterprise/writes/restoreAccessSafety';
import { AuditSink, MemoryWriteStore, ctxOf } from '../../support/r77/writeFakes.mts';
import { C9_POLICY, C9_TENANT, FakeSnapshotStore, buildC9Parts, contextOfSnapshot } from '../../support/r77/governedFixtures.mts';

const root = join(__dirname, '../../..'); const FLAG = 'ENTERPRISE_WRITE_CONFIG_RESTORE'; const T0 = Date.parse('2026-12-10T10:00:00Z'); const A = 1, B = 2;
const ITEMS = [{ component: 'C2_FIELD', item: { fieldId: 'customfield_10001' } }, { component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'restored-group' } } }, { component: 'C6_ROLE_ACTOR', item: { op: 'ADD_GROUP_ACTOR', projectKey: 'OPS', roleId: '10002', groupId: 'restored-actors' } }];

function rig(over: { policy2?: { current: RestoreAccessPolicy | null }; kill?: { allow: boolean }; env?: Record<string, string | undefined>; parts?: ReturnType<typeof buildC9Parts>; policy?: typeof C9_POLICY } = {}) {
  const jira = new SyntheticJira().addField('customfield_10001', 'TRASHED').addScheme('10000').addRole('OPS', '10002');
  const clock = { t: T0 }; const kill = over.kill ?? { allow: true };
  const accessPolicy = over.policy2 ?? { current: { version: 'p1', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] } as RestoreAccessPolicy | null };
  const adapterDeps: RestoreAdapterDeps = { transport: jira, nowMs: () => clock.t, allowWrites: async () => kill.allow, readPolicy: async () => (accessPolicy.current ? { status: 'OK', value: accessPolicy.current } : { status: 'ERROR', transient: false }) };
  const adapter = createJiraConfigRestoreAdapter(adapterDeps);
  const snapshots = new FakeSnapshotStore(); const parts = over.parts ?? buildC9Parts(); snapshots.putParts(scopeDigestOf(C9_TENANT), parts);
  const port: ConfigRestoreWritePort = { fields: adapter.fields, permissions: adapter.permissions, roles: adapter.roles, access: adapter.access, snapshots, snapshotPolicy: over.policy ?? C9_POLICY };
  const store = new MemoryWriteStore<ChangeRecord>(), audit = new AuditSink(); const env: Record<string, string | undefined> = over.env ?? { [FLAG]: 'true' };
  const deps: EngineDeps<ConfigRestoreWritePort> = { store, port, audit, nowMs: () => clock.t, env: () => env, killSwitchAllows: async () => kill.allow };
  return { accessPolicy, jira, adapter, deps, store, audit, env, clock, kill, parts, context: contextOfSnapshot(parts.record) };
}
type Rig = ReturnType<typeof rig>;
const confirmOf = (v: PlanView) => ({ planHash: v.planHash, effectsHash: configRestoreEngine.effectsHash, actions: ['CONFIG_RESTORE'], itemCount: v.items.length, refs: v.items.map((i) => i.ref) });
const propose = (r: Rig, who = A) => configRestoreEngine.propose(r.deps, ctxOf(who), { items: ITEMS, context: r.context, acknowledgeEffects: configRestoreEngine.effectsHash });
async function approved(r: Rig) { const p = await propose(r); if (!p.ok) throw new Error(`propose ${p.code} ${p.detail ?? ''}`); const a = await configRestoreEngine.approve(r.deps, ctxOf(B), { changeId: p.view.changeId, planHash: p.view.planHash }); if (!a.ok) throw new Error(a.code); return a.view; }
const exec = (r: Rig, v: PlanView, who = B) => configRestoreEngine.execute(r.deps, ctxOf(who), { changeId: v.changeId, mode: 'EXECUTE', confirm: confirmOf(v) });
const rec = (r: Rig, v: PlanView) => r.store.rows.get(`${scopeDigestOf('tenant-A')}|${v.changeId}`)!.record;
const POST_PATHS = ['/rest/api/3/field/customfield_10001/restore', '/rest/api/3/permissionscheme/10000/permission', '/rest/api/3/project/OPS/role/10002'];
const postsTo = (r: Rig, p: string): Call[] => r.jira.posts.filter((c) => c.path === p);
const LEASE_PLUS = 121_000;

describe('C9 restore through the Jira-backed adapter (synthetic Jira): DISCOVER > ANALYSE > RECOMMEND > APPROVE > EXECUTE > VERIFY > PROVE', () => {
  it('propose, independent approval, dry run (no write), confirmed execute: three exact POSTs, read-back verified, audited, rollback described and never automated', async () => {
    const r = rig(); const view = await approved(r);
    expect(view.items.map((i) => i.ref)).toHaveLength(3); expect(r.jira.posts).toHaveLength(0);
    const dry = await configRestoreEngine.execute(r.deps, ctxOf(B), { changeId: view.changeId }); expect(dry.ok && dry.mode).toBe('DRY_RUN'); expect(r.jira.posts).toHaveLength(0);
    const res = await exec(r, view); expect(res.ok).toBe(true); const fin = (res as { view: PlanView }).view;
    expect(fin.state).toBe('COMPLETED'); expect(fin.items.every((i) => i.status === 'APPLIED_VERIFIED')).toBe(true);
    expect(r.jira.posts.map((c) => c.path)).toEqual(POST_PATHS);
    expect(postsTo(r, POST_PATHS[1])[0].body).toEqual({ holder: { type: 'group', parameter: 'restored-group' }, permission: 'BROWSE_PROJECTS' });
    expect(postsTo(r, POST_PATHS[2])[0].body).toEqual({ group: ['restored-actors'] });
    expect(r.jira.fields.get('customfield_10001')!.state).toBe('ACTIVE'); expect(r.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group')).toBe(true); expect(r.jira.hasGroupActor('OPS', '10002', 'restored-actors')).toBe(true);
    expect(fin.rollback.automated).toBe(false); expect(fin.rollback.steps).toHaveLength(3); expect(fin.disclosure.notABackup).toMatch(/not a rollback|not a backup/i);
    expect(r.audit.kinds()).toEqual(['WRITE_CONFIG_RESTORE_PROPOSED', 'WRITE_CONFIG_RESTORE_APPROVED', 'WRITE_CONFIG_RESTORE_DRY_RUN', 'WRITE_CONFIG_RESTORE_EXECUTION_STARTED', 'WRITE_CONFIG_RESTORE_ITEM', 'WRITE_CONFIG_RESTORE_ITEM', 'WRITE_CONFIG_RESTORE_ITEM', 'WRITE_CONFIG_RESTORE_EXECUTION_FINISHED']);
    expect(r.jira.calls.every((c) => c.method === 'GET' || POST_PATHS.includes(c.path))).toBe(true);   // no DELETE, no PUT, no other write path
  });

  it('IDEMPOTENCY / REPLAY: re-proposing the same plan returns the same change; replaying a finished execute sends nothing; each item used its own deterministic key exactly once', async () => {
    const r = rig(); const view = await approved(r); const again = await propose(r); expect(again.ok && again.view.changeId).toBe(view.changeId); expect(again.ok && again.created).toBe(false);
    await exec(r, view); const n = r.jira.calls.length; const replay = await exec(r, view); expect(replay).toMatchObject({ ok: true, replayed: true }); expect(r.jira.calls).toHaveLength(n);
    const keys = r.adapter.sentKeys(); expect(keys).toHaveLength(3); expect(keys.every((k) => /^ik_[0-9a-f]{32}$/.test(k))).toBe(true);
    const keysAgain = (rec(r, view) as ChangeRecord).items.map((i) => i.idempotencyKey).sort(); expect(keysAgain).toEqual([...keys]);
  });

  it('ADAPTER IDEMPOTENCY: the same key never produces a second POST in one instance, and a grant or actor that is already present is not POSTed again (read-before-write; check-then-act, not atomic)', async () => {
    const r = rig(); const g = { permission: 'BROWSE_PROJECTS', holder: { type: 'group' as const, parameter: 'g1' } };
    expect(await r.adapter.permissions.addGrant('10000', g, 'ik_a')).toEqual({ status: 'OK', value: null }); expect(postsTo(r, POST_PATHS[1])).toHaveLength(1);
    expect(await r.adapter.permissions.addGrant('10000', g, 'ik_a')).toEqual({ status: 'OK', value: null }); expect(await r.adapter.permissions.addGrant('10000', g, 'ik_b')).toEqual({ status: 'OK', value: null }); expect(postsTo(r, POST_PATHS[1])).toHaveLength(1);
    await r.adapter.roles.addGroupActor('OPS', '10002', 'ga', 'ik_c'); await r.adapter.roles.addGroupActor('OPS', '10002', 'ga', 'ik_d'); expect(postsTo(r, POST_PATHS[2])).toHaveLength(1);
    expect(await r.adapter.fields.restoreField('customfield_10001', 'ik_e')).toEqual({ status: 'OK', value: null }); expect(await r.adapter.fields.restoreField('customfield_10001', 'ik_e')).toEqual({ status: 'OK', value: null }); expect(postsTo(r, POST_PATHS[0])).toHaveLength(1);
  });

  it('person grants and person actors are reduced to a number: the adapter output (views and digests) contains no identifier', async () => {
    const r = rig(); const sv = await r.adapter.permissions.readScheme('10000', { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'x' } }); const rv = await r.adapter.roles.readRole('OPS', '10002', 'x');
    expect(sv).toMatchObject({ status: 'OK', value: { exists: true, personHoldersForPermission: 1 } }); expect(rv).toMatchObject({ status: 'OK', value: { exists: true, personActorCount: 1 } });
    expect(JSON.stringify([sv, rv])).not.toMatch(/synthetic-person/);
  });

  describe('post-write failure (the platform write happened, then something failed)', () => {
    for (const mode of ['APPLY_THEN_THROW', 'APPLY_THEN_500'] as const) {
      it(`${mode} on the grant POST: the adapter reports an ambiguous ERROR, the engine reconciles by READ, sees it applied and never re-sends; the run completes`, async () => {
        const r = rig(); const view = await approved(r); r.jira.script = (c) => (c.method === 'POST' && c.path === POST_PATHS[1] ? mode : undefined);
        const res = await exec(r, view); expect(res).toMatchObject({ ok: true, view: { state: 'COMPLETED' } }); expect(postsTo(r, POST_PATHS[1])).toHaveLength(1);
        expect((res as { view: PlanView }).view.items.every((i) => i.status === 'APPLIED_VERIFIED')).toBe(true); expect(r.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'restored-group')).toBe(true);
      });
    }
    it('a 2xx answer that changed NOTHING is a FAILURE (the read-back decides, a successful call is never proof): never COMPLETED', async () => {
      const r = rig(); const view = await approved(r); r.jira.script = (c) => (c.method === 'POST' && c.path === POST_PATHS[0] ? { status: 204 } : undefined);   // answers 204 without applying
      const res = await exec(r, view); expect(res.ok).toBe(true); const v = (res as { view: PlanView }).view; expect(v.state).not.toBe('COMPLETED'); expect(v.items[0]).toMatchObject({ status: 'FAILED', detail: 'VERIFY_FAILED' }); expect(r.jira.fields.get('customfield_10001')!.state).toBe('TRASHED');
    });
    it('the record store fails right after the platform write: typed NEEDS_RECONCILIATION (never ok), a duplicate execute inside the lease sends nothing, after the lease the read reconciles without re-sending', async () => {
      const r = rig(); const view = await approved(r); const real = r.store.replace.bind(r.store); let thrown = false;
      r.store.replace = async (...a: Parameters<typeof real>) => { if (!thrown && r.jira.posts.length === 1) { thrown = true; throw new Error('SECRET jane.doe@example.com'); } return real(...a); };
      const res = await exec(r, view); expect(res).toMatchObject({ ok: false, code: 'NEEDS_RECONCILIATION' }); expect(JSON.stringify(res)).not.toMatch(/SECRET|jane\.doe/);
      const n = r.jira.posts.length; expect(await exec(r, view)).toMatchObject({ ok: false, code: 'ALREADY_EXECUTING' }); expect(r.jira.posts).toHaveLength(n);
      r.clock.t += LEASE_PLUS; const fin = await exec(r, view); expect(fin).toMatchObject({ ok: true, view: { state: 'COMPLETED' } }); expect(postsTo(r, POST_PATHS[0])).toHaveLength(1); expect(r.jira.posts).toHaveLength(3);
    });
    it('the final audit event fails after the write: typed AUDIT_UNAVAILABLE, outcome flagged and repaired by the next call, nothing re-sent', async () => {
      const r = rig(); const view = await approved(r); r.audit.failWith = new Error('down'); r.audit.failKind = 'WRITE_CONFIG_RESTORE_EXECUTION_FINISHED';
      const res = await exec(r, view); expect(res).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE' }); expect(r.jira.posts).toHaveLength(3);
      r.audit.failWith = null; r.clock.t += LEASE_PLUS; const fix = await exec(r, view); expect(fix.ok).toBe(true); expect(r.jira.posts).toHaveLength(3); expect(r.audit.kinds()).toContain('WRITE_CONFIG_RESTORE_EXECUTION_FINISHED');
    });
  });

  describe('partial failure and pause', () => {
    it('the second write is refused (403): item 1 verified, item 2 FAILED, item 3 NOT_ATTEMPTED, state PARTIAL, rollback lists only item 1 and is not automated; replay sends nothing', async () => {
      const r = rig(); const view = await approved(r); r.jira.script = (c) => (c.method === 'POST' && c.path === POST_PATHS[1] ? { status: 403 } : undefined);
      const res = await exec(r, view); const v = (res as { view: PlanView }).view; expect(v.state).toBe('PARTIAL'); expect(v.items.map((i) => i.status)).toEqual(['APPLIED_VERIFIED', 'FAILED', 'NOT_ATTEMPTED']);
      expect(v.rollback.automated).toBe(false); expect(v.rollback.steps).toHaveLength(1); expect(r.jira.posts).toHaveLength(2);
      const n = r.jira.calls.length; expect(await exec(r, view)).toMatchObject({ ok: true, replayed: true }); expect(r.jira.calls).toHaveLength(n);
    });
    it('429 with Retry-After pauses (never loops); after the pause the run resumes and finishes without re-sending the applied item', async () => {
      const r = rig(); const view = await approved(r); let hit = false; r.jira.script = (c) => { if (!hit && c.method === 'POST' && c.path === POST_PATHS[1]) { hit = true; return { status: 429, headers: { 'Retry-After': '30' } }; } return undefined; };
      const first = await exec(r, view); const v1 = (first as { view: PlanView }).view; expect(v1.state).toBe('PAUSED'); expect(v1.resumeAfterMs).toBeGreaterThan(r.clock.t); expect(r.jira.posts).toHaveLength(2);
      r.clock.t = (v1.resumeAfterMs as number) + 1; const second = await exec(r, view); expect(second).toMatchObject({ ok: true, view: { state: 'COMPLETED' } }); expect(postsTo(r, POST_PATHS[0])).toHaveLength(1); expect(postsTo(r, POST_PATHS[1])).toHaveLength(2); expect(postsTo(r, POST_PATHS[2])).toHaveLength(1);   // the grant POST was sent twice: the first was refused with 429 and applied nothing
    });
  });

  describe('emergency kill switch', () => {
    it('switch off before the run: refused with no request at all; the flag absent or not exactly "true": invisible and zero requests', async () => {
      const r = rig(); const view = await approved(r); r.kill.allow = false; const n = r.jira.calls.length;
      expect(await exec(r, view)).toMatchObject({ ok: false, code: 'KILL_SWITCH_OFF' }); expect(r.jira.calls).toHaveLength(n); expect(r.jira.posts).toHaveLength(0);
      for (const env of [{}, { [FLAG]: 'TRUE' }, { [FLAG]: '1' }]) { const q = rig({ env }); expect(await propose(q)).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect(q.jira.calls).toHaveLength(0); }
    });
    it('switch flipped DURING the run (after the first write): the remaining items are not written, the record is not COMPLETED, and a later call with the switch off still writes nothing', async () => {
      const r = rig(); const view = await approved(r); const real = r.jira.request.bind(r.jira); r.jira.request = async (m, p, b) => { const out = await real(m, p, b); if (m === 'POST') r.kill.allow = false; return out; };
      const res = await exec(r, view); const posts = r.jira.posts.length; expect(posts).toBe(1); const v = (res as { view?: PlanView }).view; expect(v === undefined || v.state !== 'COMPLETED').toBe(true);
      r.clock.t += LEASE_PLUS; await exec(r, view); expect(r.jira.posts).toHaveLength(1);
    });
    it('DEFENCE IN DEPTH: the adapter itself refuses to send when its switch is closed or unreadable (FORBIDDEN, zero requests), whatever the caller does', async () => {
      const closed = rig({ kill: { allow: false } }); expect(await closed.adapter.fields.restoreField('customfield_10001', 'ik_x')).toEqual({ status: 'FORBIDDEN' }); expect(closed.jira.posts).toHaveLength(0);
      const jira = new SyntheticJira().addField('customfield_10001'); const a = createJiraConfigRestoreAdapter({ transport: jira, nowMs: () => T0, allowWrites: async () => { throw new Error('store down'); } });
      expect(await a.fields.restoreField('customfield_10001', 'ik_y')).toEqual({ status: 'FORBIDDEN' }); expect(jira.calls).toHaveLength(0);
    });
  });

  describe('verified snapshot is mandatory: a snapshot of another site or environment can never authorise the write', () => {
    it('a snapshot signed for ANOTHER SITE (the sandbox) is refused with SNAPSHOT_CROSS_TENANT and nothing is sent', async () => {
      const r = rig(); const sandbox = buildC9Parts({ tenantId: 'sandbox-site' }); r.deps.port.snapshots = (() => { const s = new FakeSnapshotStore(); s.ignoreScope = true; s.putParts(scopeDigestOf(C9_TENANT), sandbox); return s; })();
      const p = await configRestoreEngine.propose(r.deps, ctxOf(A), { items: ITEMS, context: contextOfSnapshot(sandbox.record), acknowledgeEffects: configRestoreEngine.effectsHash });
      expect(p).toMatchObject({ ok: false, code: 'SNAPSHOT_CROSS_TENANT' }); expect(r.jira.calls).toHaveLength(0);
    });
    it('a snapshot of another ENVIRONMENT (production-signed against a staging policy) is refused; an unsigned snapshot is refused; no request is sent', async () => {
      const r = rig(); const prod = buildC9Parts({ environment: 'production' }); r.deps.port.snapshots.putParts(scopeDigestOf(C9_TENANT), prod);
      expect(await configRestoreEngine.propose(r.deps, ctxOf(A), { items: ITEMS, context: contextOfSnapshot(prod.record), acknowledgeEffects: configRestoreEngine.effectsHash })).toMatchObject({ ok: false, code: 'SNAPSHOT_ENVIRONMENT_MISMATCH' });
      const unsigned = buildC9Parts({ sign: null, snapshotId: 'snap_00000000000000aa' }); r.deps.port.snapshots.putParts(scopeDigestOf(C9_TENANT), unsigned);
      expect(await configRestoreEngine.propose(r.deps, ctxOf(A), { items: ITEMS, context: contextOfSnapshot(unsigned.record), acknowledgeEffects: configRestoreEngine.effectsHash })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_REQUIRED' }); expect(r.jira.calls).toHaveLength(0);
    });
    it('provenance is re-verified at execution: a snapshot removed after approval stops the run before any write', async () => {
      const r = rig(); const view = await approved(r); (r.deps.port.snapshots as FakeSnapshotStore).rows.clear(); const res = await exec(r, view); expect(res.ok).toBe(false); expect(r.jira.posts).toHaveLength(0);
    });
  });
});

describe('request allowlist: only re-creating operations can ever be sent', () => {
  it('accepts exactly the documented shapes and nothing else (traversal, other verbs\' paths, other resources, injection-shaped ids)', () => {
    for (const p of POST_PATHS) expect(pathAllowed('POST', p), p).toBe(true);
    for (const bad of ['/rest/api/3/field/customfield_1/trash', '/rest/api/3/field/customfield_1/../../issue', '/rest/api/3/field/customfield_1', '/rest/api/3/permissionscheme/10000/permission/55', '/rest/api/3/permissionscheme/10000', '/rest/api/3/project/OPS/role/10002/x', '/rest/api/3/project/ops/role/1', '/rest/api/3/group/user', '/rest/api/3/permissionscheme/1/permission?x=1', '/rest/api/3/issue']) expect(pathAllowed('POST', bad), bad).toBe(false);
    expect(pathAllowed('GET', '/rest/api/3/issue/ABC-1')).toBe(false); expect(pathAllowed('GET', '/rest/api/3/permissionscheme/10000/permission')).toBe(true);
  });
  it('injection-shaped ids throw before any request; removal methods exist only to answer FORBIDDEN and send nothing', async () => {
    const r = rig(); const bad = '1/../../x';
    await expect(r.adapter.permissions.readScheme(bad, { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'a' } })).rejects.toThrow('WRITE_PATH_NOT_ALLOWED'); await expect(r.adapter.roles.readRole('OPS/../x', '1', 'g')).rejects.toThrow('WRITE_PATH_NOT_ALLOWED'); await expect(r.adapter.fields.restoreField('customfield_1/restore', 'k')).rejects.toThrow('WRITE_PATH_NOT_ALLOWED');
    expect(r.jira.calls).toHaveLength(0);
    expect(await r.adapter.permissions.removeGrant('10000', { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'a' } }, 'k')).toEqual({ status: 'FORBIDDEN' }); expect(await r.adapter.roles.removeGroupActor('OPS', '10002', 'g', 'k')).toEqual({ status: 'FORBIDDEN' }); expect(r.jira.calls).toHaveLength(0);
  });
  it('status mapping of a write: 401/403 FORBIDDEN, 404 NOT_FOUND, 400/409 CONFLICT, 5xx ERROR, thrown ERROR(transient)', async () => {
    for (const [st, want] of [[401, 'FORBIDDEN'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [400, 'CONFLICT'], [409, 'CONFLICT'], [500, 'ERROR'], [503, 'ERROR']] as const) { const r = rig(); r.jira.script = (c) => (c.method === 'POST' ? { status: st } : undefined); expect((await r.adapter.fields.restoreField('customfield_10001', `ik_${st}`)).status, String(st)).toBe(want); }
    const r = rig(); r.jira.script = (c) => (c.method === 'POST' ? 'THROW' : undefined); expect(await r.adapter.fields.restoreField('customfield_10001', 'ik_t')).toEqual({ status: 'ERROR', transient: true });
  });
});

describe('Forge transport and the manifest boundary (nothing here can enable a write in the shipped app)', () => {
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const scopesOf = (t: string): string[] => { const m = t.match(/permissions:\n {2}scopes:\n((?: {4}- .+\n)+)/); return m ? m[1].trim().split('\n').map((l) => l.trim().slice(2)) : []; };
  const walk = (d: string, o: string[] = []): string[] => { for (const n of readdirSync(d)) { if (['node_modules', 'dist'].includes(n)) continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p, o); else if (/\.(ts|mts|tsx|js|mjs)$/.test(n)) o.push(p); } return o; };
  it('the Forge transport calls asUser only and forwards the allow-listed path unchanged', async () => {
    const calls: { path: string; init: any }[] = []; vi.resetModules();
    vi.doMock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async (r: unknown, init: any) => { calls.push({ path: typeof r === 'string' ? r : String((r as { value_?: unknown })?.value_ ?? r), init }); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }; } }), asApp: () => { throw new Error('asApp must not be used'); } }, assumeTrustedRoute: (p: string) => p }));
    const { forgeAsUserTransport } = await import('../../../variants/write-config-restore/forgeTransport'); const t = forgeAsUserTransport();
    await t.request('POST', POST_PATHS[1], { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'g' } }); expect(calls[0].path).toBe(POST_PATHS[1]); expect(calls[0].init.method).toBe('POST'); expect(JSON.parse(calls[0].init.body)).toEqual({ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'g' } });
    vi.doUnmock('@forge/api');
    for (const f of ['jiraConfigRestorePort.ts', 'forgeTransport.ts']) expect(strip(readFileSync(join(root, 'variants/write-config-restore', f), 'utf8')), f).not.toMatch(/asApp|\bPUT\b|PATCH|DELETE|\bfetch\s*\(/);
  });
  it('the SHIPPED manifest is unchanged: exactly three read scopes (pinned digest of the permissions block), no write/delete/manage scope, no function or resolver for the capability', () => {
    const MAIN = readFileSync(join(root, 'manifest.yml'), 'utf8'); const block = MAIN.match(/permissions:\n {2}scopes:\n(?: {4}- .+\n)+/)![0];
    expect(scopesOf(MAIN)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
    expect(createHash('sha256').update(block).digest('hex')).toBe('ebd9bdbbf78b16f2c969cf001a95e5566a2c65dca62a5cdc3f915a75b90e1894');
    expect(MAIN).not.toMatch(/delete:|write:|manage:/); expect(MAIN).not.toMatch(/ConfigRestore|write-config-restore|ENTERPRISE_WRITE/);
  });
  it('the variant manifest is a separate non-shipped file: the restore-field variant plus exactly write:permission:jira and write:project-role:jira; no classic or delete scope', () => {
    const v = readFileSync(join(root, 'variants/write-config-restore/manifest.write-config-restore.variant.yml'), 'utf8'); const rf = readFileSync(join(root, 'variants/write-restore-field/manifest.write-restore-field.variant.yml'), 'utf8');
    expect(scopesOf(v)).toEqual([...scopesOf(rf), 'write:permission:jira', 'write:project-role:jira']); expect(v).not.toMatch(/manage:|delete:|write:jira-work|external:/); expect(v).toMatch(/NON-SHIPPED VARIANT/);
  });
  it('NO PRODUCTION PATH can enable writes: nothing under src/ imports a variant or names the adapter; the flag is OFF by default; the capability has no registered resolver key', () => {
    for (const f of walk(join(root, 'src'))) { const t = readFileSync(f, 'utf8'); expect(t, f).not.toMatch(/from\s+['"][./]*variants\/|write-config-restore|jiraConfigRestorePort|forgeTransport/); }
    expect(writeFlagEnabled({}, FLAG)).toBe(false); expect(configRestoreSpec.flag).toBe(FLAG);
    const registry = readFileSync(join(root, 'src/resolvers/enterprise/registry.ts'), 'utf8'); expect(registry).not.toMatch(/ft_writeConfigRestore/);
  });
});

describe('ACCESS SAFETY: a historical signed snapshot proves historical configuration, NOT present authorisation (owner rule B)', () => {
  const refusedWith = async (r: Rig) => { const p = await propose(r); return p.ok ? `OK` : p.code; };
  it('no access port at all: the proposal is refused and nothing is sent (fail closed)', async () => {
    const r = rig(); const bare = { ...r.deps, port: { ...r.deps.port, access: undefined } as ConfigRestoreWritePort }; const p = await configRestoreEngine.propose(bare, ctxOf(A), { items: ITEMS, context: r.context, acknowledgeEffects: configRestoreEngine.effectsHash });
    expect(p.ok).toBe(false); expect(!p.ok && p.code).toBe('ACCESS_POLICY_UNAVAILABLE'); expect(r.jira.posts).toHaveLength(0);
  });
  it('current policy unreadable, or malformed, or not allowing the component, or denying the permission: refused', async () => {
    const down = rig(); down.accessPolicy.current = null; expect(await refusedWith(down)).toBe('ACCESS_POLICY_UNAVAILABLE');
    const noC5 = rig(); noC5.accessPolicy.current = { version: 'p2', allowedComponents: ['C6_ROLE_ACTOR'], deniedPermissions: [] }; expect(await refusedWith(noC5)).toBe('RESTORE_POLICY_DENIES_COMPONENT');
    const denyP = rig(); denyP.accessPolicy.current = { version: 'p3', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: ['BROWSE_PROJECTS'] }; expect(await refusedWith(denyP)).toBe('RESTORE_POLICY_DENIES_PERMISSION');
    const bad = rig(); bad.accessPolicy.current = { version: '', allowedComponents: ['C5_PERMISSION'], deniedPermissions: [] } as never; expect(await refusedWith(bad)).toBe('ACCESS_POLICY_UNAVAILABLE');
    for (const x of [down, noC5, denyP, bad]) expect(x.jira.posts).toHaveLength(0);
  });
  it('a holder that no longer exists (deleted group, role) is a new access decision, not a restoration: refused; an unreadable holder lookup is refused too', async () => {
    const gone = rig(); gone.jira.groups.delete('restored-group'); expect(await refusedWith(gone)).toBe('RESTORE_HOLDER_NOT_CURRENT');
    const role = rig(); role.jira.groups.delete('restored-actors'); expect(await refusedWith(role)).toBe('RESTORE_HOLDER_NOT_CURRENT');
    const unk = rig(); unk.jira.script = (c) => (c.path.includes('/group/bulk') ? { status: 200, body: { values: [] } } : undefined); expect(await refusedWith(unk)).toBe('RESTORE_HOLDER_UNKNOWN');
    for (const x of [gone, role, unk]) expect(x.jira.posts).toHaveLength(0);
  });
  it('the acting administrator no longer holds the administration right: refused at proposal; unknown right is refused', async () => {
    const lost = rig(); lost.jira.mayAdminister = false; expect(await refusedWith(lost)).toBe('CURRENT_AUTHORISATION_MISSING');
    const unk = rig(); unk.jira.script = (c) => (c.path.includes('mypermissions') ? { status: 500 } : undefined); expect(await refusedWith(unk)).toBe('CURRENT_AUTHORISATION_UNKNOWN');
  });
  it('STALE PLAN: policy version changed, holder deleted, or authority revoked between approval and execution: the run is refused with no write', async () => {
    for (const mutate of [(r: Rig) => { r.accessPolicy.current = { version: 'p9', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] }; }, (r: Rig) => { r.jira.groups.delete('restored-group'); }, (r: Rig) => { r.jira.mayAdminister = false; }]) {
      const r = rig(); const v = await approved(r); mutate(r); const res = await exec(r, v); expect(res.ok).toBe(false); expect(r.jira.posts).toHaveLength(0);
    }
  });
  it('STALE PLAN: the live target state drifts after approval (the live scheme changed): refused as STALE_SNAPSHOT before any write', async () => {
    const r = rig(); const v = await approved(r); r.jira.schemes.get('10000')!.grants.push({ id: 900, permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'restored-group' } }); const res = await exec(r, v); 
    expect(res.ok).toBe(false); expect(!res.ok && res.code).toBe('STALE_SNAPSHOT'); expect(r.jira.posts).toHaveLength(0);
      });
  it('the plan context records the assessment and the disclosed effects state that the snapshot is not authorisation and that effective access is not fully known', async () => {
    const r = rig(); const v = await approved(r); const c = (rec(r, v).plan as { context: unknown }).context as { access?: { policyVersion?: string; authorisedNow?: boolean; membershipOfHolders?: string; projectsUsingScheme?: unknown } };
    expect(c.access).toMatchObject({ policyVersion: 'p1', authorisedNow: true, membershipOfHolders: 'NOT_READ' }); expect(typeof c.access?.projectsUsingScheme === 'object' || c.access?.projectsUsingScheme === 'NOT_APPLICABLE_NO_SCHEME_GRANT').toBe(true); expect(c.access?.projectsUsingScheme).not.toBe('UNKNOWN');
    const kinds = JSON.stringify(v); expect(kinds).toMatch(/HISTORICAL_SNAPSHOT_NOT_AUTHORISATION/); expect(kinds).toMatch(/EFFECTIVE_ACCESS_NOT_FULLY_KNOWN/);
  });
  it('the kill switch still stops the run after access checks passed; independence is kept (the proposer cannot approve); results are verified by read-back, not by the 2xx', async () => {
    const r = rig(); const v = await approved(r); r.kill.allow = false; const res = await exec(r, v); expect(res.ok === false || (res as { view: PlanView }).view.state !== 'COMPLETED').toBe(true); expect(r.jira.posts).toHaveLength(0);
    const r2 = rig(); const p = await propose(r2); if (!p.ok) throw new Error(p.code); const self = await configRestoreEngine.approve(r2.deps, ctxOf(A), { changeId: p.view.changeId, planHash: p.view.planHash }); expect(self.ok).toBe(false);
    const r3 = rig(); const v3 = await approved(r3); const fin = await exec(r3, v3); expect(fin.ok).toBe(true); expect((fin as { view: PlanView }).view.items.every((i) => i.status === 'APPLIED_VERIFIED')).toBe(true);
  });
});
