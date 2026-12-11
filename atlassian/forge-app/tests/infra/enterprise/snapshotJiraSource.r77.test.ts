/**
 * R77 snapshot SOURCE ADAPTER (fields, permissionSchemes, projectRoleActors) over a FAKE transport only: no network, no Forge import, SYNTHETIC data. BRANCH_PROVEN: nothing here was run against a Jira site.
 * Proves: descriptors equal what the restore capability itself builds (so a collected snapshot is accepted by the restore's own verifyContext), person data is counted-and-dropped or quarantined, coverage is honest
 * (403 -> NOT_PERMITTED, 429/5xx/malformed/thrown -> UNKNOWN, cuts -> PARTIAL), bounds hold, and the three datasets feed the existing collector -> store -> verifier chain.
 */
import { describe, it, expect } from 'vitest';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import type { HttpResponseLike } from '../../../src/domain/enterprise/collection/quotaGovernor';
import { createJiraSnapshotSource, composeSources, SNAPSHOT_SOURCE_LIMITS, SNAPSHOT_SOURCE_PATH_PATTERNS, type SnapshotReadPort } from '../../../src/infra/enterprise/snapshotJiraSource';
import { createKvConfigSnapshotStore, createSavedExtendedDatasetsSource } from '../../../src/infra/enterprise/configSnapshotStore';
import { fieldsDatasetOf, normalisePermissionSchemesBody, normaliseRoleActorsBody as normaliseRoleActorsBodyRaw } from '../../../src/domain/enterprise/writes/snapshotSourceNormalisers';
import { collectSnapshot } from '../../../src/domain/enterprise/writes/snapshotCollector';
import { loadAndVerifySnapshot } from '../../../src/domain/enterprise/writes/snapshotProvenance';
import { configRestoreSpec } from '../../../src/domain/enterprise/writes/configRestore';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { saveSnapshot, appendBatch, refOf } from '../../../src/infra/enterprise/inventoryStore';
import { buildInventoryPayload } from '../../../src/domain/enterprise/inventory/inventory';
import { pathAllowed } from '../../../src/infra/enterprise/extendedForgePort';
import { C9_POLICY, C9_SEED } from '../../support/r77/governedFixtures.mts';
const normaliseRoleActorsBody = (k: string, r: string, b: unknown) => normaliseRoleActorsBodyRaw(k, r, b, { user: 'atlassian-user-role-actor', group: 'atlassian-group-role-actor' });

