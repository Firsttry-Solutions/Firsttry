import '@forge/kvs';

const state = vi.hoisted(() => ({ fake: null as any, kv: new Map<string, unknown>(), legacyKeys: new Set<string>(), admin: true }));
const USERS = Array.from({ length: 5 }, (_, i) => ({ accountId: `acc-${i}`, displayName: `User ${i}`, accountType: 'atlassian', emailAddress: '' }));
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(url: string) {
  if (url.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: state.admin } } });
  if (url.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + url).searchParams.get('startAt')); return json(200, USERS.slice(s, s + 50)); }
  if (url.startsWith('/rest/api/3/project/search')) return json(200, { values: [{ id: '1', key: 'AAA', name: 'A', style: 'classic' }], total: 1 });
  if (url.startsWith('/rest/api/3/user/groups')) return json(200, [{ name: 'jira-software-users' }]);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = {
    get: vi.fn(async (k: string) => state.kv.get(k)),
    set: vi.fn(async (k: string, v: unknown) => { state.legacyKeys.add(k); state.kv.set(k, v); }),
    delete: vi.fn(async (k: string) => { state.kv.delete(k); }),
    query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })),
  };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.kv.get(k), set: async (k: string, v: unknown) => { state.kv.set(k, v); }, delete: async (k: string) => { state.kv.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });



import * as fs from 'node:fs';
import * as path from 'node:path';
import { KeyContractError, assertDocumentedKey, assertDocumentedValue, DOCUMENTED_KEY_CONTRACT } from '../__mocks__/kvs-fake';
import { tenantHash16, collectionPrefix, historicalFixedKeys, historicalByIdKey } from '../../src/status/collectionKeys';
import { legacyFamilyOfKey } from '../../src/infra/legacyStorageFamilies';

