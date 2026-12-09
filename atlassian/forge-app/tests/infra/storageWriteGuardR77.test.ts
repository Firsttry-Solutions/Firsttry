/**
 * R77 STORAGE WRITE GUARD hostile tests. The guard checks every persistent write key against the storage registry AT THE WRITE, independent of any inventory scan.
 *  - an undeclared key is introduced through EACH write path (set, setSecret, batchSet, entity.set, transact.set plain and entity, legacy storage API) and must be detected (STRICT: throws before storing; DETECT: counted + bounded log);
 *  - templated keys are caught (`<tenant>:phase6_…` is declared, `<tenant>:phase7_…` is not; `statusSnapshot:<t>` is declared, `statusSnapshotX:<t>` is not);
 *  - declared keys pass untouched (return values, fluent chaining, stored value);
 *  - the log never carries a value or the tail of a key.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { guardStorageClient, installStorageWriteGuard, setGuardMode, setGuardLogSink, guardStats, resetGuardStats, defaultGuardMode, UndeclaredStorageWriteError, MAX_LOGGED_SHAPES } from '../../src/infra/storageWriteGuard';
import { isDeclaredWrite, writeShape, DECLARED_ENTITY_NAMES, FTJOB_CONTROL_IDS, FTLOCK_RECORD_IDS } from '../../src/domain/enterprise/storageWritePolicy';
import { CONTROL_LOGICAL_KEYS } from '../../src/infra/enterprise/entityStore';
import { SCAN_LOCK_ID } from '../../src/infra/kvlock';
import { LICENCE_LEASE_ID } from '../../src/infra/enterprise/licenceCoordination';
import { KEY_FAMILIES, GOVERNANCE_ENTITY_PREFIXES } from '../../src/domain/enterprise/storageKeys';
import { ALL_SECRET_KEYS } from '../../src/domain/enterprise/deletionCoverage';

type Rec = { op: string; key: unknown; entity?: unknown };
function makeClient() {
  const calls: Rec[] = [];
  const mk = (): any => {
    const tx: any = { set(key: unknown, _v: unknown, entity?: any) { calls.push({ op: 'tx.set', key, entity: entity?.entityName }); return tx; }, delete() { return tx; }, async execute() { calls.push({ op: 'tx.execute', key: null }); } };
    return tx;
  };
  const client: any = {
    async set(key: unknown, v: unknown) { calls.push({ op: 'set', key }); return v === 'RET' ? 'returned' : undefined; },
    async setSecret(key: unknown) { calls.push({ op: 'setSecret', key }); },
    async batchSet(items: any[]) { for (const i of items) calls.push({ op: 'batchSet', key: i.key }); return { successfulKeys: items.length }; },
    entity(name: string) { return { async set(key: unknown) { calls.push({ op: 'entity.set', key, entity: name }); }, async get() { return undefined; } }; },
    transact: mk,
    async get() { return undefined; },
  };
  return { client, calls };
}
const T = 'cloud-store-1';
const UNDECLARED = ['unregistered:probe', 'statusSnapshotX:t1', `${T}:phase7_snapshot:x`, 'ft:gov:v1:newfamily:abc', 'FT_BASELINE_V2', 'ecl.audit.actionz.1', ''];
const DECLARED = ['statusSnapshot:tenant1', `${T}:phase6_snapshot:s1`, `${T}:phase6_snapshot_run:r1`, 'snapshot_lock:t:daily:2026-12-01', 'FT_BASELINE_V1', 'FT_ATTESTATION_LEDGER_V1', 'ft:ledger:v1', 'ft:ledger:v1:site:head', 'audit_snapshot:record:c:id',
  'ft:lifecycle:v1:t:installationId', 'ft:verify:v1:t', 'ecl.audit.actions.2026.abc', 'ecl.drift.ack.d1', 'phase4:timeline:c1', 'phase2:metrics:c1', 'ft:v565:job:status:j1', `${KEY_FAMILIES.SCHEDULE_RUN.prefix}x`, 'ft:delete:token:v1', 'phase2.config.webhooks', 'snapshot:meta:t1'];

beforeEach(() => { setGuardMode('STRICT'); resetGuardStats(); setGuardLogSink(() => undefined); });
afterEach(() => { setGuardMode(null); setGuardLogSink(null); });

describe('policy: declared vs undeclared keys (pure)', () => {
  it.each(DECLARED)('declared plain key %s passes', (k) => expect(isDeclaredWrite({ kind: 'KVS', key: k })).toBe(true));
  it.each(UNDECLARED)('undeclared plain key "%s" is caught', (k) => expect(isDeclaredWrite({ kind: 'KVS', key: k })).toBe(false));
  it('non-string keys are undeclared', () => { for (const k of [undefined, null, 5, {}, []]) expect(isDeclaredWrite({ kind: 'KVS', key: k })).toBe(false); });
  it('secret keys: every registered generation key passes, an unknown secret key is caught', () => {
    for (const k of ALL_SECRET_KEYS) expect(isDeclaredWrite({ kind: 'SECRET', key: k }), k).toBe(true);
    expect(isDeclaredWrite({ kind: 'SECRET', key: 'ft:v565:tenantSecret:abc' })).toBe(false); expect(isDeclaredWrite({ kind: 'SECRET', key: 'some:secret' })).toBe(false);
  });
  it('entity writes: declared entity + declared record shape pass; an undeclared entity name or record id is caught', () => {
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftlock', key: 'scan' })).toBe(true); expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftlock', key: 'licrefresh' })).toBe(true);
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftlock', key: 'other' })).toBe(false);
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftjob', key: 'job:job_abc12345' })).toBe(true); expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftjob', key: 'flags' })).toBe(true);
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftjob', key: 'junk' })).toBe(false); expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftjob', key: 'job:' })).toBe(false);
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftgov', key: `${GOVERNANCE_ENTITY_PREFIXES[0]}x1` })).toBe(true);
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftgov', key: `${KEY_FAMILIES.CAMPAIGN.prefix}x1` }), 'a plain-KVS family is not an ftgov cell').toBe(false);
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftnew', key: 'x' })).toBe(false); expect(isDeclaredWrite({ kind: 'ENTITY', key: 'scan' })).toBe(false);
  });
  it('TRACK C: the privacy account register control id (acctreg) is a declared ftjob write, and a look-alike id is not', () => {
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftjob', key: 'acctreg' })).toBe(true); expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftjob', key: 'acctreg2' })).toBe(false);
  });
  it('the entity constants equal the manifest, the entity store and the lease modules (a drift fails here)', () => {
    const m: any = parse(readFileSync(join(__dirname, '../../manifest.yml'), 'utf8'));
    expect([...DECLARED_ENTITY_NAMES].sort()).toEqual(m.app.storage.entities.map((e: any) => e.name).sort());
    expect(FTLOCK_RECORD_IDS).toEqual([SCAN_LOCK_ID, LICENCE_LEASE_ID]);
    expect([...FTJOB_CONTROL_IDS].sort()).toEqual(CONTROL_LOGICAL_KEYS.map((k) => k.slice(KEY_FAMILIES.CONTROL_RECORD.prefix.length)).map((n) => ({ installation: 'control', flags: 'flags', roles: 'roles', identity: 'identity', auditors: 'auditors', sigkeys: 'sigkeys', auditret: 'auditret', acctreg: 'acctreg' } as Record<string, string>)[n]).sort());
  });
});

describe('STRICT: an undeclared key is rejected through every write path BEFORE anything is stored', () => {
  const paths: Array<[string, (c: any) => Promise<unknown>]> = [
    ['set', (c) => c.set('unregistered:probe', { v: 1 })],
    ['setSecret', (c) => c.setSecret('unregistered:secret', 'x')],
    ['batchSet', (c) => c.batchSet([{ key: 'statusSnapshot:ok', value: 1 }, { key: 'unregistered:batch', value: 2 }])],
    ['entity(declared name).set undeclared record', (c) => c.entity('ftlock').set('rogue', { owner: 'x' })],
    ['entity(undeclared name).set', (c) => c.entity('ftrogue').set('scan', { owner: 'x' })],
    ['transact().set plain key', async (c) => { await c.transact().set('unregistered:tx', { v: 1 }).execute(); }],
    ['transact().set entity record', async (c) => { await c.transact().set('rogue', { v: 1 }, { entityName: 'ftjob' }).execute(); }],
    ['transact() chained after a declared set', async (c) => { await c.transact().set('statusSnapshot:ok', 1).set('unregistered:chain', 2).execute(); }],
  ];
  it.each(paths)('%s', async (_n, f) => {
    const { client, calls } = makeClient(); guardStorageClient(client, () => 'STRICT');
    await expect(f(client)).rejects.toBeInstanceOf(UndeclaredStorageWriteError);
    expect(calls.filter((c) => /unregistered|rogue/.test(String(c.key))), 'nothing undeclared reached the store').toEqual([]);
    expect(guardStats().undeclared).toBe(1);
  });
  it('the legacy @forge/api storage client is guarded the same way (set, setSecret, entity)', async () => {
    const { client, calls } = makeClient(); guardStorageClient(client, () => 'STRICT');
    await expect(client.set('legacy:undeclared', 1)).rejects.toThrow(/FT_UNDECLARED_STORAGE_WRITE/); await expect(client.setSecret('legacy:secret', 1)).rejects.toThrow();
    await expect(client.entity('ftgov').set('ft:gov:v1:cmp:x', 1)).rejects.toThrow(); expect(calls).toEqual([]);
  });
});

describe('declared keys pass untouched', () => {
  it('values and return values pass through; a fluent transaction keeps chaining; templated declared keys pass', async () => {
    const { client, calls } = makeClient(); guardStorageClient(client, () => 'STRICT');
    expect(await client.set('x:ignored-never-checked-as-return', 'RET').catch(() => 'threw')).toBe('threw');   // undeclared -> throws (control)
    for (const k of DECLARED) await client.set(k, 'RET');
    expect(calls.filter((c) => c.op === 'set').map((c) => c.key)).toEqual(DECLARED);
    expect(await client.set('statusSnapshot:t', 'RET')).toBe('returned');
    await client.transact().set('statusSnapshot:a', 1).set(`${T}:phase6_snapshot:b`, 2).set('flags', 3, { entityName: 'ftjob' }).execute();
    expect(calls.filter((c) => c.op === 'tx.set').length).toBe(3);
    await client.entity('ftlock').set('scan', {}); await client.batchSet([{ key: 'ft:ledger:v1', value: 1 }]);
    await client.setSecret(ALL_SECRET_KEYS[0], 'x');
    expect(guardStats().undeclared).toBe(1);
  });
  it('installing twice does not double-wrap (idempotent)', async () => {
    const { client, calls } = makeClient(); expect(installStorageWriteGuard([client])).toBe(1); expect(installStorageWriteGuard([client])).toBe(0);
    await client.set('statusSnapshot:t', 1); expect(calls.length).toBe(1); expect(guardStats().checked).toBe(1);
  });
});

describe('DETECT (production default): the write proceeds, the counter is bounded, the log carries no person or value data', () => {
  it('counts, logs one line per shape, and stores the value', async () => {
    const lines: string[] = []; setGuardLogSink((l) => lines.push(l)); setGuardMode('DETECT');
    const { client, calls } = makeClient(); guardStorageClient(client, () => 'DETECT');
    await client.set('someunknown:557058:alice@example.com:secret-tail', { secretValue: 'VALUE-XYZ' }); await client.set('someunknown:other', 1); await client.setSecret('othersecret:1', 2);
    await new Promise((r) => setTimeout(r, 5));   // the marker write is asynchronous
    expect(calls.filter((c) => c.key !== 'ft:guard:undeclared:v1').map((c) => c.op)).toEqual(['set', 'set', 'setSecret']);
    expect(calls.some((c) => c.key === 'ft:guard:undeclared:v1'), 'DETECT records the undeclared-write marker').toBe(true);
    const s = guardStats(); expect(s.undeclared).toBe(3); expect(s.byShape).toEqual({ 'KVS:someunknown': 2, 'SECRET:othersecret': 1 });
    expect(lines.length).toBe(2);
    const joined = lines.join('\n'); for (const forbidden of ['alice', 'example.com', 'VALUE-XYZ', 'secret-tail', '557058']) expect(joined).not.toContain(forbidden);
    expect(JSON.parse(lines[0].replace('[FT_STORAGE_GUARD] ', ''))).toEqual({ code: 'UNDECLARED_WRITE', shape: 'KVS:someunknown', mode: 'DETECT' });
  });
  it('the counter and the log are bounded: past MAX_LOGGED_SHAPES distinct shapes there is one overflow line and no growth', async () => {
    const lines: string[] = []; setGuardLogSink((l) => lines.push(l));
    const { client } = makeClient(); guardStorageClient(client, () => 'DETECT');
    for (let i = 0; i < MAX_LOGGED_SHAPES + 50; i++) await client.set(`undeclaredspace${i}:k`, 1);
    expect(Object.keys(guardStats().byShape).length).toBe(MAX_LOGGED_SHAPES); expect(guardStats().overflow).toBe(50); expect(lines.length).toBe(MAX_LOGGED_SHAPES + 1);
  });
  it('identifier-looking first tokens are masked in the shape', () => {
    expect(writeShape({ kind: 'KVS', key: '0123456789abcdef0123456789abcdef:x' })).toBe('KVS:<id>'); expect(writeShape({ kind: 'KVS', key: 'user12345678:x' })).toBe('KVS:<id>');
    expect(writeShape({ kind: 'ENTITY', entityName: 'ftrogue', key: 'k' })).toBe('ENTITY:ftrogue:k'); expect(writeShape({ kind: 'KVS', key: '' })).toBe('KVS:<invalid-key>');
  });
  it('mode defaults: test = STRICT, production = DETECT, override honoured', () => {
    expect(defaultGuardMode({ VITEST: '1' })).toBe('STRICT'); expect(defaultGuardMode({ NODE_ENV: 'test' })).toBe('STRICT'); expect(defaultGuardMode({})).toBe('DETECT');
    expect(defaultGuardMode({ FT_STORAGE_GUARD: 'off', VITEST: '1' })).toBe('OFF'); expect(defaultGuardMode({ FT_STORAGE_GUARD: 'strict' })).toBe('STRICT'); expect(defaultGuardMode({ FT_STORAGE_GUARD: 'detect', VITEST: '1' })).toBe('DETECT');
  });
  it('OFF performs no check', async () => {
    setGuardMode('OFF'); const { client, calls } = makeClient(); guardStorageClient(client, () => 'OFF'); await client.set('anything:goes', 1); expect(calls.length).toBe(1); expect(guardStats().checked).toBe(0);
  });
});

describe('every manifest function entry installs the guard (a new handler cannot ship unguarded)', () => {
  it('the handler modules named by manifest.yml are exactly the three guarded entries', () => {
    const SRC = join(__dirname, '../../src'); const m: any = parse(readFileSync(join(SRC, '../manifest.yml'), 'utf8')); const mods = new Set<string>();
    const c = (o: any): void => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'handler' && typeof v === 'string') mods.add(v.split('.')[0]); else c(v); } }; c(m);
    expect([...mods].sort()).toEqual(['enterprise/consumer', 'enterprise/scheduled', 'gadget-resolver']);
    for (const mod of mods) expect(readFileSync(join(SRC, `${mod}.ts`), 'utf8'), mod).toMatch(/import ['"](\.\.?\/)+infra\/storageWriteGuard\.install['"]/);
  });
});
