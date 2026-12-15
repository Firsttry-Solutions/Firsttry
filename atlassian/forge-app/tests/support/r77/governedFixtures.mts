/** Fixtures for the generic governed write engine (C5..C9, R77): one scripted in-memory "Jira" per capability. No network, no Jira. Every fake records every call (reads and writes) by item index. */
import type { PortOutcome } from '../../../src/domain/enterprise/writes/writePort';
import type { GovernedEngine } from '../../../src/domain/enterprise/writes/governedWriteEngine';
import { permissionSchemeEngine, type PermissionSchemeWritePort, type Grant } from '../../../src/domain/enterprise/writes/permissionScheme';
import { projectRoleEngine, type ProjectRoleWritePort } from '../../../src/domain/enterprise/writes/projectRoleActors';
import { workflowScreenEngine, type WorkflowScreenWritePort } from '../../../src/domain/enterprise/writes/workflowScreen';
import { filterDashboardEngine, type FilterDashboardWritePort, type ShareDescriptor, type ShareKind } from '../../../src/domain/enterprise/writes/filterDashboardShares';
import { configRestoreEngine, configRestoreSpec, RESTORE_DATASET_OF, type ConfigRestoreWritePort, type RestoreComponent } from '../../../src/domain/enterprise/writes/configRestore';
import { signingKeyInfo } from '../../../src/domain/enterprise/receiptSignature';
import type { KeyHistoryEntry } from '../../../src/domain/enterprise/reporting/packCoverage';
import { descriptorDigestOf, sealSnapshot, type SnapshotObject, type SnapshotDataset, type SnapshotPolicy, type SnapshotRecord, type SnapshotStorePort } from '../../../src/domain/enterprise/writes/snapshotProvenance';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { FakeFieldPort } from './writeFakes.mts';
import type { HolderKind, RestoreAccessPolicy, RestoreAccessPort } from '../../../src/domain/enterprise/writes/restoreAccessSafety';

/** Synthetic current-authorisation port: scriptable policy, holder existence and actor right; every read is recorded. */
export class FakeAccessPort implements RestoreAccessPort {
  policy: RestoreAccessPolicy = { version: 'policy-1', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] }; missingHolders = new Set<string>(); unknownHolders = new Set<string>(); mayAdminister: boolean | 'ERROR' = true; policyFails = false; readonly reads: string[] = [];
  async readPolicy() { this.reads.push('policy'); return this.policyFails ? { status: 'ERROR' as const, transient: true } : { status: 'OK' as const, value: { ...this.policy } }; }
  async holderExistsNow(kind: HolderKind, parameter: string) { this.reads.push(`holder:${kind}:${parameter}`); if (this.unknownHolders.has(parameter)) return { status: 'ERROR' as const, transient: true }; return { status: 'OK' as const, value: !this.missingHolders.has(parameter) }; }
  /** the live affected-project reader: projects per scheme id (default none), or a failure */
  projectsByScheme = new Map<string, string[]>(); schemeFails = false;
  readonly scheme = { projectsUsing: async (id: string) => { this.reads.push(`scheme:${id}`); return this.schemeFails ? { status: 'ERROR' as const, transient: true } : { status: 'OK' as const, value: [...(this.projectsByScheme.get(id) ?? [])].sort() }; } };
  async actorMayAdminister() { this.reads.push('auth'); return this.mayAdminister === 'ERROR' ? { status: 'ERROR' as const, transient: true } : { status: 'OK' as const, value: this.mayAdminister }; }
}

export interface Call { readonly op: 'read' | 'write'; readonly idx: number; readonly key?: string }
export type ScriptFn = (op: 'read' | 'write', idx: number, callNo: number) => PortOutcome<any> | undefined;
export interface World {
  readonly port: any; readonly calls: Call[]; script: ScriptFn | null; applyThenError: boolean;
  /** Change something the plan captured for item i (its image digest changes). */
  drift(i: number): void; applied(i: number): boolean; setApplied(i: number, v: boolean): void; leakPerson(i: number): void; setLastHolder(i: number): void; writes(): Call[];
  /** C9 only: the fake snapshot store (every get is recorded) and the mutable policy the port reads. */
  readonly snapshots?: FakeSnapshotStore;
}
export interface Fixture {
  readonly name: string; readonly engine: GovernedEngine<any>; readonly flag: string; readonly actionName: string; readonly items: readonly unknown[]; readonly context?: unknown;
  readonly forTenant?: (w: World, tenantId: string) => unknown;
  readonly cap: number; readonly refsOf: (itemCount: number) => number; make(): World; readonly verbs: { readonly rollbackSteps: number };
}