const CTX = { cloudId: 'cloud-store-1', installContext: 'ari:cloud:jira::site/cloud-store-1', accountId: 'admin-1' };
const H = tenantHash16('cloud-store-1');           // 3.0.0 tenant key = cloudId (no installationId in a Jira context)
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
const deleteAll = async () => {
  const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
  let r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
  for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await call('ft_deleteSnapshots_v1', { action: 'CONTINUE' });
  return { preview: p, result: r };
};
const inv: any = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../docs/hotfix/storage_writer_inventory_r77.json'), 'utf8'));
/** Every stored key must be explained by the inventory: a delete-all family, the governed/pointer/operational keys, or an approved exclusion. */
async function classify(key: string): Promise<string> {
  const { DELETE_ALL_PREFIXES, POINTER_KEYS } = await import('../../src/resolvers/ft_deleteSnapshots_v1');
  const fam = legacyFamilyOfKey(key); if (fam) return `FAMILY:${fam}`;
  if (DELETE_ALL_PREFIXES.some((p) => key.startsWith(p))) return 'GOVERNED';
  if ((POINTER_KEYS as readonly string[]).includes(key) || key === 'ft:chain:v2:head' || key === 'FT_SNAPSHOT_CHAIN_V1') return 'POINTER';
  if (key.startsWith('ft:delete:')) return 'OPERATIONAL';
  if (inv.writers.some((w: any) => w.deleteAllCoverage === 'EXCLUDED_BY_DESIGN' && w.sampleKeys.includes(key))) return 'EXCLUDED';
  return 'UNCLASSIFIED';
}
/** The deletion oracle: a result claiming completion while any record of an inventoried delete-all family or governed prefix is still stored is a false completion. */
async function falseCompletion(result: any, keys: string[]): Promise<string[]> {
  if (!(result?.status === 'DELETED' && result?.completeness === 'PROVEN')) return [];
  const left: string[] = [];
  for (const k of keys) { const c = await classify(k); if (c.startsWith('FAMILY:') || c === 'GOVERNED' || c === 'POINTER' || k.startsWith('t/')) left.push(k); }
  return left.filter((k) => k !== 'ft:delete:token:v1');
}
const KEEP = new Set(['ft:delete:token:v1']);
const seedHistorical = (o: { count?: unknown; latestId?: unknown; byId?: boolean; lastError?: boolean; hash?: string } = {}) => {
  const h = o.hash ?? H; const put = (k: string, v: unknown) => { state.kv.set(k, v); state.fake.track(k); };
  const [count, latest, at, ok, err] = historicalFixedKeys(h);
  const id = 'snap_0abc123';
  put(count, o.count ?? 1); put(latest, o.latestId ?? id); put(at, '2026-12-01T00:00:00.000Z'); put(ok, '2026-12-01T00:00:00.000Z');
  if (o.byId !== false) put(historicalByIdKey(h, typeof (o.latestId ?? id) === 'string' ? String(o.latestId ?? id) : id), { snapshotId: id });
  if (o.lastError) put(err, { stage: 'x' });
  return [...state.kv.keys()].filter((k) => k.startsWith('t/'));
};
beforeEach(() => { state.kv.clear(); state.legacyKeys.clear(); state.fake.reset(); state.admin = true; vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the test store enforces the documented Forge key contract', () => {
  it('quotes the documented regex, length, value size and depth', () => {
    expect(DOCUMENTED_KEY_CONTRACT.keyRegexSource).toBe('^(?!\\s+$)[a-zA-Z0-9:._\\s-#]+$');
    expect([DOCUMENTED_KEY_CONTRACT.maxKeyLength, DOCUMENTED_KEY_CONTRACT.maxValueBytes, DOCUMENTED_KEY_CONTRACT.maxObjectDepth]).toEqual([500, 240 * 1024, 31]);
  });
  it('accepts every character class the page allows', () => { for (const k of ['a', 'ft:ledger:v1', 'a.b_c-d#e f', 'A9:._-#', 'x'.repeat(500)]) expect(() => assertDocumentedKey('t', k)).not.toThrow(); });
  it('rejects slash, at-sign, pipe, bracket, empty, whitespace-only, over-long keys', () => { for (const k of ['t/abc/snapshots/count', 'a@b', 'a|b', 'a[0]', '', '   ', 'x'.repeat(501), 'ü']) expect(() => assertDocumentedKey('t', k), JSON.stringify(k)).toThrow(KeyContractError); });
  it('rejects an oversized value and an over-deep object', () => {
    expect(() => assertDocumentedValue('set', 'k', 'x'.repeat(240 * 1024 + 1))).toThrow(KeyContractError);
    let deep: any = 1; for (let i = 0; i < 32; i++) deep = { d: deep };
    expect(() => assertDocumentedValue('set', 'k', deep)).toThrow(KeyContractError);
    expect(() => assertDocumentedValue('set', 'k', { ok: [1, 2, { a: 'b' }] })).not.toThrow();
  });
  it('refuses a slash key on set, get, delete, batchDelete, entity operations, transactions and query prefix (writes always, reads unless historical reads are modelled)', async () => {
    const { kvs } = await import('@forge/kvs'); const k = 't/abc/snapshots/count';
    await expect(kvs.set(k, 1)).rejects.toThrow(KeyContractError);
    state.fake.setKeyContract({ historicalSlashReads: false });
    await expect(kvs.get(k)).rejects.toThrow(KeyContractError);
    await expect(kvs.delete(k)).rejects.toThrow(KeyContractError);
    await expect(kvs.batchDelete([{ key: k }])).rejects.toThrow(KeyContractError);
    await expect((kvs as any).entity('ftlock').set(k, { owner: 'o', generation: 1, acquiredAt: 1, expiresAt: 2, purpose: 'p' })).rejects.toThrow(KeyContractError);
    expect(() => (kvs as any).transact().set(k, 1)).toThrow(KeyContractError);
    expect(() => (kvs as any).query().where('key', k.slice(0, 5))).toThrow(KeyContractError);
    expect(state.fake.keyContractViolations().length).toBeGreaterThanOrEqual(7);
  });
  it('a historical-read model answers reads/deletes under t/ but NEVER accepts a write of such a key', async () => {
    const { kvs } = await import('@forge/kvs'); state.fake.setKeyContract({ historicalSlashReads: true });
    await expect(kvs.get('t/abc/snapshots/count')).resolves.toBeUndefined();
    await expect(kvs.set('t/abc/snapshots/count', 1)).rejects.toThrow(KeyContractError);
    await expect(kvs.get('u/abc')).rejects.toThrow(KeyContractError);
  });
  it('reset restores enforcement, so one test cannot weaken the store for the next', () => { state.fake.setKeyContract({ enforce: false }); state.fake.reset(); expect(state.fake.rules.enforce).toBe(true); });
});