class Kv implements KvStore {
  m = new Map<string, unknown>();
  async get(k: string) { await Promise.resolve(); return this.m.has(k) ? JSON.parse(JSON.stringify(this.m.get(k))) : undefined; }
  async set(k: string, v: unknown, o?: { failIfExists?: boolean }) { await Promise.resolve(); if (o?.failIfExists && this.m.has(k)) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' }); this.m.set(k, JSON.parse(JSON.stringify(v))); }
  async delete(k: string) { this.m.delete(k); }
  async list(p: string) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(p)).sort(), nextCursor: null }; }
}
const res = (status: number, body: unknown, retryAfter?: string): HttpResponseLike => ({ ok: status >= 200 && status < 300, status, headers: { get: (n: string) => (n === 'Retry-After' ? retryAfter ?? null : null) }, json: async () => { if (body === Symbol.for('throw')) throw new Error('bad json'); return body; } });
/** Fake transport: path -> response (or function); every call is recorded; any path not scripted is a 404. */
function fake(script: Record<string, HttpResponseLike | (() => HttpResponseLike)>) {
  const calls: string[] = []; const port: SnapshotReadPort = { async get(path) { calls.push(path); const s = script[path]; if (!s) return res(404, {}); return typeof s === 'function' ? s() : s; } };
  return { port, calls };
}
const T = 'tenant-A'; const SCOPE = scopeDigestOf(T); const NOW = Date.parse('2026-12-10T10:00:00Z');
const PS = '/rest/api/3/permissionscheme?expand=permissions';
const PS_OK = { permissionSchemes: [{ id: 10000, name: 'Default', permissions: [
  { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } }, { permission: 'ADMINISTER_PROJECTS', holder: { type: 'projectRole', parameter: '10002' } }, { permission: 'CREATE_ISSUES', holder: { type: 'applicationRole', parameter: 'jira-software' } },
  { permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } },   // listed twice: one object
  { permission: 'EDIT_ISSUES', holder: { type: 'user', parameter: 'SYN_account_1' } },   // a person: counted, dropped
] }] };
const searchPath = (n: number) => `/rest/api/3/project/search?startAt=${n}&maxResults=50`;
const roleActors = (groups: string[], users = 0) => ({ actors: [...groups.map((g) => ({ type: 'atlassian-group-role-actor', actorGroup: { name: g, groupId: g } })), ...Array.from({ length: users }, (_, i) => ({ type: 'atlassian-user-role-actor', actorUser: { accountId: `SYN_account_${i}` } }))] });
const rolesScript = (keys: string[], per: Record<string, string[]> = {}) => {
  const s: Record<string, HttpResponseLike> = { [searchPath(0)]: res(200, { values: keys.map((key) => ({ key })), isLast: true }) };
  for (const k of keys) { s[`/rest/api/3/project/${k}/role`] = res(200, { Developers: `https://x.invalid/rest/api/3/project/${k}/role/10002` }); s[`/rest/api/3/project/${k}/role/10002`] = res(200, roleActors(per[k] ?? ['devs'], 1)); }
  return s;
};
const source = (port: SnapshotReadPort, kv: Kv = new Kv(), over: object = {}) => createJiraSnapshotSource({ port: () => port, kv, nowMs: () => NOW, ...over });

describe('descriptors are exactly what the restore capability builds (so a collected snapshot can satisfy its own verifyContext)', () => {
  it('C2 field, C5 grant and C6 group actor: ref and descriptor equal the restore normaliser output', () => {
    const items = [{ component: 'C2_FIELD', item: { fieldId: 'customfield_10001' } }, { component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } } }, { component: 'C6_ROLE_ACTOR', item: { op: 'ADD_GROUP_ACTOR', projectKey: 'ALPHA', roleId: '10002', groupId: 'devs' } }];
    const n = configRestoreSpec.normalise({ items, context: { snapshotId: 'snap_0123456789abcdef', snapshotDigest: 'a'.repeat(64) } }); if ('code' in n) throw new Error(n.code);
    const want = new Map(n.items.map((i) => [i.ref, (i.change as unknown as { inner: unknown }).inner]));
    const f = fieldsDatasetOf([{ i: 'customfield_10001', n: 'Team', t: 'string', c: true, s: 1, x: 1, u: 'TRACKED', d: null, r: false }], 'COMPLETE', 'LOADED', '2026-12-10T08:00:00Z');
    const p = normalisePermissionSchemesBody(PS_OK)!; const r = normaliseRoleActorsBody('ALPHA', '10002', roleActors(['devs'], 2))!;
    const got = new Map([...f.objects, ...p.objects, ...r.objects].map((o) => [o.ref, o.descriptor]));
    for (const [ref, inner] of want) expect(got.get(ref), ref).toEqual(inner);
  });
});

