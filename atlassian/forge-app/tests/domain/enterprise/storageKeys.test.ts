/**
 * Lane 1 / storage key registry: documented prefixes, TTL class per family (raw 90 d vs audit-period <= 365 d), value-size budget, sharding helper,
 * and the deletion-coverage table every key family must appear in (the deletion tool itself is NOT changed here).
 */
import { LEGACY_PREFIXES } from '../../../src/domain/enterprise/legacyStorageFamilies';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  KEY_NAMESPACE, KEY_FAMILIES, TTL_CLASSES, MAX_KVS_TTL_DAYS, KVS_VALUE_BUDGET_BYTES, KVS_KEY_MAX_LENGTH, ttlFor, recordKey, policyVersionKey, evidenceRefKey, lineageHeadKey,
  runCheckpointKey, shardKey, planShards, DELETION_COVERAGE, DELETION_TOOL_WIRED_FAMILIES, familyForKey, type KeyFamilyId,
} from '../../../src/domain/enterprise/storageKeys';
import { RECORD_KINDS, deriveRecordId } from '../../../src/domain/enterprise/governanceRecord';
import { RETENTION_DAYS, SNAPSHOT_KEY_PREFIX } from '../../../src/infra/retention';
import { CHAIN_ENTRY_PREFIX } from '../../../src/governance/hashChain';

const FAMILY_IDS = Object.keys(KEY_FAMILIES) as KeyFamilyId[];

describe('constants', () => {
  it('value budget is 240 KiB and below the Forge value limit', () => {
    expect(KVS_VALUE_BUDGET_BYTES).toBe(240 * 1024);
  });
  it('raw class equals the repository retention constant; audit-period class respects the 365-day KVS TTL ceiling', () => {
    expect(TTL_CLASSES.RAW_90D).toEqual({ unit: 'DAYS', value: RETENTION_DAYS });
    expect(TTL_CLASSES.RAW_90D.value).toBe(90);
    expect(MAX_KVS_TTL_DAYS).toBe(365);
    expect(TTL_CLASSES.AUDIT_PERIOD_MAX_365D.value).toBeLessThanOrEqual(365);
  });
});

describe('family registry', () => {
  it('has a family for every governance record kind plus the supporting families', () => {
    for (const k of RECORD_KINDS) expect(FAMILY_IDS.filter(f => KEY_FAMILIES[f].recordKind === k)).toHaveLength(1);
    for (const f of ['POLICY_VERSION', 'EVIDENCE_REF', 'LINEAGE_HEAD', 'RUN_CHECKPOINT'] as const) expect(KEY_FAMILIES[f]).toBeDefined();
  });
  it.each(FAMILY_IDS)('%s: documented, namespaced, ttl-classed', (id) => {
    const f = KEY_FAMILIES[id];
    expect(f.prefix.startsWith(KEY_NAMESPACE)).toBe(true);
    expect(f.prefix.endsWith(':')).toBe(true);
    expect(f.description.length).toBeGreaterThan(20);
    expect(['RAW_90D', 'AUDIT_PERIOD_MAX_365D', 'CONTROL_NO_EXPIRY', 'SHORT_1D']).toContain(f.ttlClass);
    if (f.ttlClass === 'CONTROL_NO_EXPIRY') { expect(() => ttlFor(id)).toThrow('KEY_FAMILY_HAS_NO_TTL'); return; }
    expect(ttlFor(id).value).toBeLessThanOrEqual(MAX_KVS_TTL_DAYS);
    expect(ttlFor(id).unit).toBe('DAYS');
  });
  it('no prefix is a prefix of another (a prefix scan can never cross families) and none overlaps an existing family', () => {
    const all = [...FAMILY_IDS.map(i => KEY_FAMILIES[i].prefix), SNAPSHOT_KEY_PREFIX, CHAIN_ENTRY_PREFIX, 'ft:chain:v2:head'];
    for (const a of all) for (const b of all) if (a !== b) expect(b.startsWith(a), `${a} vs ${b}`).toBe(false);
  });
  it('no key family carries a tenant or installation discriminator (X11)', () => {
    for (const id of FAMILY_IDS) expect(KEY_FAMILIES[id].prefix).not.toMatch(/cloud|tenant|install|site|org/i);
  });
  it('transient run checkpoints and raw dataset chunks are the raw class; every durable governance record, manifest and history page is the audit-period class', () => {
    const RAW = ['RUN_CHECKPOINT', 'DATASET_CHUNK', 'JOB_ENTITY', 'ERASURE_JOB', 'ALERTING'];   // R77: extended dataset results are raw collected data (90 days); LMR-03: alerts are bounded working state (90-day ceiling, 7/30-day record TTLs) 'EXTENDED_DATASET', 'CONFIG_SNAPSHOT'];   // R77: extended dataset results are raw collected data (90 days)
    for (const id of FAMILY_IDS) expect(KEY_FAMILIES[id].ttlClass, id).toBe(id === 'CONTROL_RECORD' ? 'CONTROL_NO_EXPIRY' : id === 'LICENCE_CACHE' ? 'SHORT_1D' : RAW.includes(id) ? 'RAW_90D' : 'AUDIT_PERIOD_MAX_365D');
  });
});