describe('refreshNow writes only compliant keys and keeps its behaviour', () => {
  it('two refreshes: records under the compliant prefix, count 2, latest pointers, read-back, no violation, no slash key', async () => {
    const r1: any = await call('refreshNow'); const r2: any = await call('refreshNow');
    expect(r1.ok !== false && r2.ok !== false, JSON.stringify([r1, r2]).slice(0, 300)).toBe(true);
    const prefix = collectionPrefix(H);
    const keys = [...state.kv.keys()].filter((k) => k.startsWith('ft:collect:v1:'));
    expect(keys.length).toBeGreaterThanOrEqual(5);
    expect(keys.every((k) => k.startsWith(prefix + ':snapshots:'))).toBe(true);
    expect(state.kv.get(`${prefix}:snapshots:count`)).toBe(2);
    expect(typeof state.kv.get(`${prefix}:snapshots:latestId`)).toBe('string');
    expect(typeof state.kv.get(`${prefix}:snapshots:latestAtUtc`)).toBe('string');
    expect(typeof state.kv.get(`${prefix}:snapshots:lastSuccessUtc`)).toBe('string');
    expect(state.kv.get(`${prefix}:snapshots:byId:${state.kv.get(`${prefix}:snapshots:latestId`)}`)).toMatchObject({ schemaVersion: 1, tenantKeyHash: H });
    expect([...state.kv.keys()].some((k) => k.startsWith('t/'))).toBe(false);
    expect(state.fake.keyContractViolations()).toEqual([]);
  });
  it('every key the shipped refresh/status/dashboard/export/first-snapshot/panels/monitoring resolvers store is valid AND explained by the inventory (no undeclared family)', async () => {
    for (const [fk, pl] of [['refreshNow', {}], ['getStatusSnapshot', {}], ['ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' }], ['exportTrustSnapshot', {}], ['ensureFirstSnapshot', {}], ['ft_getEnterpriseSellabilityPanels_v1', {}], ['debugSnapshotState', {}]] as [string, any][]) await call(fk, pl);
    const keys = [...state.kv.keys()];
    expect(keys.length).toBeGreaterThan(8);
    const unexplained: string[] = []; for (const k of keys) { assertDocumentedKey('stored', k); if ((await classify(k)) === 'UNCLASSIFIED') unexplained.push(k); }
    expect(unexplained).toEqual([]);
    expect(state.fake.keyContractViolations()).toEqual([]);
  }, 60_000);
  it('negative control: a key from an undeclared writer is reported as UNCLASSIFIED', async () => { expect(await classify('zz:undeclared:writer:key')).toBe('UNCLASSIFIED'); expect(await classify(`ft:collect:v1:${H}:snapshots:count`)).toBe('FAMILY:COLLECTION_SNAPSHOTS'); });
  it('partial write: a failed metadata write fails the refresh loudly, persists lastError under a compliant key, and delete-all then removes everything', async () => {
    const { kvs } = await import('@forge/kvs'); const real = (kvs as any).set.bind(kvs);
    vi.spyOn(kvs as any, 'set').mockImplementation(async (k: string, v: unknown, o?: unknown) => { if (k.endsWith(':snapshots:count')) throw new Error('simulated platform failure'); return real(k, v, o); });
    const failed: any = await call('refreshNow'); expect(failed).toMatchObject({ ok: false, status: 'ERROR' });
    vi.restoreAllMocks();
    const keys = [...state.kv.keys()].filter((k) => k.startsWith('ft:collect:v1:'));
    expect(keys.some((k) => k.endsWith(':snapshots:lastError')), 'the failure was recorded, not swallowed').toBe(true);
    expect(keys.some((k) => k.includes(':snapshots:byId:')), 'the partial record exists (this is the partial-write case)').toBe(true);
    const { result } = await deleteAll();
    expect(await falseCompletion(result, [...state.kv.keys()])).toEqual([]);
    expect([...state.kv.keys()].filter((k) => k.startsWith('ft:collect:v1:'))).toEqual([]);
    expect(['DELETED', 'DELETED_IDENTIFIED']).toContain(result.status);
  }, 60_000);
  it('swallowed failure: a writer that catches the key-contract error still leaves the violation on record (the harness cannot be fooled)', async () => {
    const { kvs } = await import('@forge/kvs');
    try { await kvs.set('t/abc/snapshots/count', 1); } catch { /* a careless writer swallows the failure */ }
    expect(state.fake.keyContractViolations()).toEqual([{ op: 'set', key: 't/abc/snapshots/count' }]);
  });
});