describe('pure normalisers: person data is counted and dropped, nothing unreadable is invented', () => {
  it('permission schemes: group/role holders kept, duplicate folded, user holder counted and absent from the output, unknown holder type unreadable, names never read', () => {
    const n = normalisePermissionSchemesBody(PS_OK)!; expect(n.objects.map((o) => o.ref).sort()).toEqual(['C5_PERMISSION:permissionscheme:10000:ADMINISTER_PROJECTS:projectRole:10002', 'C5_PERMISSION:permissionscheme:10000:BROWSE_PROJECTS:group:team-a', 'C5_PERMISSION:permissionscheme:10000:CREATE_ISSUES:applicationRole:jira-software']);
    expect(n.personExcluded).toBe(1); expect(n.unreadable).toBe(0); expect(JSON.stringify(n)).not.toMatch(/SYN_account|Default/);
    const odd = normalisePermissionSchemesBody({ permissionSchemes: [{ id: 1, permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'reporter' } }, { permission: 'bad lower', holder: { type: 'group', parameter: 'g' } }, 'x', { holder: null }] }, 'junk', { id: 'x', permissions: 'no' }] })!;
    expect(odd.objects).toEqual([]); expect(odd.unreadable).toBe(6); expect(normalisePermissionSchemesBody({})).toBeNull(); expect(normalisePermissionSchemesBody(null)).toBeNull(); expect(normalisePermissionSchemesBody({ permissionSchemes: 'x' })).toBeNull();
  });
  it('role actors: group actors kept, user actors counted (accountId never read), unknown actor types unreadable, injected key shapes refused by the restore normaliser', () => {
    const n = normaliseRoleActorsBody('ALPHA', '10002', { actors: [...roleActors(['devs', 'devs', 'ops'], 3).actors, { type: 'atlassian-group-role-actor' }, { type: 'mystery-actor' }, 7] })!;
    expect(n.objects.map((o) => o.ref)).toEqual(['C6_ROLE_ACTOR:project:ALPHA:role:10002:group:devs', 'C6_ROLE_ACTOR:project:ALPHA:role:10002:group:ops']); expect(n.personExcluded).toBe(3); expect(n.unreadable).toBe(3); expect(JSON.stringify(n)).not.toContain('SYN_account');
    expect(normaliseRoleActorsBody('alpha', '10002', roleActors(['devs']))!.unreadable).toBe(1);   // an invalid project key never becomes an object
    expect(normaliseRoleActorsBody('ALPHA', '10002', { actors: 'x' })).toBeNull(); expect(normaliseRoleActorsBody('ALPHA', '10002', null)).toBeNull();
  });
  it('fields: custom fields only; incomplete inventory section, expired or failed lists, or a malformed id make the dataset incomplete', () => {
    const f = (i: string, c: boolean) => ({ i, n: 'n', t: 't', c, s: 0, x: 0, u: 'TRACKED' as const, d: null, r: false });
    expect(fieldsDatasetOf([f('customfield_1', true), f('summary', false)], 'COMPLETE', 'LOADED', 'T')).toMatchObject({ complete: true, objects: [{ ref: 'C2_FIELD:field:customfield_1', descriptor: { fieldId: 'customfield_1' } }] });
    expect(fieldsDatasetOf([f('customfield_1', true)], 'PARTIAL', 'LOADED', 'T').complete).toBe(false); expect(fieldsDatasetOf([f('customfield_1', true)], 'COMPLETE', 'RAW_EXPIRED', 'T').complete).toBe(false);
    expect(fieldsDatasetOf([f('customfield_1', true), f('custom/../x', true)], 'COMPLETE', 'LOADED', 'T').complete).toBe(false); expect(fieldsDatasetOf(null, 'COMPLETE', 'LOADED', 'T')).toMatchObject({ complete: false, objects: [] });
  });
});