describe('key builders', () => {
  const rid = deriveRecordId('DECISION', 'decision:finding-1:v1');
  it('record keys live under their kind prefix and are valid Forge keys', () => {
    const k = recordKey('DECISION', rid);
    expect(k.startsWith(KEY_FAMILIES.DECISION.prefix)).toBe(true);
    expect(k).toMatch(/^[A-Za-z0-9:._-]+$/);
    expect(k.length).toBeLessThanOrEqual(KVS_KEY_MAX_LENGTH);
    expect(familyForKey(k)).toBe('DECISION');
  });
  it('every kind builds a key in its own family', () => {
    for (const kind of RECORD_KINDS) expect(KEY_FAMILIES[familyForKey(recordKey(kind, deriveRecordId(kind, 'shared-key-12345')))!].recordKind).toBe(kind);
  });
  it('a record id of another kind cannot be used to build a key (kind prefix must match)', () => {
    expect(() => recordKey('APPROVAL', rid)).toThrow();
  });
  it('builders refuse separators, wildcards, whitespace, path traversal, empty and oversized parts', () => {
    for (const bad of ['', 'a b', 'a/b', '../x', 'a*', 'a\n', 'x'.repeat(600), 5 as any]) {
      expect(() => evidenceRefKey(bad)).toThrow();
      expect(() => lineageHeadKey('DECISION', bad)).toThrow();
      expect(() => runCheckpointKey(bad)).toThrow();
    }
    expect(() => recordKey('NOPE' as any, rid)).toThrow();
    expect(() => policyVersionKey('p 1', 1)).toThrow();
    expect(() => policyVersionKey('p-1', 0)).toThrow();
    expect(() => policyVersionKey('p-1', 1.5)).toThrow();
  });
  it('supporting keys land in their families', () => {
    expect(familyForKey(policyVersionKey('access-baseline', 3))).toBe('POLICY_VERSION');
    expect(familyForKey(evidenceRefKey('1764583200000'))).toBe('EVIDENCE_REF');
    expect(familyForKey(lineageHeadKey('DECISION', rid))).toBe('LINEAGE_HEAD');
    expect(familyForKey(runCheckpointKey('run-abc123'))).toBe('RUN_CHECKPOINT');
  });
  it('policy version keys sort by numeric version (zero padded)', () => {
    expect(policyVersionKey('p-1', 2) < policyVersionKey('p-1', 10)).toBe(true);
  });
  it('familyForKey is null for foreign keys and for the bare prefix', () => {
    for (const k of ['ft:snapshot:governance:123', 'ft:chain:v2:e:0000000001', 'other', '', KEY_NAMESPACE]) expect(familyForKey(k)).toBeNull();
  });
});

describe('sharding helper', () => {
  it('packs in order, never exceeds the budget, and is deterministic', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, bytes: 60 * 1024 }));
    const p = planShards(items);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.shards.map(s => s.ids.length)).toEqual([4, 4, 2]);
    for (const s of p.shards) expect(s.bytes).toBeLessThanOrEqual(KVS_VALUE_BUDGET_BYTES);
    expect(p.shards.flatMap(s => s.ids)).toEqual(items.map(i => i.id));
    expect(planShards(items)).toEqual(p);
  });
  it('refuses an item larger than the budget instead of silently splitting or truncating it', () => {
    expect(planShards([{ id: 'big', bytes: KVS_VALUE_BUDGET_BYTES + 1 }])).toEqual({ ok: false, error: 'ITEM_EXCEEDS_BUDGET:big' });
  });
  it('refuses malformed items, duplicate ids and bad budgets', () => {
    expect(planShards([{ id: 'a', bytes: -1 }]).ok).toBe(false);
    expect(planShards([{ id: 'a', bytes: 1.5 }]).ok).toBe(false);
    expect(planShards([{ id: 'a', bytes: NaN }]).ok).toBe(false);
    expect(planShards([{ id: '', bytes: 1 }]).ok).toBe(false);
    expect(planShards([{ id: 'a', bytes: 1 }, { id: 'a', bytes: 1 }])).toEqual({ ok: false, error: 'DUPLICATE_ITEM_ID:a' });
    expect(planShards([{ id: 'a', bytes: 1 }], 0).ok).toBe(false);
    expect(planShards([{ id: 'a', bytes: 1 }], KVS_VALUE_BUDGET_BYTES + 1).ok).toBe(false);
    expect(planShards(null as any).ok).toBe(false);
  });
  it('an exact fit stays in one shard; empty input has no shards', () => {
    expect((planShards([{ id: 'a', bytes: KVS_VALUE_BUDGET_BYTES }]) as any).shards).toHaveLength(1);
    expect(planShards([])).toEqual({ ok: true, shards: [] });
  });
  it('shard keys extend the base key and stay inside its family and the key length limit', () => {
    const base = recordKey('DECISION', deriveRecordId('DECISION', 'decision:finding-1:v1'));
    const s = shardKey(base, 3);
    expect(s.startsWith(base + ':s:')).toBe(true);
    expect(familyForKey(s)).toBe('DECISION');
    expect(shardKey(base, 2) < shardKey(base, 10)).toBe(true);
    expect(() => shardKey(base, -1)).toThrow();
    expect(() => shardKey('x'.repeat(KVS_KEY_MAX_LENGTH), 1)).toThrow();
    expect(() => shardKey('not-a-governance-key', 1)).toThrow();
  });
});

