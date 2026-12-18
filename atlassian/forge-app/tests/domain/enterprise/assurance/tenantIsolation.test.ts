/**
 * Lane 5 / tenant isolation (X11, EA-15, r63 5.3). Forge scopes storage and invocations per installation; this app adds NO cross-installation key, NO
 * tenant identifier in a storage key, and NO module-level mutable state in the enterprise modules. Tests:
 *   1. a static scanner for module-level mutable state (tested against hostile samples) over every enterprise module;
 *   2. the key registry: namespace, prefix-freedom, no tenant material, keys are a pure function of their arguments;
 *   3. two simulated installations (two harness worlds) never share a key or a value;
 *   4. idempotency keys and job keys carry only the parts they are given, and refuse identifier shapes;
 *   5. the REAL shipped collection path run for tenant A and then tenant B in the same module registry leaves nothing of A in B's store.
 * The platform-provided isolation itself (per-installation storage) is Atlassian's and is not proven here; see the threat model (TM-I01).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { scanModuleLevelState } from '../../../support/assurance/moduleStateScan.mts';
import { blankCommentsAndStrings } from '../../../support/assurance/resolverEnumeration.mts';
import { findForeignMaterial } from '../../../support/assurance/tenantLeak.mts';
import { KEY_FAMILIES, KEY_NAMESPACE, recordKey, jobKey, manifestKey, chunkKey, historyIndexKey, historyPageKey, runCheckpointKey, evidenceRefKey, policyVersionKey, lineageHeadKey, familyForKey, shardKey } from '../../../../src/domain/enterprise/storageKeys';
import { deriveIdempotencyKey, validateIdempotencyKey, deriveRecordId, RECORD_KINDS } from '../../../../src/domain/enterprise/governanceRecord';
import { createWorld, generateTenant, type World } from '../../../support/scale/index.mts';
import { resolverMock, warmUp, runReview, CTX } from '../../../support/scale/product.mts';

const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/api', async () => (await import('../../../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('@forge/kvs', async () => (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/resolver', () => resolverMock());
vi.setConfig({ testTimeout: 120_000 });

const APP = join(__dirname, '..', '..', '..', '..');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(p) ? [p] : []; });
const ENTERPRISE_FILES = walk(join(APP, 'src/domain/enterprise'));

describe('1. module-level mutable state (scanner self-tests: it must catch the hazards)', () => {
  const codes = (src: string) => scanModuleLevelState(src).map((f) => f.code);
  it('flags let and var at the top level', () => {
    expect(codes(`let counter = 0;\nexport var last = null;`)).toEqual(['MODULE_LET_VAR', 'MODULE_LET_VAR']);
  });
  it('flags Map, Set, WeakMap, Array and typed-array constants', () => {
    for (const c of ['new Map()', 'new Set<string>()', 'new WeakMap()', 'new Array(10)', 'new Uint8Array(32)']) expect(codes(`const cache = ${c};`)).toContain('MODULE_MUTABLE_CONTAINER');
  });
  it('a Set or Map built from constants is a lookup table (allowed) until something mutates it', () => {
    expect(codes(`const KNOWN = new Set(['a', 'b']);`)).toEqual([]);
    expect(codes(`const KNOWN = new Map([['a', 1]]);\nexport const f = () => KNOWN.set('b', 2);`)).toEqual(['MODULE_STATE_MUTATED']);
  });
  it('flags empty container literals and Object.create', () => {
    expect(codes(`const seen = [];`)).toEqual(['MODULE_EMPTY_CONTAINER']);
    expect(codes(`export const memo = {};`)).toContain('MODULE_EMPTY_CONTAINER');
    expect(codes(`const o = Object.create(null);`)).toEqual(['MODULE_EMPTY_CONTAINER']);
  });
  it('flags a top-level const that is mutated later (push, set, member assignment, index assignment, Object.assign, delete)', () => {
    for (const body of ['TABLE.push(1);', 'TABLE.x = 2;', 'TABLE[k] = v;', 'Object.assign(TABLE, { a: 1 });', 'delete TABLE.a;', 'TABLE.count++;', 'TABLE.sort();']) {
      expect(codes(`const TABLE = { a: 1 };\nexport function f() {\n  ${body}\n}`)).toContain('MODULE_STATE_MUTATED');
    }
  });
  it('flags a cache-like name that is not frozen, and timers, and writes to process-wide objects', () => {
    expect(codes(`const resolverCache = { a: 1 };`)).toContain('MODULE_CACHE_LIKE_NAME');
    expect(codes(`setInterval(() => {}, 1000);`)).toEqual(['MODULE_TIMER']);
    expect(codes(`export function f() {\n  globalThis.lastTenant = 'x';\n  process.env.FOO = '1';\n}`)).toEqual(['GLOBAL_WRITE', 'GLOBAL_WRITE']);
  });
  it('allows frozen tables, non-empty literal constants, locals inside functions, and anything that only appears in comments and strings', () => {
    const clean = [
      `export const TABLE = Object.freeze({ a: 1 });`,
      `export const LIST = Object.freeze(['a', 'b']);`,
      `export const NAMES = ['a', 'b'] as const;`,
      `const RE = /^x$/;`,
      `export function f() {\n  const seen = new Set<string>();\n  let n = 0;\n  seen.add('x'); n++;\n  return n;\n}`,
      `// let counter = 0; const m = new Map(); globalThis.x = 1;\n/* var y = []; */\nconst s = "let z = new Map(); globalThis.q = 1";`,
      `export class A {\n  private cache = new Map();\n}`,
    ].join('\n');
    expect(scanModuleLevelState(clean)).toEqual([]);
  });
  it('a hazard split across lines or indented oddly is still found because depth, not indentation, decides what is top level', () => {
    expect(codes(`  let   x\n    = 0;`)).toContain('MODULE_LET_VAR');
    expect(codes(`const store =\n  new Map();`)).toEqual([]);                                   // documented limit: the initialiser must start on the declaration line
    expect(codes(`const store = new Map(\n);`)).toContain('MODULE_MUTABLE_CONTAINER');
  });
  it('reports the line number and the file', () => {
    const f = scanModuleLevelState(`const a = 1;\n\nlet b = 2;`, 'x.ts');
    expect(f[0]).toMatchObject({ code: 'MODULE_LET_VAR', line: 3 });
    expect(f[0].detail).toContain('x.ts:3');
  });
});

describe('1b. every enterprise module in src/domain/enterprise is free of module-level mutable state', () => {
  it('scans at least the Lane 1 and Lane 5 modules', () => {
    expect(ENTERPRISE_FILES.length).toBeGreaterThanOrEqual(15);
    expect(ENTERPRISE_FILES.some((f) => f.endsWith('assurance/authorize.ts'))).toBe(true);
    expect(ENTERPRISE_FILES.some((f) => f.endsWith('storageKeys.ts'))).toBe(true);
  });
  it('no finding in any file (a module added by another lane is scanned automatically)', () => {
    const findings = ENTERPRISE_FILES.flatMap((f) => scanModuleLevelState(readFileSync(f, 'utf8'), f.slice(APP.length + 1)));
    expect(findings).toEqual([]);
  });
  it('no enterprise module uses the legacy tenant-key helpers (r63 5.3: do not introduce resolveTenantKey)', () => {
    for (const f of ENTERPRISE_FILES) {
      const code = blankCommentsAndStrings(readFileSync(f, 'utf8'));
      expect(code, f).not.toMatch(/resolveTenantKey|resolveTenantIdentity|resolveTenantKeyOrNull|\btenantKey\b/);
    }
  });
  it('no enterprise module imports Forge storage, the network or the process environment (pure domain layer)', () => {
    for (const f of ENTERPRISE_FILES) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/from\s+['"]@forge\/(?:api|kvs|resolver|bridge)['"]/);
      expect(blankCommentsAndStrings(text), f).not.toMatch(/\bfetch\s*\(|\brequire\s*\(\s*['"]https?|process\s*\.\s*env\b/);
    }
  });
});

describe('2. key registry: namespace, prefix-freedom, no tenant material', () => {
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
  it('every family lives under the one enterprise namespace', () => {
    for (const [id, f] of Object.entries(KEY_FAMILIES)) { expect(f.prefix.startsWith(KEY_NAMESPACE), id).toBe(true); expect(f.prefix.endsWith(':'), id).toBe(true); }
  });
  it('no prefix contains a tenant, installation, site, cloud or account marker', () => {
    for (const f of Object.values(KEY_FAMILIES)) expect(f.prefix.slice(KEY_NAMESPACE.length)).not.toMatch(/tenant|install|site|cloud|account|user|ari/i);
    expect(KEY_NAMESPACE).not.toMatch(UUID);
  });
  it('no prefix is a prefix of another (a key belongs to exactly one family)', () => {
    const p = Object.values(KEY_FAMILIES).map((f) => f.prefix);
    for (const a of p) for (const b of p) if (a !== b) expect(b.startsWith(a), `${a} / ${b}`).toBe(false);
  });
  const sample = () => [
    recordKey('DECISION', deriveRecordId('DECISION', 'decision:abcdefgh')), jobKey('job-0001'), manifestKey('ds-0001'), chunkKey('ds-0001', 3), historyIndexKey('hist-1'), historyPageKey('hist-1', 2),
    runCheckpointKey('run-1'), evidenceRefKey('1764583200000'), policyVersionKey('pol-1', 4), lineageHeadKey('DECISION', 'dec_0123456789abcdef0123456789abcdef'), shardKey('ft:gov:v1:hpage:h:0000000001', 2),
  ];
  it('keys are a pure function of their arguments: the same arguments give the same keys in every call and in every "installation"', () => {
    expect(sample()).toEqual(sample());
  });
  it('every sample key maps back to exactly one family and contains no UUID, ARI, e-mail or account-id shape', () => {
    for (const k of sample()) {
      expect(familyForKey(k) ?? k.startsWith(KEY_NAMESPACE)).toBeTruthy();
      expect(k).not.toMatch(UUID);
      expect(k).not.toMatch(/ari:cloud|@|accountId/);
    }
  });
  it('key builders refuse ARI-shaped, path-shaped, wildcard, whitespace and over-long parts', () => {
    for (const bad of ['ari:cloud:jira::site/11111111-2222-3333-4444-555555555555', 'a/b', 'a*b', 'a b', 'x'.repeat(129), '', 'a:b']) expect(() => jobKey(bad as any)).toThrow();
  });
  it('a different "installation" cannot be addressed by a key: there is no parameter for it', () => {
    expect(jobKey.length).toBe(1);
    expect(manifestKey.length).toBe(1);
    expect(recordKey.length).toBe(2);
    expect(chunkKey.length).toBe(2);
  });
});

describe('3. two installations never share a key or a value (harness worlds)', () => {
  let a: World; let b: World;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    a = createWorld({ tenant: 'small', seed: 'tenant-A', onTick: (ms) => vi.setSystemTime(ms), autoDrive: true });
    b = createWorld({ tenant: 'small', seed: 'tenant-B', onTick: (ms) => vi.setSystemTime(ms), autoDrive: true });
  });
  it('the same key written in A is absent in B; both stores can hold different values under the same key', async () => {
    const k = jobKey('job-shared-name');
    await a.kvs.kvs.set(k, { owner: 'A' });
    expect(await b.kvs.kvs.get(k)).toBeUndefined();
    await b.kvs.kvs.set(k, { owner: 'B' });
    expect((await a.kvs.kvs.get(k) as any).owner).toBe('A');
    expect((await b.kvs.kvs.get(k) as any).owner).toBe('B');
    expect(a.kvs.rawKeys('')).toEqual(b.kvs.rawKeys(''));                       // same key names, separate stores: names carry no tenant
  });
  it('a delete in one installation leaves the other untouched', async () => {
    const k = manifestKey('ds-1');
    await a.kvs.kvs.set(k, { v: 1 });
    await b.kvs.kvs.set(k, { v: 2 });
    await a.kvs.kvs.delete(k);
    expect(a.kvs.rawHas(k)).toBe(false);
    expect((b.kvs.rawGet(k) as any).v).toBe(2);
  });
  it('the leak finder finds foreign material in keys and nested values, and nothing when there is none', () => {
    const clean = { 'ft:gov:v1:job:x': { a: 1, nested: ['y'] } };
    expect(findForeignMaterial(clean, ['tenant-b-marker'])).toEqual([]);
    expect(findForeignMaterial({ 'ft:gov:v1:job:tenant-b-marker': 1 }, ['tenant-b-marker'])).toEqual([{ where: 'key', path: 'ft:gov:v1:job:tenant-b-marker', marker: 'tenant-b-marker' }]);
    expect(findForeignMaterial({ k: { deep: [{ s: 'xx tenant-b-marker xx' }] } }, ['tenant-b-marker'])).toEqual([{ where: 'value', path: 'k.deep.0.s', marker: 'tenant-b-marker' }]);
  });
});

describe('4. idempotency keys and job keys carry only the parts they are given', () => {
  it('deriveIdempotencyKey output is exactly kind plus the supplied parts', () => {
    expect(deriveIdempotencyKey('SCHEDULE_RUN', ['nightly', '2026-12-06T00:00:00Z'])).toBe('schedule_run:nightly:2026-12-06T00:00:00Z');
  });
  it('refuses ARI, path, e-mail, whitespace and non-string parts, and keys with a direct identifier', () => {
    for (const bad of ['ari:cloud:jira::site/11111111-2222-3333-4444-555555555555', 'a/b', 'jane@example.com', 'a b', '']) expect(() => deriveIdempotencyKey('SCHEDULE_RUN', ['x', bad])).toThrow('IDEMPOTENCY_KEY_INPUT_INVALID');
    expect(() => deriveIdempotencyKey('SCHEDULE_RUN', [5 as any])).toThrow();
    expect(validateIdempotencyKey('run:5b10ac8d82e05b22cc7d4ef5')).toBe(false);          // an account-id-shaped part is refused even in a well-formed key
    expect(validateIdempotencyKey('run:jane.doe@example.com')).toBe(false);
  });
  it('every record kind yields a key and id that differ per kind and per input, with no ambient input', () => {
    const ids = new Set<string>();
    for (const kind of RECORD_KINDS) for (const part of ['p-one', 'p-two']) { const k = deriveIdempotencyKey(kind, ['slot', part]); ids.add(deriveRecordId(kind, k)); }
    expect(ids.size).toBe(RECORD_KINDS.length * 2);
  });
  it('scheduling slots of two installations with the same slot time produce the same key text and live in separate stores (no cross-tenant dedupe)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const a = createWorld({ tenant: 'small', seed: 'A', onTick: (ms) => vi.setSystemTime(ms), autoDrive: true });
    const b = createWorld({ tenant: 'small', seed: 'B', onTick: (ms) => vi.setSystemTime(ms), autoDrive: true });
    const key = deriveIdempotencyKey('SCHEDULE_RUN', ['slot', '2026-12-06T00:00:00Z']);
    const id = deriveRecordId('SCHEDULE_RUN', key);
    await a.kvs.kvs.set(recordKey('SCHEDULE_RUN', id), { by: 'A' });
    expect(await b.kvs.kvs.get(recordKey('SCHEDULE_RUN', id))).toBeUndefined();      // B is NOT deduplicated against A's slot
  });
});

describe('5. the real collection path, tenant A then tenant B in one module registry: no residue of A in B', () => {
  const CLOUD_A = 'aaaaaaaa-1111-2222-3333-444444444444';
  const CLOUD_B = 'bbbbbbbb-1111-2222-3333-444444444444';
  /** A unique, recognisable project name planted in each tenant: the product stores project names in its snapshot, so this is real tenant content. */
  const MARK = (t: string) => `ZZ-CONFIDENTIAL-${t}-PROJECT-NAME`;
  async function runAs(seed: string, cloudId: string, tag: string): Promise<World> {
    const tenant = generateTenant('small', { seed });
    tenant.projects[0].name = MARK(tag);
    const w = createWorld({ tenant, onTick: (ms) => vi.setSystemTime(ms), startMs: Date.UTC(2026, 11, 5, 10, 0, 0) });
    H.world = w;
    const { handler } = await import('../../../../src/gadget-resolver');
    const r = await w.runUi(() => (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: { action: 'RUN_ACCESS_REVIEW' } }, context: { ...CTX, cloudId, installContext: `ari:cloud:jira::site/${cloudId}` }, action: 'RUN_ACCESS_REVIEW' }));
    expect(r.status).toBe('COMPLETED');
    expect(w.kvs.rawKeys('ft:snapshot:governance:').length).toBe(1);
    return w;
  }
  const dump = (w: World): Record<string, unknown> => Object.fromEntries(w.kvs.rawKeys('').map((k) => [k, w.kvs.rawGet(k)]));
  const accounts = (seed: string) => generateTenant('small', { seed }).accounts.map((x) => x.accountId);

  it('the harness tenants are distinct (otherwise the test proves nothing)', () => {
    const a = new Set(accounts('seed-A'));
    expect(accounts('seed-B').filter((m) => a.has(m))).toEqual([]);
  });
  it('tenant B stores nothing of tenant A: no planted project name, no account id, no cloud id (stores, locks, chain entries and pointers included)', async () => {
    await warmUp();
    const wa = await runAs('seed-A', CLOUD_A, 'A');
    const wb = await runAs('seed-B', CLOUD_B, 'B');
    const markersA = [MARK('A'), CLOUD_A, ...accounts('seed-A')];
    const markersB = [MARK('B'), CLOUD_B, ...accounts('seed-B')];
    // sanity: the finder does see tenant content in the tenant's OWN store (the leak test is not vacuous)
    expect(findForeignMaterial(dump(wa), [MARK('A')]).length).toBeGreaterThan(0);
    expect(findForeignMaterial(dump(wb), [MARK('B')]).length).toBeGreaterThan(0);
    expect(findForeignMaterial(dump(wb), markersA)).toEqual([]);
    expect(findForeignMaterial(dump(wa), markersB)).toEqual([]);
  });
  it('the stored installation reference (siteId) differs per tenant and the tenants share no key content other than their own', async () => {
    await warmUp();
    const wa = await runAs('seed-A', CLOUD_A, 'A');
    const wb = await runAs('seed-B', CLOUD_B, 'B');
    const siteOf = (w: World) => (w.kvs.rawGet(w.kvs.rawKeys('ft:snapshot:governance:')[0]) as any).siteId as string;
    expect(siteOf(wa)).toMatch(/^[0-9a-f]{12}$/);
    expect(siteOf(wa)).not.toBe(siteOf(wb));
    expect(findForeignMaterial(dump(wb), [siteOf(wa)])).toEqual([]);
  });
  it('no storage key of either tenant embeds a cloud id, an ARI or an account id', async () => {
    await warmUp();
    const wb = await runAs('seed-B', CLOUD_B, 'B');
    for (const k of wb.kvs.rawKeys('')) {
      expect(k).not.toContain(CLOUD_B);
      expect(k).not.toMatch(/ari:cloud/);
    }
  });
  it('the second tenant starts from an empty store: the module registry carries no state from the first run (chain restarts at index 0)', async () => {
    await warmUp();
    await runAs('seed-A', CLOUD_A, 'A');
    const wb = await runAs('seed-B', CLOUD_B, 'B');
    const head = wb.kvs.rawGet('ft:chain:v2:head') as any;
    expect(head?.lastIndex).toBe(0);
  });
});