describe('permissionSchemes over a fake transport: honest coverage', () => {
  it('COMPLETE with the person holder counted; the read is exactly one allow-listed GET', async () => {
    const t = fake({ [PS]: res(200, PS_OK) }); const out = await source(t.port).readDataset('permissionSchemes');
    expect(out).toMatchObject({ status: 'OK', value: { complete: true, personExcluded: 1, collectedAtUtc: '2026-12-10T10:00:00Z' } }); expect(t.calls).toEqual([PS]); expect(pathAllowed(PS)).toBe(true);
  });
  it('403 and 401 are FORBIDDEN (NOT_PERMITTED), never an empty list; 429 and 500 are transient errors; malformed, unreadable body and a thrown transport error are errors; an unreadable entry makes it incomplete', async () => {
    expect(await source(fake({ [PS]: res(403, {}) }).port).readDataset('permissionSchemes')).toEqual({ status: 'FORBIDDEN' });
    expect(await source(fake({ [PS]: res(401, {}) }).port).readDataset('permissionSchemes')).toEqual({ status: 'FORBIDDEN' });
    expect(await source(fake({ [PS]: res(429, {}, '30') }).port).readDataset('permissionSchemes')).toEqual({ status: 'ERROR', transient: true });
    expect(await source(fake({ [PS]: res(500, {}) }).port).readDataset('permissionSchemes')).toEqual({ status: 'ERROR', transient: true });
    expect(await source(fake({ [PS]: res(200, { nope: 1 }) }).port).readDataset('permissionSchemes')).toMatchObject({ status: 'ERROR' });
    expect(await source(fake({ [PS]: res(200, Symbol.for('throw')) }).port).readDataset('permissionSchemes')).toMatchObject({ status: 'ERROR' });
    expect(await source({ async get() { throw new Error('network'); } }).readDataset('permissionSchemes')).toMatchObject({ status: 'ERROR' });
    expect(await source(fake({ [PS]: res(200, { permissionSchemes: [{ id: 1, permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'reporter' } }] }] }) }).port).readDataset('permissionSchemes')).toMatchObject({ status: 'OK', value: { complete: false, objects: [] } });
  });
  it('more objects than the dataset bound is PARTIAL and cut at the bound', async () => {
    const perms = Array.from({ length: 2100 }, (_, i) => ({ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: `g${i}` } }));
    const out = await source(fake({ [PS]: res(200, { permissionSchemes: [{ id: 1, permissions: perms }] }) }).port).readDataset('permissionSchemes');
    expect(out).toMatchObject({ status: 'OK', value: { complete: false } }); expect((out as { value: { objects: unknown[] } }).value.objects).toHaveLength(2000);
  });
});