/** Generic indexed state: item i is "applied" when its planned end state holds. `initiallyApplied` lets a fixture start from either side (ADD items start un-applied, REMOVE items start applied-not-yet = not applied too: applied means the END state holds). */
class Items {
  readonly st: { applied: boolean; rev: number; digestStr: string; holders: number }[]; readonly calls: Call[] = []; script: ScriptFn | null = null; applyThenError = false; writeNo = 0; callNo = 0;
  constructor(n: number) { this.st = Array.from({ length: n }, () => ({ applied: false, rev: 0, digestStr: 'd0', holders: 3 })); }
  read(i: number): PortOutcome<{ applied: boolean; rev: number; digestStr: string; holders: number }> { this.callNo += 1; this.calls.push({ op: 'read', idx: i }); const s = this.script?.('read', i, this.callNo); if (s) return s; return { status: 'OK', value: { ...this.st[i] } }; }
  write(i: number, key: string): PortOutcome<null> { this.callNo += 1; this.writeNo += 1; this.calls.push({ op: 'write', idx: i, key }); const s = this.script?.('write', i, this.writeNo); if (s) { if (s.status === 'ERROR' && this.applyThenError) this.st[i].applied = true; return s; } if (this.st[i].applied) return { status: 'NOT_FOUND' }; this.st[i].applied = true; return this.applyThenError ? { status: 'ERROR', transient: true } : { status: 'OK', value: null }; }
  asWorld(port: any): World {
    const it = this; return { port, calls: it.calls, get script() { return it.script; }, set script(v) { it.script = v; }, get applyThenError() { return it.applyThenError; }, set applyThenError(v) { it.applyThenError = v; },
      drift: (i) => { it.st[i].rev += 1; }, applied: (i) => it.st[i].applied, setApplied: (i, v) => { it.st[i].applied = v; }, leakPerson: (i) => { it.st[i].digestStr = 'someone@example.com'; }, setLastHolder: (i) => { it.st[i].holders = 1; }, writes: () => it.calls.filter((c) => c.op === 'write') };
  }
}
const num = (m: Map<string, number>, k: string): number => { const v = m.get(k); if (v === undefined) throw new Error(`unknown item ${k}`); return v; };