describe('deletion-coverage table (declaration only; the deletion tool is unchanged)', () => {
  it('lists every key family prefix exactly once', () => {
    for (const id of FAMILY_IDS) {
      const rows = DELETION_COVERAGE.filter(r => r.match === 'PREFIX' && r.pattern === KEY_FAMILIES[id].prefix);
      expect(rows, id).toHaveLength(1);
      expect(rows[0].familyId).toBe(id);
    }
  });
  it('has no row for a prefix that is not a registered family or an existing evidence family, and no duplicates', () => {
    const known = new Set<string>([...FAMILY_IDS.map(i => KEY_FAMILIES[i].prefix), SNAPSHOT_KEY_PREFIX, CHAIN_ENTRY_PREFIX, 'snapshot:meta:', ...LEGACY_PREFIXES]);   // R77: + the legacy plain-KVS families (legacyStorageFamilies.ts)   // snapshot:meta: = ensureFirstSnapshot per-tenant metadata (deleted with the evidence)
    const seen = new Set<string>();
    for (const r of DELETION_COVERAGE) {
      const id = `${r.match}:${r.pattern}`;
      expect(seen.has(id), id).toBe(false); seen.add(id);
      if (r.match === 'PREFIX') expect(known.has(r.pattern), r.pattern).toBe(true);
    }
  });
  it('also lists the existing evidence families the deletion tool already covers', () => {
    const p = DELETION_COVERAGE.map(r => `${r.match}:${r.pattern}`);
    expect(p).toContain(`PREFIX:${SNAPSHOT_KEY_PREFIX}`);
    expect(p).toContain(`PREFIX:${CHAIN_ENTRY_PREFIX}`);
    for (const k of ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1', 'ft:chain:v2:head']) expect(p).toContain(`EXACT:${k}`);
  });
  it('every new-family row is marked REQUIRED; a row is wired exactly when the family is in DELETION_TOOL_WIRED_FAMILIES, and the tool source imports the enterprise stage (R66 Integration A: behaviour proved by runtimeA/deletionTool.test.ts)', () => {
    const src = readFileSync(join(__dirname, '../../../src/resolvers/ft_deleteSnapshots_v1.ts'), 'utf8');
    for (const r of DELETION_COVERAGE.filter(x => x.source === 'LANE1_GOVERNANCE')) {
      expect(r.requirement).toBe('MUST_BE_DELETED_BY_DELETE_ALL');
      expect(r.wiredInDeletionTool, r.pattern).toBe(DELETION_TOOL_WIRED_FAMILIES.includes(r.familyId as never));
    }
    expect(src).toContain("infra/enterprise/deletionWiring");
  });
  it('the existing-family rows are declared as already wired and the tool really references their constants / literals', () => {
    const src = readFileSync(join(__dirname, '../../../src/resolvers/ft_deleteSnapshots_v1.ts'), 'utf8');
    for (const r of DELETION_COVERAGE.filter(x => x.source === 'EXISTING_EVIDENCE')) expect(r.wiredInDeletionTool).toBe(true);
    expect(src).toContain('SNAPSHOT_KEY_PREFIX'); expect(src).toContain('CHAIN_ENTRY_PREFIX');
    for (const k of ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', 'ft:snapshot:seed:v1']) expect(src).toContain(k);
  });
  it('no new family is left unwired: every registered family is covered by the deletion tool stage', () => {
    expect(DELETION_COVERAGE.filter(r => r.source === 'LANE1_GOVERNANCE' && !r.wiredInDeletionTool)).toEqual([]);
    expect(DELETION_TOOL_WIRED_FAMILIES.length).toBe(FAMILY_IDS.length);
  });
});