describe('projectRoleActors over a fake transport: bounded fan-out, honest coverage, person actors dropped', () => {
  it('COMPLETE over two projects; user actors counted; requests are the search, roles and role reads only, all allow-listed GETs', async () => {
    const t = fake(rolesScript(['ALPHA', 'BRAVO'], { ALPHA: ['devs'], BRAVO: ['ops', 'devs'] })); const out = await source(t.port).readDataset('projectRoleActors');
    expect(out).toMatchObject({ status: 'OK', value: { complete: true, personExcluded: 2 } }); expect((out as { value: { objects: { ref: string }[] } }).value.objects.map((o) => o.ref)).toEqual(['C6_ROLE_ACTOR:project:ALPHA:role:10002:group:devs', 'C6_ROLE_ACTOR:project:BRAVO:role:10002:group:ops', 'C6_ROLE_ACTOR:project:BRAVO:role:10002:group:devs']);
    expect(t.calls).toHaveLength(1 + 2 * 2); for (const c of t.calls) expect(pathAllowed(c), c).toBe(true);
    expect(SNAPSHOT_SOURCE_PATH_PATTERNS.length).toBe(4);
  });
  it('the first project role read refused (403) is FORBIDDEN as a whole (scope missing); a refusal after data was read is PARTIAL; search 403 is FORBIDDEN; search 500 UNKNOWN', async () => {
    const s403 = rolesScript(['ALPHA', 'BRAVO']); s403['/rest/api/3/project/ALPHA/role'] = res(403, {}); expect(await source(fake(s403).port).readDataset('projectRoleActors')).toEqual({ status: 'FORBIDDEN' });
    const mid = rolesScript(['ALPHA', 'BRAVO']); mid['/rest/api/3/project/BRAVO/role'] = res(403, {}); expect(await source(fake(mid).port).readDataset('projectRoleActors')).toMatchObject({ status: 'OK', value: { complete: false } });
    expect(await source(fake({ [searchPath(0)]: res(403, {}) }).port).readDataset('projectRoleActors')).toEqual({ status: 'FORBIDDEN' }); expect(await source(fake({ [searchPath(0)]: res(500, {}) }).port).readDataset('projectRoleActors')).toMatchObject({ status: 'ERROR' });
    expect(await source(fake({ [searchPath(0)]: res(200, { nope: 1 }) }).port).readDataset('projectRoleActors')).toMatchObject({ status: 'ERROR' });
  });
  it('one unreadable role, a bad role url or a malformed project key makes it PARTIAL, never COMPLETE', async () => {
    const a = rolesScript(['ALPHA', 'BRAVO']); a['/rest/api/3/project/BRAVO/role/10002'] = res(500, {}); expect(await source(fake(a).port).readDataset('projectRoleActors')).toMatchObject({ status: 'OK', value: { complete: false } });
    const b = rolesScript(['ALPHA']); b['/rest/api/3/project/ALPHA/role'] = res(200, { Developers: 'not-a-url' }); expect(await source(fake(b).port).readDataset('projectRoleActors')).toMatchObject({ status: 'OK', value: { complete: false } });
    const c = rolesScript(['ALPHA']); c[searchPath(0)] = res(200, { values: [{ key: 'ALPHA' }, { key: '../etc' }, { key: 5 }], isLast: true }); expect(await source(fake(c).port).readDataset('projectRoleActors')).toMatchObject({ status: 'OK', value: { complete: false } });
  });
  it('bounds: project paging stops at the page limit (PARTIAL), requests stop at the request budget (PARTIAL), the deadline stops reads (PARTIAL)', async () => {
    const many = (n: number, off: number) => Array.from({ length: n }, (_, i) => ({ key: `P${String(off + i).padStart(3, '0')}` }));
    const s: Record<string, HttpResponseLike> = { [searchPath(0)]: res(200, { values: many(50, 0), isLast: false }), [searchPath(50)]: res(200, { values: many(50, 50), isLast: false }), [searchPath(100)]: res(200, { values: many(50, 100), isLast: false }) };
    const t = fake(s); const out = await source(t.port).readDataset('projectRoleActors'); expect(t.calls.filter((c) => c.includes('/project/search'))).toHaveLength(SNAPSHOT_SOURCE_LIMITS.maxProjectPages); expect(out).toMatchObject({ status: 'OK', value: { complete: false } });
    let clock = NOW; const slow = rolesScript(['ALPHA', 'BRAVO', 'CHARLIE']); const t2 = fake(slow); const late = createJiraSnapshotSource({ port: () => ({ async get(p) { clock += 10_000; return t2.port.get(p); } }), kv: new Kv(), nowMs: () => clock, deadlineMs: NOW + 15_000 });
    expect(await late.readDataset('projectRoleActors')).toMatchObject({ status: 'OK', value: { complete: false } }); expect(t2.calls.length).toBeLessThan(10);
  });
  it('a group named like an email address is refused by the restore normaliser (unreadable) and never stored; the dataset becomes PARTIAL', async () => {
    const t = fake(rolesScript(['ALPHA'], { ALPHA: ['devs', 'bob@example.com'] })); const kv = new Kv(); const store = createKvConfigSnapshotStore(kv, true, () => Date.parse('2026-12-10T10:00:00Z'));
    const r = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_1', snapshotId: 'snap_00000000000000a1', datasets: ['projectRoleActors'], source: source(t.port, kv), sink: store, signer: { seedHex: C9_SEED, generation: 1 } });
    expect(r).toMatchObject({ ok: true, coverage: { projectRoleActors: 'PARTIAL' }, personEntriesExcluded: 1, objectsStored: 1 }); expect(JSON.stringify([...kv.m])).not.toMatch(/bob@|SYN_account/);
  });
});