describe('delete-all covers the refreshNow namespace', () => {
  it('refreshNow then delete-all: DELETED/PROVEN and no collection key remains (this is the Hotfix4 defect, closed)', async () => {
    await call('refreshNow'); await call('refreshNow');
    expect([...state.kv.keys()].filter((k) => k.startsWith('ft:collect:v1:')).length).toBeGreaterThanOrEqual(5);
    const { preview, result } = await deleteAll();
    expect(preview).toMatchObject({ status: 'PREVIEW', completeness: 'PROVEN', legacyKeyProbe: 'CLEAR' });
    expect(result).toMatchObject({ status: 'DELETED', completeness: 'PROVEN', legacyKeyProbe: 'CLEAR' });
    expect([...state.kv.keys()].filter((k) => !KEEP.has(k) && k.startsWith('ft:collect:v1:'))).toEqual([]);
    expect(await falseCompletion(result, [...state.kv.keys()])).toEqual([]);
  }, 60_000);
  it('negative control: the false-completion oracle fires when a result claims PROVEN while a record of a declared family is left', async () => {
    const fake = { status: 'DELETED', completeness: 'PROVEN' };
    expect(await falseCompletion(fake, [`ft:collect:v1:${H}:snapshots:count`])).toEqual([`ft:collect:v1:${H}:snapshots:count`]);
    expect(await falseCompletion(fake, ['t/abc/snapshots/count'])).toEqual(['t/abc/snapshots/count']);
    expect(await falseCompletion({ status: 'DELETED_IDENTIFIED', completeness: 'IDENTIFIED_ONLY' }, [`ft:collect:v1:${H}:snapshots:count`])).toEqual([]);
  });
  it('a collection record written after the review is outside the authorisation: never DELETED while it stands', async () => {
    await call('refreshNow');
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    await call('refreshNow');   // appears after the preview
    let r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await call('ft_deleteSnapshots_v1', { action: 'CONTINUE' });
    expect(r.status).not.toBe('DELETED'); expect(r.completeness).not.toBe('PROVEN');
  }, 60_000);
});