// ---- C5: three REMOVE_GRANT items on one scheme (grant present until removed)
const C5_ITEMS = [0, 1, 2].map((n) => ({ op: 'REMOVE_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: `team-${n}` } }));
export function makeC5(): World {
  const w = new Items(3); const idx = new Map(C5_ITEMS.map((c, i) => [c.holder.parameter, i])); const ix = (g: Grant) => num(idx, g.holder.parameter);
  const view = (i: number) => ({ exists: true, name: 'Default scheme', grantPresent: !w.st[i].applied, holdersForPermission: w.st[i].holders, personHoldersForPermission: 1, grantsDigest: `${w.st[i].digestStr}:${w.st[i].rev}` });
  const port: PermissionSchemeWritePort = {
    async readScheme(_s, g) { const i = ix(g); const r = w.read(i); return r.status === 'OK' ? { status: 'OK', value: view(i) } : r; },
    async addGrant() { throw new Error('add not expected'); },
    async removeGrant(_s, g, key) { return w.write(ix(g), key); },
  };
  return w.asWorld(port);
}
// ---- C6: three REMOVE_GROUP_ACTOR items
const C6_ITEMS = [0, 1, 2].map((n) => ({ op: 'REMOVE_GROUP_ACTOR', projectKey: 'OPS', roleId: '10002', groupId: `ops-group-${n}` }));
export function makeC6(): World {
  const w = new Items(3); const idx = new Map(C6_ITEMS.map((c, i) => [c.groupId, i]));
  const port: ProjectRoleWritePort = {
    async readRole(_p, _r, g) { const i = num(idx, g); const r = w.read(i); return r.status === 'OK' ? { status: 'OK', value: { exists: true, name: 'Developers', groupActorPresent: !w.st[i].applied, groupActorCount: w.st[i].holders, personActorCount: 2, actorsDigest: `${w.st[i].digestStr}:${w.st[i].rev}` } } : r; },
    async addGroupActor() { throw new Error('add not expected'); },
    async removeGroupActor(_p, _r, g, key) { return w.write(num(idx, g), key); },
  };
  return w.asWorld(port);
}
// ---- C7: two SCREEN_CREATE items and one WORKFLOW_SCHEME_MAPPING
const C7_ITEMS = [{ kind: 'SCREEN_CREATE', name: 'Std Screen 1', description: 'standard' }, { kind: 'SCREEN_CREATE', name: 'Std Screen 2', description: '' }, { kind: 'WORKFLOW_SCHEME_MAPPING', schemeId: '20000', issueTypeId: '10001', workflow: 'WF Std' }];
export function makeC7(): World {
  const w = new Items(3); const screens = new Map([['Std Screen 1', 0], ['Std Screen 2', 1]]);
  const port: WorkflowScreenWritePort = {
    async readScreens(name) { const i = num(screens, name); const r = w.read(i); return r.status === 'OK' ? { status: 'OK', value: { nameTaken: w.st[i].applied, screenCount: 7 + w.st[i].rev } } : r; },
    async createScreen(name, _d, key) { return w.write(num(screens, name), key); },
    async readSchemeMapping() { const r = w.read(2); return r.status === 'OK' ? { status: 'OK', value: { exists: true, name: 'Scheme X', activeProjectCount: 0, mappedWorkflow: w.st[2].applied ? 'WF Std' : 'WF Old', workflowExists: true, schemeDigest: `${w.st[2].digestStr}:${w.st[2].rev}` } } : r; },
    async setSchemeMapping(_s, _t, _w, key) { return w.write(2, key); },
  };
  return w.asWorld(port);
}
// ---- C8: two filter shares and one dashboard share (REMOVE_SHARE)
const C8_ITEMS = [{ op: 'REMOVE_SHARE', kind: 'FILTER', objectId: '30001', share: { type: 'global' } }, { op: 'REMOVE_SHARE', kind: 'FILTER', objectId: '30002', share: { type: 'group', parameter: 'everyone-else' } }, { op: 'REMOVE_SHARE', kind: 'DASHBOARD', objectId: '40001', share: { type: 'authenticated' } }];
export function makeC8(): World {
  const w = new Items(3); const idx = new Map(C8_ITEMS.map((c, i) => [`${c.kind}:${c.objectId}`, i]));
  const port: FilterDashboardWritePort = {
    async readShares(k: ShareKind, id: string, _s: ShareDescriptor) { const i = num(idx, `${k}:${id}`); const r = w.read(i); return r.status === 'OK' ? { status: 'OK', value: { exists: true, name: `Object ${id}`, sharePresent: !w.st[i].applied, shareCount: 3, sharesDigest: `${w.st[i].digestStr}:${w.st[i].rev}` } } : r; },
    async removeShare(k, id, _s, key) { return w.write(num(idx, `${k}:${id}`), key); },
  };
  return w.asWorld(port);
}
// ---- C9: one C2 field restore (starts TRASHED), one C5 ADD_GRANT, one C6 ADD_GROUP_ACTOR. The field comes from the existing C2 fake; the other two from the generic world.
const C9_ITEMS = [{ component: 'C2_FIELD', item: { fieldId: 'customfield_10001' } }, { component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'restored-group' } } }, { component: 'C6_ROLE_ACTOR', item: { op: 'ADD_GROUP_ACTOR', projectKey: 'OPS', roleId: '10002', groupId: 'restored-actors' } }];
export const C9_SNAPSHOT_ID = 'snap_0123456789abcdef';
export const C9_TENANT = 'tenant-A';
export const C9_COLLECTED_AT = '2026-12-10T06:00:00Z';   // four hours before the harness clock (2026-12-10T10:00:00Z): inside the 24 hour default
/** SYNTHETIC non-production seeds (never a real key): the trusted signer and an untrusted one. */
export const C9_SEED = 'ab'.repeat(32); export const C9_OTHER_SEED = 'cd'.repeat(32);
export const C9_KEY = signingKeyInfo(C9_SEED, 1); export const C9_OTHER_KEY = signingKeyInfo(C9_OTHER_SEED, 1);
export const c9HistoryEntry = (k: { keyId: string; fingerprint: string; generation: number }, over: Partial<KeyHistoryEntry> = {}): KeyHistoryEntry => ({ keyId: k.keyId, fingerprint: k.fingerprint, generation: k.generation, activatedAtUtc: '2026-01-01T00:00:00Z', retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false, environment: 'staging', ...over });
export const C9_POLICY: SnapshotPolicy = Object.freeze({ trustedFingerprints: Object.freeze([C9_KEY.fingerprint]) as readonly string[], keyHistory: Object.freeze([c9HistoryEntry(C9_KEY)]) as readonly KeyHistoryEntry[], environment: 'staging' as const });
export interface C9Build { tenantId?: string; collectedAtUtc?: string; coverage?: Partial<Record<string, SnapshotDataset['coverage']>>; extraDatasets?: SnapshotDataset[]; dropRef?: string; mutateDescriptor?: string; items?: readonly unknown[]; snapshotId?: string; sign?: { seedHex: string; generation: number } | null; runId?: string; environment?: 'staging' | 'production'; dependsOn?: Record<string, string[]> }
/** The snapshot a collector WOULD have stored for the three C9 fixture items: every dataset COMPLETE, one opaque digest per object, SIGNED by the synthetic trusted seed unless `sign: null`. `over` builds the hostile variants. */
export function buildC9Parts(over: C9Build = {}): { record: SnapshotRecord; payloads: Map<string, unknown> } {
  const tenantId = over.tenantId ?? C9_TENANT; const scope = scopeDigestOf(tenantId); const byDs = new Map<string, SnapshotObject[]>(); const payloads = new Map<string, unknown>();
  const n = configRestoreSpec.normalise({ items: over.items ?? C9_ITEMS, context: { snapshotId: C9_SNAPSHOT_ID, snapshotDigest: 'a'.repeat(64) } }); if ('code' in n) throw new Error(n.code);
  for (const it of n.items) {
    const comp = (it.change as unknown as { component: RestoreComponent; inner: unknown }); const ds = RESTORE_DATASET_OF[comp.component]; const list = byDs.get(ds) ?? []; byDs.set(ds, list); if (it.ref === over.dropRef) continue;   // the dataset stays listed (COMPLETE, without the object)
    const descriptor = it.ref === over.mutateDescriptor ? { tampered: true } : comp.inner;
    list.push({ ref: it.ref, descriptorDigest: descriptorDigestOf(scope, it.ref, descriptor), dependsOn: over.dependsOn?.[it.ref] ?? [] }); payloads.set(it.ref, { ref: it.ref, descriptor: comp.inner });   // the STORED payload is the real descriptor; mutateDescriptor models a digest sealed over something else
  }
  const datasets: SnapshotDataset[] = [...byDs.entries()].map(([datasetId, objects]) => ({ datasetId, coverage: over.coverage?.[datasetId] ?? 'COMPLETE', objectCount: objects.length, objects }));
  const sealed = sealSnapshot({ tenantId, environment: over.environment ?? 'staging', snapshotId: over.snapshotId ?? C9_SNAPSHOT_ID, collectedAtUtc: over.collectedAtUtc ?? C9_COLLECTED_AT, runId: over.runId ?? 'run_c9_fixture_1', datasets: [...datasets, ...(over.extraDatasets ?? [])] }, over.sign === null ? undefined : (over.sign ?? { seedHex: C9_SEED, generation: 1 }));
  if ('code' in sealed) throw new Error(sealed.code); return { record: sealed.record, payloads };
}
export const buildC9Snapshot = (over: C9Build = {}): SnapshotRecord => buildC9Parts(over).record;
export const C9_SNAPSHOT: SnapshotRecord = buildC9Snapshot();
export const contextOfSnapshot = (r: SnapshotRecord) => ({ snapshotId: r.snapshotId, snapshotDigest: r.digest });
export const C9_CONTEXT = { snapshotId: C9_SNAPSHOT_ID, snapshotDigest: C9_SNAPSHOT.digest };
/** In-memory snapshot store: keyed by scope and id exactly as a real adapter must; `ignoreScope` models a hostile/buggy adapter that returns whatever it has. Payloads are keyed by scope, id and ref. */
export class FakeSnapshotStore implements SnapshotStorePort {
  readonly rows = new Map<string, unknown>(); readonly payloads = new Map<string, unknown>(); readonly gets: { scope: string; id: string }[] = []; readonly payloadGets: string[] = []; failWith: 'ERROR' | 'FORBIDDEN' | 'THROW' | null = null; failPayloadWith: 'ERROR' | 'THROW' | null = null; ignoreScope = false;
  put(scope: string, id: string, record: unknown, payloads?: Map<string, unknown>): void { this.rows.set(`${scope}|${id}`, JSON.parse(JSON.stringify(record))); for (const [ref, v] of payloads ?? []) this.payloads.set(`${scope}|${id}|${ref}`, JSON.parse(JSON.stringify(v))); }
  putParts(scope: string, parts: { record: SnapshotRecord; payloads: Map<string, unknown> }): void { this.put(scope, parts.record.snapshotId, parts.record, parts.payloads); }
  async get(scope: string, id: string) {
    this.gets.push({ scope, id }); if (this.failWith === 'THROW') throw new Error('boom'); if (this.failWith === 'ERROR') return { status: 'ERROR' as const, transient: true }; if (this.failWith === 'FORBIDDEN') return { status: 'FORBIDDEN' as const };
    const hit = this.ignoreScope ? [...this.rows.entries()].find(([k]) => k.endsWith(`|${id}`))?.[1] : this.rows.get(`${scope}|${id}`);
    return hit === undefined ? { status: 'NOT_FOUND' as const } : { status: 'OK' as const, value: JSON.parse(JSON.stringify(hit)) as unknown };
  }
  async getPayload(scope: string, id: string, ref: string) {
    this.payloadGets.push(ref); if (this.failPayloadWith === 'THROW') throw new Error('boom'); if (this.failPayloadWith === 'ERROR') return { status: 'ERROR' as const, transient: true };
    const hit = this.ignoreScope ? [...this.payloads.entries()].find(([k]) => k.endsWith(`|${id}|${ref}`))?.[1] : this.payloads.get(`${scope}|${id}|${ref}`);
    return hit === undefined ? { status: 'NOT_FOUND' as const } : { status: 'OK' as const, value: JSON.parse(JSON.stringify(hit)) as unknown };
  }
}
export function makeC9(): World {
  const w = new Items(3); const field = new FakeFieldPort(['customfield_10001']); const calls = w.calls; let fieldScript: ScriptFn | null = null; let fieldNo = 0;
  const fieldPort = {
    async readField(id: string) { calls.push({ op: 'read', idx: 0 }); w.callNo += 1; const s = fieldScript?.('read', 0, w.callNo); if (s) return s; return field.readField(id); },
    async readAssociations(id: string) { return field.readAssociations(id); },
    async restoreField(id: string, key: string) { calls.push({ op: 'write', idx: 0, key }); w.writeNo += 1; fieldNo += 1; const s = fieldScript?.('write', 0, w.writeNo); if (s) { if (s.status === 'ERROR' && w.applyThenError) await field.restoreField(id, key); return s; } const r = await field.restoreField(id, key); return r.status === 'OK' && w.applyThenError ? { status: 'ERROR', transient: true } : r; },
  };
  const permissions: PermissionSchemeWritePort = {
    async readScheme() { const r = w.read(1); return r.status === 'OK' ? { status: 'OK', value: { exists: true, name: 'Default scheme', grantPresent: w.st[1].applied, holdersForPermission: 2, personHoldersForPermission: 0, grantsDigest: `${w.st[1].digestStr}:${w.st[1].rev}` } } : r; },
    async addGrant(_s, _g, key) { return w.write(1, key); }, async removeGrant() { throw new Error('remove not expected'); },
  };
  const roles: ProjectRoleWritePort = {
    async readRole() { const r = w.read(2); return r.status === 'OK' ? { status: 'OK', value: { exists: true, name: 'Developers', groupActorPresent: w.st[2].applied, groupActorCount: 2, personActorCount: 0, actorsDigest: `${w.st[2].digestStr}:${w.st[2].rev}` } } : r; },
    async addGroupActor(_p, _r, _g, key) { return w.write(2, key); }, async removeGroupActor() { throw new Error('remove not expected'); },
  };
  const snapshots = new FakeSnapshotStore(); snapshots.putParts(scopeDigestOf(C9_TENANT), buildC9Parts());
  const base = w.asWorld({ fields: fieldPort, permissions, roles, snapshots, snapshotPolicy: C9_POLICY, access: new FakeAccessPort() } as ConfigRestoreWritePort);
  void fieldNo;
  return { ...base, snapshots, get script() { return w.script; }, set script(v) { w.script = v; fieldScript = v; }, drift: (i) => { if (i === 0) field.fields.set('customfield_10001', { state: 'TRASHED', name: 'Renamed' }); else w.st[i].rev += 1; },
    applied: (i) => (i === 0 ? field.fields.get('customfield_10001')!.state === 'ACTIVE' : w.st[i].applied), setApplied: (i, v) => { if (i === 0) field.fields.set('customfield_10001', { state: v ? 'ACTIVE' : 'TRASHED', name: 'Field customfield_10001' }); else w.st[i].applied = v; },
    leakPerson: (i) => { if (i === 0) field.fields.set('customfield_10001', { state: 'TRASHED', name: 'x' }); w.st[i === 0 ? 1 : i].digestStr = 'someone@example.com'; },
    setLastHolder: () => undefined, get applyThenError() { return w.applyThenError; }, set applyThenError(v) { w.applyThenError = v; } };
}

export const FIXTURES: readonly Fixture[] = [
  { name: 'C5 permission scheme', engine: permissionSchemeEngine, flag: 'ENTERPRISE_WRITE_PERMISSION_SCHEME', actionName: 'PERMISSION_SCHEME', items: C5_ITEMS, cap: 3, refsOf: (n) => n, make: makeC5, verbs: { rollbackSteps: 3 } },
  { name: 'C6 project role actors', engine: projectRoleEngine, flag: 'ENTERPRISE_WRITE_PROJECT_ROLE_ACTORS', actionName: 'PROJECT_ROLE_ACTORS', items: C6_ITEMS, cap: 5, refsOf: (n) => n, make: makeC6, verbs: { rollbackSteps: 3 } },
  { name: 'C7 workflow and screen', engine: workflowScreenEngine, flag: 'ENTERPRISE_WRITE_WORKFLOW_SCREEN', actionName: 'WORKFLOW_SCREEN', items: C7_ITEMS, cap: 3, refsOf: (n) => n, make: makeC7, verbs: { rollbackSteps: 0 } },
  { name: 'C8 filter and dashboard shares', engine: filterDashboardEngine, flag: 'ENTERPRISE_WRITE_FILTER_DASHBOARD', actionName: 'FILTER_DASHBOARD', items: C8_ITEMS, cap: 10, refsOf: (n) => n, make: makeC8, verbs: { rollbackSteps: 3 } },
  { name: 'C9 configuration restore', engine: configRestoreEngine, flag: 'ENTERPRISE_WRITE_CONFIG_RESTORE', actionName: 'CONFIG_RESTORE', items: C9_ITEMS, context: C9_CONTEXT, forTenant: (w, tenantId) => { const parts = buildC9Parts({ tenantId }); w.snapshots!.putParts(scopeDigestOf(tenantId), parts); return contextOfSnapshot(parts.record); }, cap: 3, refsOf: (n) => n, make: makeC9, verbs: { rollbackSteps: 3 } },
];