describe('fields: reuse of the existing inventory (no second field reader)', () => {
  async function inventory(kv: Kv, fields: object[], complete = true) {
    const id = 'ds_00000000000000000000000000000001'; const b = await appendBatch(kv, id, fields, 0); if (!b.ok) throw new Error('chunks');
    const r = await saveSnapshot(kv, { clientRequestId: 'inv-req-0001', nowIso: '2026-12-10T08:00:00Z', build: (seq) => buildInventoryPayload({ seq, runId: null, runContentHash: null, accounts: null, groupNames: null, fields: { complete, reason: complete ? null : 'PAGE_LIMIT', unreadable: 0, readCount: fields.length, dataset: refOf(id, b.refs) }, trashed: null }) });
    if (r.status !== 'CREATED') throw new Error(JSON.stringify(r));
  }
  const fe = (i: string, c: boolean) => ({ i, n: 'Field', t: 'string', c, s: 1, x: 1, u: 'TRACKED', d: null, r: false });
  it('no inventory yet is NOT_FOUND (coverage UNKNOWN), never an empty COMPLETE list; a COMPLETE inventory yields the custom fields dated by the inventory time; a PARTIAL one is incomplete', async () => {
    const kv = new Kv(); const t = fake({}); expect(await source(t.port, kv).readDataset('fields')).toEqual({ status: 'NOT_FOUND' }); expect(t.calls).toEqual([]);   // fields never touch the transport
    await inventory(kv, [fe('customfield_10001', true), fe('customfield_10002', true), fe('summary', false)]);
    expect(await source(t.port, kv).readDataset('fields')).toMatchObject({ status: 'OK', value: { complete: true, collectedAtUtc: '2026-12-10T08:00:00Z', objects: [{ ref: 'C2_FIELD:field:customfield_10001' }, { ref: 'C2_FIELD:field:customfield_10002' }] } }); expect(t.calls).toEqual([]);
    const kv2 = new Kv(); await inventory(kv2, [fe('customfield_10001', true)], false); expect(await source(t.port, kv2).readDataset('fields')).toMatchObject({ status: 'OK', value: { complete: false } });
    const kv3 = new Kv(); await inventory(kv3, [fe('customfield_10001', true)]); for (const k of [...kv3.m.keys()].filter((x) => /chunk|dch|:ds_/.test(x))) kv3.m.delete(k); expect(await source(t.port, kv3).readDataset('fields')).toMatchObject({ status: 'OK', value: { complete: false } });   // chunks expired: incomplete, not empty-complete
  });
  it('an unknown dataset id is NOT_FOUND', async () => { expect(await source(fake({}).port).readDataset('workflows')).toEqual({ status: 'NOT_FOUND' }); });
});