describe('historical slash keys written by 3.0.0 (direct-read probe, never a prefix query, never a blind delete)', () => {
  it('no historical record: the probe is CLEAR and the deletion may be PROVEN', async () => {
    const { preview, result } = await deleteAll();
    expect(preview.legacyKeyProbe).toBe('CLEAR'); expect(result).toMatchObject({ status: 'DELETED', completeness: 'PROVEN' });
  });
  it('exactly one historical refresh (count 1, byId named by latestId): all six keys are deleted and the result may be PROVEN', async () => {
    const seeded = seedHistorical(); expect(seeded.length).toBe(5);
    const { preview, result } = await deleteAll();
    expect(preview.legacyKeyProbe).toBe('KNOWN_COMPLETE'); expect(result).toMatchObject({ status: 'DELETED', completeness: 'PROVEN', legacyKeyProbe: 'KNOWN_COMPLETE' });
    expect([...state.kv.keys()].filter((k) => k.startsWith('t/'))).toEqual([]);
  });
  it('several historical refreshes (count above 1): the named records are deleted but older ids cannot be named, so the outcome is typed non-PROVEN', async () => {
    seedHistorical({ count: 3 });
    const { preview, result } = await deleteAll();
    expect(preview.legacyKeyProbe).toBe('UNVERIFIABLE'); expect(preview.completeness).toBe('IDENTIFIED_ONLY');
    expect(result).toMatchObject({ status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_RECORDS_NOT_PROVEN', completeness: 'IDENTIFIED_ONLY' });
    expect(result.status).not.toBe('DELETED');
  });
  it('a historical lastError record (a failed run may have left an unnamed byId record): typed non-PROVEN', async () => {
    seedHistorical({ lastError: true });
    const { result } = await deleteAll();
    expect(result.status).toBe('DELETED_IDENTIFIED'); expect(result.completeness).toBe('IDENTIFIED_ONLY');
  });
  it('a malformed latestId is never turned into a key: typed non-PROVEN', async () => {
    seedHistorical({ latestId: '../../etc', byId: false });
    const { result } = await deleteAll();
    expect(result.status).toBe('DELETED_IDENTIFIED'); expect(state.fake.keyContractViolations()).toEqual([]);
  });
  it('the platform REFUSES reads of the historical keys: never DELETED/PROVEN; the refusal is recorded, no slash key is written or listed', async () => {
    await call('refreshNow');
    state.fake.setKeyContract({ historicalSlashReads: false });
    const { preview, result } = await deleteAll();
    expect(preview.legacyKeyProbe).toBe('UNVERIFIABLE'); expect(preview.completeness).toBe('IDENTIFIED_ONLY');
    expect(result).toMatchObject({ ok: true, status: 'DELETED_IDENTIFIED', completeness: 'IDENTIFIED_ONLY' });
    expect(['LEGACY_RECORDS_NOT_PROVEN', 'LEGACY_SLASH_KEYS_NOT_VERIFIABLE']).toContain(result.reasonCode);
    expect([...state.kv.keys()].filter((k) => k.startsWith('ft:collect:v1:'))).toEqual([]);
    const v = state.fake.keyContractViolations(); expect(v.length).toBeGreaterThan(0);
    expect(v.every((x: any) => x.key.startsWith('t/') && (x.op === 'get'))).toBe(true);   // only direct reads of the five fixed keys (plus none by prefix, none delete, none write)
  }, 60_000);
  it('a deletion of a historical key the platform refuses is PARTIAL, never DELETED', async () => {
    const seeded = seedHistorical(); state.fake.failDelete.add(seeded.find((k) => k.endsWith('/count'))!);
    const { result } = await deleteAll();
    expect(result.status).not.toBe('DELETED'); expect(result.ok).not.toBe(true);
    expect(state.kv.has(seeded.find((k) => k.endsWith('/count'))!)).toBe(true);
    state.fake.failDelete.clear();
  }, 60_000);
  it('a historical record that appears after the review is not authorised and blocks DELETED', async () => {
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    seedHistorical();
    let r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect(r.reasonCode).toBe('CONFIRMATION_STALE'); expect(r.status).not.toBe('DELETED');
    expect([...state.kv.keys()].some((k) => k.startsWith('t/'))).toBe(true);
  });
  it('a deletion job opened by code that never probed (no probe record) can finish but is never PROVEN', async () => {
    await call('refreshNow');
    for (let i = 0; i < 130; i++) { const k = `audit_snapshot:index:bulk-${i}`; state.kv.set(k, { i }); state.fake.track(k); }   // more than one invocation's batch, so the job stays open
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    expect(state.kv.get('ft:delete:token:v1')).toMatchObject({ legacySlash: 'CLEAR' });
    let r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect(r.status, 'the job must still be open for this control to mean anything').toBe('IN_PROGRESS');
    const job: any = state.kv.get('ft:delete:job:v1'); expect(job.legacySlash).toBe('CLEAR'); delete job.legacySlash; delete job.legacyHashes; state.kv.set('ft:delete:job:v1', job);
    for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await call('ft_deleteSnapshots_v1', { action: 'CONTINUE' });
    expect(r.status).toBe('DELETED_IDENTIFIED'); expect(r.completeness).toBe('IDENTIFIED_ONLY'); expect(r.reasonCode).toBe('LEGACY_SLASH_KEYS_NOT_VERIFIABLE');
  }, 60_000);
});
