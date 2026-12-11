/**
 * Lane 1 / GovernanceRecord: envelope for append-only governance records (schemaVersion, recordId, supersedes pointer, caller-supplied time,
 * idempotency rules, canonical JSON + sha256 content hash, chain-compatible payload, unknown-field rejection).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  RECORD_KINDS, GOVERNANCE_RECORD_SCHEMA_VERSION, createGovernanceRecord, validateGovernanceRecord, validateIdempotencyKey, deriveIdempotencyKey,
  deriveRecordId, appendRecord, verifyLineage, toChainPayload, chainPayloadHash, chainHashOf, toChainEntry,
  type GovernanceRecord, type RecordKind,
} from '../../../src/domain/enterprise/governanceRecord';
import { NO_ACTOR, derivePseudonym } from '../../../src/domain/enterprise/actorRef';
import { canonicalJson, sha256Hex } from '../../../src/domain/enterprise/canonical';
import { testHmac, RAW_ACCOUNT_IDS, RAW_EMAIL } from '../../__mocks__/enterprise-fixtures';
import { appendToChain, readChain, verifyChainLinks, GENESIS_HASH } from '../../../src/governance/hashChain';
import { SNAPSHOT_SCHEMA_VERSION, RULESET_VERSION } from '../../../src/governance/snapshotSchema';

const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-02T10:00:00.000Z';
const mk = (over: Record<string, unknown> = {}): GovernanceRecord => {
  const r = createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:finding-1:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: { outcome: 'ACCEPT_RISK', findingId: 'F1' }, ...over } as any);
  if (!r.ok) throw new Error('fixture invalid: ' + r.errors.join(','));
  return r.value;
};

describe('record kinds and envelope', () => {
  it('declares exactly the nine governance kinds', () => {
    expect([...RECORD_KINDS]).toEqual(['SCHEDULE_RUN', 'POLICY_EVAL', 'CAMPAIGN', 'REVIEW_ITEM', 'DECISION', 'APPROVAL', 'EXCEPTION', 'REMEDIATION', 'VERIFICATION']);
  });
  it('builds a frozen, hashed record whose id derives from kind + idempotency key', () => {
    const r = mk();
    expect(r.schemaVersion).toBe(GOVERNANCE_RECORD_SCHEMA_VERSION);
    expect(r.recordId).toBe(deriveRecordId('DECISION', 'decision:finding-1:v1'));
    expect(r.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.supersedes).toBeNull();
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.payload)).toBe(true);
    expect(() => { (r.payload as any).outcome = 'DEFER'; }).toThrow();
  });
  it('is deterministic: same input, same bytes and hash; no hidden clock or randomness', () => {
    expect(canonicalJson(mk())).toBe(canonicalJson(mk()));
    expect(mk().contentHash).toBe(mk().contentHash);
  });
  it('the content hash is sha256 of canonical JSON of everything except the actor and the hash itself', () => {
    const r = mk();
    const { contentHash, actor, ...rest } = r as any;
    expect(contentHash).toBe(sha256Hex(canonicalJson(rest)));
  });
  it('payload key order does not change the hash', () => {
    const a = mk({ payload: { a: 1, b: { x: 1, y: 2 } } });
    const b = mk({ payload: { b: { y: 2, x: 1 }, a: 1 } });
    expect(a.contentHash).toBe(b.contentHash);
  });
  it('different payload or time changes the hash', () => {
    expect(mk().contentHash).not.toBe(mk({ payload: { outcome: 'DEFER', findingId: 'F1' } }).contentHash);
    expect(mk().contentHash).not.toBe(mk({ createdAtUtc: T1 }).contentHash);
  });
  it('re-validating a stored (JSON round-tripped) record accepts it and returns an equal record', () => {
    const r = mk();
    const v = validateGovernanceRecord(JSON.parse(JSON.stringify(r)));
    expect(v.ok && v.value.contentHash).toBe(r.contentHash);
  });
});

describe('validation: hostile and malformed input', () => {
  const base = () => JSON.parse(JSON.stringify(mk()));
  it.each([
    ['unknown top-level field', (r: any) => { r.extra = 1; }],
    ['unknown kind', (r: any) => { r.kind = 'PAYMENT'; }],
    ['wrong schemaVersion', (r: any) => { r.schemaVersion = 2; }],
    ['recordId not derived from kind+key', (r: any) => { r.recordId = 'dc_' + '0'.repeat(32); }],
    ['tampered payload (hash mismatch)', (r: any) => { r.payload.outcome = 'DEFER'; }],
    ['tampered hash', (r: any) => { r.contentHash = 'f'.repeat(64); }],
    ['missing createdAtUtc', (r: any) => { delete r.createdAtUtc; }],
    ['non-UTC time', (r: any) => { r.createdAtUtc = '2026-12-01T10:00:00+02:00'; }],
    ['date-only time', (r: any) => { r.createdAtUtc = '2026-12-01'; }],
    ['impossible calendar date', (r: any) => { r.createdAtUtc = '2026-13-45T00:00:00.000Z'; }],
    ['payload is an array', (r: any) => { r.payload = []; }],
    ['payload is a string', (r: any) => { r.payload = 'x'; }],
    ['missing actor', (r: any) => { delete r.actor; }],
    ['actor with extra field', (r: any) => { r.actor = { kind: 'NONE', ref: null, displayName: 'x' }; }],
    ['self supersede', (r: any) => { r.supersedes = { recordId: r.recordId, contentHash: 'a'.repeat(64) }; }],
    ['malformed supersedes pointer', (r: any) => { r.supersedes = { recordId: 'x' }; }],
  ])('rejects %s', (_n, mutate) => {
    const r = base(); mutate(r);
    expect(validateGovernanceRecord(r).ok).toBe(false);
  });
  it.each([null, undefined, 5, 'x', [], true])('rejects non-object input %s', (x) => {
    expect(validateGovernanceRecord(x as any).ok).toBe(false);
  });
  it('rejects payloads that are not JSON-safe (undefined, NaN, Infinity, Date, function, bigint, class instance, symbol key)', () => {
    class X { a = 1; }
    for (const p of [{ a: undefined }, { a: NaN }, { a: Infinity }, { a: new Date() }, { a: () => 1 }, { a: 1n }, { a: new X() }, { a: new Map() }]) {
      expect(createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: p as any }).ok).toBe(false);
    }
  });
  it('rejects circular payloads and excessive nesting', () => {
    const c: any = { a: 1 }; c.self = c;
    expect(createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: c }).ok).toBe(false);
    let deep: any = { v: 1 }; for (let i = 0; i < 40; i++) deep = { n: deep };
    expect(createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: deep }).ok).toBe(false);
  });
  it('rejects __proto__ / constructor / prototype keys in the payload', () => {
    const p = JSON.parse('{"__proto__": {"admin": true}}');
    expect(createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: p }).ok).toBe(false);
    expect(createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: { constructor: 1 } }).ok).toBe(false);
  });
  it('rejects payloads that embed an Atlassian account id or an e-mail address (identifiers never enter a record)', () => {
    for (const bad of [...RAW_ACCOUNT_IDS, RAW_EMAIL, `reviewed by ${RAW_EMAIL}`]) {
      const r = createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: { note: bad } });
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain(bad);
    }
  });
  it('rejects a payload over the value-size budget', () => {
    const big = { blob: 'x'.repeat(250 * 1024) };
    const r = createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: big });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.join(' ')).toContain('RECORD_TOO_LARGE');
  });
  it('rejects a raw account id placed in the actor field', () => {
    for (const id of RAW_ACCOUNT_IDS) {
      const r = createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: { kind: 'PSEUDONYM', ref: id } as any, payload: {} });
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain(id);
    }
  });
  it('per-kind payload validators can narrow the payload and their errors are surfaced', () => {
    const only = { DECISION: (p: any) => (typeof p.outcome === 'string' ? [] : ['PAYLOAD_OUTCOME_REQUIRED']) } as any;
    const ok = mk();
    expect(validateGovernanceRecord(JSON.parse(JSON.stringify(ok)), { payloadValidators: only }).ok).toBe(true);
    const bad = createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: T0, actor: NO_ACTOR, payload: { z: 1 } }, { payloadValidators: only });
    expect(!bad.ok && bad.errors).toContain('PAYLOAD_OUTCOME_REQUIRED');
  });
});

describe('idempotency key rules', () => {
  it.each(['decision:finding-1:v1', 'run:nightly:2026-12-01T00:00:00Z', 'a'.repeat(128)])('accepts %s', (k) => expect(validateIdempotencyKey(k)).toBe(true));
  it.each(['', 'short', 'has space in it', 'a'.repeat(129), 'tab\there1', 'new\nline123', 'emoji-😀-key1', '../../key1234', 5 as any, null as any])('rejects %s', (k) => expect(validateIdempotencyKey(k)).toBe(false));
  it('deriveIdempotencyKey joins validated parts deterministically and refuses empty or unsafe parts', () => {
    expect(deriveIdempotencyKey('SCHEDULE_RUN', ['nightly', '2026-12-01T00:00:00Z'])).toBe('schedule_run:nightly:2026-12-01T00:00:00Z');
    expect(() => deriveIdempotencyKey('SCHEDULE_RUN', [])).toThrow();
    expect(() => deriveIdempotencyKey('SCHEDULE_RUN', ['has space'])).toThrow();
    expect(() => deriveIdempotencyKey('SCHEDULE_RUN', ['a:b' + RAW_EMAIL])).toThrow();
  });
  it('the same key under two kinds yields two different record ids', () => {
    expect(deriveRecordId('DECISION', 'same-key-1234')).not.toBe(deriveRecordId('APPROVAL', 'same-key-1234'));
  });
});

describe('append-only semantics (appendRecord)', () => {
  let h: GovernanceRecord[];
  beforeEach(() => { h = []; });
  const pointer = (r: GovernanceRecord) => ({ recordId: r.recordId, contentHash: r.contentHash });

  it('appends a new record', () => {
    const r = mk();
    const a = appendRecord(h, r);
    expect(a).toEqual({ status: 'APPENDED', record: r });
  });
  it('replaying the same idempotency key with identical content returns the stored record and writes nothing', () => {
    const r = mk(); h.push(r);
    const a = appendRecord(h, mk());
    expect(a.status).toBe('REPLAY');
    expect((a as any).record).toBe(r);
  });
  it('a duplicate idempotency key with different content is a conflict, never an overwrite', () => {
    h.push(mk());
    const a = appendRecord(h, mk({ payload: { outcome: 'DEFER', findingId: 'F1' } }));
    expect(a).toMatchObject({ status: 'REFUSED', code: 'IDEMPOTENCY_KEY_CONFLICT' });
    expect(h).toHaveLength(1);
  });
  it('the same key under a different kind is a different record (no cross-kind collision)', () => {
    h.push(mk());
    expect(appendRecord(h, mk({ kind: 'APPROVAL' })).status).toBe('APPENDED');
  });
  it('supersession points to the exact previous record and hash; the original is untouched', () => {
    const first = mk(); h.push(first);
    const before = canonicalJson(first);
    const second = mk({ idempotencyKey: 'decision:finding-1:v2', createdAtUtc: T1, supersedes: pointer(first), payload: { outcome: 'REMEDIATION_PLANNED', findingId: 'F1' } });
    expect(appendRecord(h, second).status).toBe('APPENDED');
    expect(canonicalJson(first)).toBe(before);
    expect(Object.isFrozen(first)).toBe(true);
  });
  it('refuses a supersedes pointer whose target is not in the history (truncated history)', () => {
    const first = mk();
    const second = mk({ idempotencyKey: 'decision:finding-1:v2', createdAtUtc: T1, supersedes: pointer(first) });
    expect(appendRecord([], second)).toMatchObject({ status: 'REFUSED', code: 'SUPERSEDES_TARGET_MISSING' });
  });
  it('refuses a supersedes pointer with the wrong content hash (superseding a different version of the record)', () => {
    const first = mk(); h.push(first);
    const second = mk({ idempotencyKey: 'decision:finding-1:v2', createdAtUtc: T1, supersedes: { recordId: first.recordId, contentHash: '0'.repeat(64) } });
    expect(appendRecord(h, second)).toMatchObject({ status: 'REFUSED', code: 'SUPERSEDES_HASH_MISMATCH' });
  });
  it('refuses superseding a record of another kind', () => {
    const first = mk(); h.push(first);
    const second = mk({ kind: 'APPROVAL', idempotencyKey: 'approval-1-key', createdAtUtc: T1, supersedes: pointer(first) });
    expect(appendRecord(h, second)).toMatchObject({ status: 'REFUSED', code: 'SUPERSEDES_KIND_MISMATCH' });
  });
  it('refuses a fork: a record that was already superseded cannot be superseded twice', () => {
    const first = mk(); h.push(first);
    const second = mk({ idempotencyKey: 'decision:finding-1:v2', createdAtUtc: T1, supersedes: pointer(first) }); h.push(second);
    const fork = mk({ idempotencyKey: 'decision:finding-1:v3', createdAtUtc: T1, supersedes: pointer(first) });
    expect(appendRecord(h, fork)).toMatchObject({ status: 'REFUSED', code: 'SUPERSEDES_ALREADY_SUPERSEDED' });
  });
  it('refuses a record older than the one it supersedes (time regression)', () => {
    const first = mk({ createdAtUtc: T1 }); h.push(first);
    const second = mk({ idempotencyKey: 'decision:finding-1:v2', createdAtUtc: T0, supersedes: pointer(first) });
    expect(appendRecord(h, second)).toMatchObject({ status: 'REFUSED', code: 'TIME_REGRESSION' });
  });
  it('refuses to append onto a history that contains a tampered record', () => {
    const first = JSON.parse(JSON.stringify(mk())); first.payload.outcome = 'DEFER';
    expect(appendRecord([first], mk({ idempotencyKey: 'decision:other:v1' }))).toMatchObject({ status: 'REFUSED', code: 'HISTORY_INVALID' });
  });
  it('refuses an invalid candidate', () => {
    expect(appendRecord(h, { nope: true } as any)).toMatchObject({ status: 'REFUSED', code: 'INVALID_RECORD' });
  });
  it('does not mutate the history array it was given', () => {
    const r = mk(); h.push(r); const snapshot = canonicalJson(h);
    appendRecord(h, mk({ idempotencyKey: 'decision:finding-9:v1' }));
    expect(canonicalJson(h)).toBe(snapshot);
  });
});

describe('verifyLineage: detects truncation and forks in stored history', () => {
  const pointer = (r: GovernanceRecord) => ({ recordId: r.recordId, contentHash: r.contentHash });
  const a = mk();
  const b = mk({ idempotencyKey: 'decision:finding-1:v2', createdAtUtc: T1, supersedes: pointer(a) });
  const c = mk({ idempotencyKey: 'decision:finding-1:v3', createdAtUtc: '2026-12-03T10:00:00.000Z', supersedes: pointer(b) });
  it('a complete chain of supersession verifies', () => expect(verifyLineage([a, b, c])).toEqual({ ok: true, problems: [] }));
  it('a missing middle record is reported as a dangling pointer', () => {
    const r = verifyLineage([a, c]);
    expect(r.ok).toBe(false);
    expect(r.problems).toContain('DANGLING_SUPERSEDES:' + c.recordId);
  });
  it('a duplicated record id is reported', () => expect(verifyLineage([a, a]).problems).toContain('DUPLICATE_RECORD_ID:' + a.recordId));
  it('a fork is reported', () => {
    const f = mk({ idempotencyKey: 'decision:finding-1:v9', createdAtUtc: T1, supersedes: pointer(a) });
    expect(verifyLineage([a, b, f]).problems).toContain('FORK:' + a.recordId);
  });
  it('a tampered record is reported', () => {
    const t = JSON.parse(JSON.stringify(b)); t.payload.outcome = 'DEFER';
    expect(verifyLineage([a, t, c]).ok).toBe(false);
  });
});

describe('chain compatibility (existing hash chain is NOT modified)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z')); });
  const snap = (generatedUtc: string) => ({ users: [], roles: [], permissions: [], workflows: [], appInstalls: [], generatedUtc, schemaVersion: SNAPSHOT_SCHEMA_VERSION, ruleSetVersion: RULESET_VERSION, siteId: 'synthetic' });

  it('chainHashOf reproduces, bit for bit, the hash that production appendToChain computes for the same payload', async () => {
    const p = snap('2026-12-01T09:00:00.000Z');
    const e = await appendToChain(p, '2026-12-01T09:00:01.000Z');
    expect(e.snapshotHash).toBe(chainPayloadHash(p as any));
    expect(e.chainHash).toBe(chainHashOf(GENESIS_HASH, p as any));
  });
  it('governance records form a chain that the production verifyChainLinks accepts', () => {
    const recs = [mk(), mk({ idempotencyKey: 'decision:finding-2:v1' }), mk({ idempotencyKey: 'decision:finding-3:v1' })];
    let prev = GENESIS_HASH as string;
    const chain = recs.map((r, i) => { const e = toChainEntry(r, { chainIndex: i, previousHash: prev, appendedUtc: T0 }); prev = e.chainHash; return e; });
    expect(verifyChainLinks({ chain, lastHash: prev })).toEqual({ verified: true, length: 3, failure: null });
    expect(chain[0].snapshotHash).toBe(chainPayloadHash(toChainPayload(recs[0])));
  });
  it('tampering with a record breaks the link recomputation', () => {
    const r = mk(); const e = toChainEntry(r, { chainIndex: 0, previousHash: GENESIS_HASH, appendedUtc: T0 });
    const t = JSON.parse(JSON.stringify(r)); t.payload.outcome = 'DEFER';
    expect(chainHashOf(GENESIS_HASH, toChainPayload(t))).not.toBe(e.chainHash);
  });
  it('the chained payload contains no actor: identity can be removed without changing any hash or breaking any link', () => {
    const withActor = mk({ actor: derivePseudonym('acct-placeholder-1', testHmac()) });
    const without = mk({ actor: NO_ACTOR });
    expect(JSON.stringify(toChainPayload(withActor))).not.toContain('actor');
    expect(withActor.contentHash).toBe(without.contentHash);
    const e1 = toChainEntry(withActor, { chainIndex: 0, previousHash: GENESIS_HASH, appendedUtc: T0 });
    const e2 = toChainEntry(without, { chainIndex: 0, previousHash: GENESIS_HASH, appendedUtc: T0 });
    expect(e1.chainHash).toBe(e2.chainHash);
  });
  it('documents the current limit: the existing appendToChain still accepts only snapshot payloads (G06 kind switch is later work)', async () => {
    const before = (await readChain())?.chain.length ?? 0;
    await expect(appendToChain(toChainPayload(mk()) as any, T0)).rejects.toThrow();
    expect((await readChain())?.chain.length ?? 0).toBe(before);
  });
  it('chain entry carries schema and kind labels and the (informational) storage key', () => {
    const r = mk(); const e = toChainEntry(r, { chainIndex: 4, previousHash: 'b'.repeat(64), appendedUtc: T0, snapshotKey: 'ft:gov:v1:decision:' + r.recordId });
    expect(e).toMatchObject({ chainIndex: 4, previousHash: 'b'.repeat(64), schemaVersion: 'ft.govrecord@1', ruleSetVersion: 'DECISION', appendedUtc: T0 });
    expect(e.snapshotKey).toBe('ft:gov:v1:decision:' + r.recordId);
  });
});

describe('kinds are exhaustive in the id prefix table', () => {
  it('every kind produces a distinct, well-formed record id', () => {
    const ids = (RECORD_KINDS as readonly RecordKind[]).map(k => deriveRecordId(k, 'shared-key-12345'));
    expect(new Set(ids).size).toBe(RECORD_KINDS.length);
    for (const id of ids) expect(id).toMatch(/^[a-z]{2,4}_[0-9a-f]{32}$/);
  });
});