describe('end to end: source -> collector -> durable store -> the restore capability\'s own provenance verification', () => {
  it('a signed snapshot of all three datasets is accepted by configRestoreSpec.verifyContext for the very items it holds; a tampered stored payload and an unsigned snapshot are refused', async () => {
    const kv = new Kv(); const id = 'snap_00000000000000b1'; const store = createKvConfigSnapshotStore(kv, true, () => Date.parse('2026-12-10T10:00:00Z'));
    const bId = 'ds_00000000000000000000000000000002'; const b = await appendBatch(kv, bId, [{ i: 'customfield_10001', n: 'Team', t: 'string', c: true, s: 1, x: 1, u: 'TRACKED', d: null, r: false }], 0); if (!b.ok) throw new Error('x');
    await saveSnapshot(kv, { clientRequestId: 'inv-req-0002', nowIso: '2026-12-10T09:00:00Z', build: (seq) => buildInventoryPayload({ seq, runId: null, runContentHash: null, accounts: null, groupNames: null, fields: { complete: true, reason: null, unreadable: 0, readCount: 1, dataset: refOf(bId, b.refs) }, trashed: null }) });
    const t = fake({ [PS]: res(200, PS_OK), ...rolesScript(['ALPHA'], { ALPHA: ['devs'] }) }); const src = composeSources(source(t.port, kv), createSavedExtendedDatasetsSource(kv));
    const run = (snapshotId: string, signed: boolean) => collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_b', snapshotId, datasets: ['fields', 'permissionSchemes', 'projectRoleActors'], source: src, sink: store, signer: signed ? { seedHex: C9_SEED, generation: 1 } : undefined });
    const r = await run(id, true); expect(r).toMatchObject({ ok: true, provenance: 'SIGNED', coverage: { fields: 'COMPLETE', permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' }, collectedAtUtc: '2026-12-10T09:00:00Z', objectsStored: 5, personEntriesExcluded: 2 });   // oldest dataset time = the inventory's
    if (!r.ok) throw new Error('x');
    const items = [{ component: 'C2_FIELD', item: { fieldId: 'customfield_10001' } }, { component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } } }, { component: 'C6_ROLE_ACTOR', item: { op: 'ADD_GROUP_ACTOR', projectKey: 'ALPHA', roleId: '10002', groupId: 'devs' } }];
    const n = configRestoreSpec.normalise({ items, context: { snapshotId: id, snapshotDigest: r.digest } }); if ('code' in n) throw new Error(n.code);
    const port = { snapshots: store, snapshotPolicy: C9_POLICY } as never; const now = Date.parse('2026-12-10T10:00:00Z');
    expect(await configRestoreSpec.verifyContext!(port, T, now, n.context, n.items)).toMatchObject({ ok: true });
    // hostile: a stored chunk is swapped for another valid-looking descriptor with its item digest AND chunk hash recomputed by the attacker -> refused (typed), because the manifest digest is sealed in the signed header
    const ck = [...kv.m.keys()].find((k) => k.includes(id) && k.includes(':c:'))!; const text = kv.m.get(ck) as string; const env = JSON.parse(text); const evil = { fieldId: 'customfield_99999' };
    const { descriptorDigestOf } = await import('../../../src/domain/enterprise/writes/snapshotProvenance');
    const i = env.items.findIndex((x: any) => x.ref === 'C2_FIELD:field:customfield_10001'); env.items[i] = { ref: env.items[i].ref, descriptor: evil, descriptorDigest: descriptorDigestOf(SCOPE, env.items[i].ref, evil) }; kv.m.set(ck, JSON.stringify(env));
    const fresh = { snapshots: createKvConfigSnapshotStore(kv, true, () => now), snapshotPolicy: C9_POLICY } as never;   // a new store instance (one invocation): nothing cached
    expect(await configRestoreSpec.verifyContext!(fresh, T, now, n.context, n.items)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH' });
    // unsigned: stored and listable, but never restorable
    const u = await run('snap_00000000000000b2', false); expect(u).toMatchObject({ ok: true, provenance: 'UNSIGNED_COMPARISON_ONLY' }); if (!u.ok) throw new Error('x');
    const n2 = configRestoreSpec.normalise({ items, context: { snapshotId: 'snap_00000000000000b2', snapshotDigest: u.digest } }); if ('code' in n2) throw new Error(n2.code);
    expect(await configRestoreSpec.verifyContext!(port, T, now, n2.context, n2.items)).toMatchObject({ ok: false });
    expect(await loadAndVerifySnapshot(store, { tenantId: 'tenant-B', snapshotId: id, snapshotDigest: r.digest, nowMs: now, policy: C9_POLICY, requirements: [] })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
  });
  it('a restore dataset that was refused by Jira is stored as NOT_PERMITTED coverage with zero objects: the snapshot can never be restored from it', async () => {
    const kv = new Kv(); const store = createKvConfigSnapshotStore(kv, true); const t = fake({ [PS]: res(403, {}) });
    const r = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: T, environment: 'staging', runId: 'run_c', snapshotId: 'snap_00000000000000c1', datasets: ['permissionSchemes', 'projectRoleActors'], source: source(t.port, kv), sink: store });
    expect(r).toMatchObject({ ok: false, code: 'NO_DATASET_READABLE' }); expect([...kv.m.keys()]).toEqual([]);   // nothing readable: nothing stored (no empty snapshot posing as one)
  });
});
