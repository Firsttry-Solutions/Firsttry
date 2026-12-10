/** R76 continuation A: the storage COVERAGE REGISTRY is complete. A new key family, entity, secret or `ft:` key literal added to the source without a deletion-coverage decision FAILS here. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { KEY_FAMILIES, GOVERNANCE_ENTITY_PREFIXES } from '../../../src/domain/enterprise/storageKeys';
import { STORAGE_REGISTRY, registryGaps, registryCovers, SECRET_KEY_PREFIXES, ALL_SECRET_KEYS, deletionStateOf, DELETION_STATES } from '../../../src/domain/enterprise/deletionCoverage';
import { INSTALL_SECRET_KEY } from '../../../src/infra/enterprise/installSecret';
import { REF_SECRET_KEY_PREFIX, REF_MAX_GENERATIONS } from '../../../src/infra/enterprise/keyedRefProvider';
import { RECEIPT_SECRET_PREFIX, RECEIPT_MAX_GENERATIONS } from '../../../src/infra/enterprise/receiptSigningKey';
import { DELETE_JOB_KEY, DELETE_PROGRESS_KEY, DELETE_TOKEN_KEY, DELETE_VERIFY_KEY } from '../../../src/resolvers/ft_deleteSnapshots_v1';
import { MANIFEST_PREFIX } from '../../../src/infra/enterprise/deletionManifest';
import { FENCE_JOB_KEY } from '../../../src/infra/enterprise/deletionFence';

const SRC = join(__dirname, '../../../src');
const walk = (d: string, out: string[] = []): string[] => { for (const n of readdirSync(d)) { if (n === 'gadget-ui' || n === '__tests__' || n === 'node_modules') continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p, out); else if (/\.ts$/.test(n) && !/\.test\.ts$/.test(n)) out.push(p); } return out; };
const SOURCES = walk(SRC);

describe('storage coverage registry', () => {
  it('has a row for every registered key family, governance entity prefix and secret prefix', () => {
    expect(registryGaps()).toEqual([]);
    for (const id of Object.keys(KEY_FAMILIES)) expect(STORAGE_REGISTRY.some((r) => r.id === `FAMILY:${id}` && r.pattern === KEY_FAMILIES[id as keyof typeof KEY_FAMILIES].prefix), id).toBe(true);
    for (const p of GOVERNANCE_ENTITY_PREFIXES) expect(STORAGE_REGISTRY.some((r) => r.pattern === p)).toBe(true);
  });
  it('every Custom Entity declared in manifest.yml has a registry decision (ftlock released at close, ftjob via its two families, ftgov via its cell prefixes)', () => {
    const m: any = parse(readFileSync(join(SRC, '../manifest.yml'), 'utf8')); const names: string[] = m.app.storage.entities.map((e: any) => e.name).sort();
    expect(names).toEqual(['ftgov', 'ftjob', 'ftlock']);
    expect(STORAGE_REGISTRY.some((r) => r.id === 'ENTITY:ftlock')).toBe(true); expect(STORAGE_REGISTRY.some((r) => r.id === 'FAMILY:JOB_ENTITY' && r.store === 'ENTITY_FAMILY')).toBe(true); expect(STORAGE_REGISTRY.some((r) => r.id === 'FAMILY:CONTROL_RECORD' && r.store === 'ENTITY_FAMILY')).toBe(true);
    expect(STORAGE_REGISTRY.filter((r) => r.id.startsWith('ENTITY_CELLS:')).length).toBe(GOVERNANCE_ENTITY_PREFIXES.length);
  });
  it('every secret-storage key prefix in the source is registered and removed by delete-all (a new secret family fails here)', () => {
    const found = new Set<string>();
    for (const f of SOURCES) for (const m of readFileSync(f, 'utf8').matchAll(/['"`](ft:gov:v1:[a-z]+sec:)/g)) found.add(m[1]);
    expect([...found].sort()).toEqual(Object.values(SECRET_KEY_PREFIXES).sort());
    expect(INSTALL_SECRET_KEY.startsWith(SECRET_KEY_PREFIXES.ACTOR_SECRET)).toBe(true); expect(REF_SECRET_KEY_PREFIX).toBe(SECRET_KEY_PREFIXES.KEYED_REF); expect(RECEIPT_SECRET_PREFIX).toBe(SECRET_KEY_PREFIXES.RECEIPT_SIGNING);
    expect(ALL_SECRET_KEYS).toContain(INSTALL_SECRET_KEY); expect(ALL_SECRET_KEYS).toContain(`${REF_SECRET_KEY_PREFIX}${REF_MAX_GENERATIONS}`); expect(ALL_SECRET_KEYS).toContain(`${RECEIPT_SECRET_PREFIX}${RECEIPT_MAX_GENERATIONS}`);
    expect(new Set(ALL_SECRET_KEYS).size).toBe(ALL_SECRET_KEYS.length);
  });
  it('every `ft:` storage key literal in the shipped source is covered by a registry pattern (new key spaces need a deletion decision)', () => {
    const unknown = new Set<string>();
    for (const f of SOURCES) for (const m of readFileSync(f, 'utf8').matchAll(/['"`](ft:[A-Za-z0-9][A-Za-z0-9:_.\-]*)['"`]/g)) { const lit = m[1]; if (/^ft:(gov:v1:)?[A-Za-z]+$/.test(lit) && !/:/.test(lit.slice(3))) continue; if (!registryCovers(lit)) unknown.add(`${f.slice(SRC.length + 1)}: ${lit}`); }
    expect([...unknown].sort()).toEqual([]);
  });
  it('the operational records of the tool itself are registered exactly (job, progress, verify, token, manifest) and the fence reads the job key', () => {
    for (const k of [DELETE_JOB_KEY, DELETE_PROGRESS_KEY, DELETE_VERIFY_KEY, DELETE_TOKEN_KEY]) expect(STORAGE_REGISTRY.some((r) => r.pattern === k), k).toBe(true);
    expect(STORAGE_REGISTRY.some((r) => r.pattern === MANIFEST_PREFIX)).toBe(true); expect(FENCE_JOB_KEY).toBe(DELETE_JOB_KEY);
    expect(STORAGE_REGISTRY.filter((r) => r.disposition === 'MINIMAL_TOMBSTONE').map((r) => r.pattern).sort()).toEqual(['ft:delete:token:v1', 'ft:guard:undeclared:v1', 'ft:scan:lock:v2', 'ftlock:licrefresh']);
  });
  it('licence cache and read memo are declared NOT_STORED; out-of-scope legacy keys are explicit decisions, not omissions', () => {
    expect(STORAGE_REGISTRY.filter((r) => r.disposition === 'NOT_STORED').map((r) => r.id).sort()).toEqual(['CACHE:licence', 'MEMO:pump-read-memo']);
    expect(STORAGE_REGISTRY.filter((r) => r.disposition === 'OUT_OF_SCOPE_BY_DECISION').length).toBeGreaterThan(3);
  });
});

describe('state model', () => {
  it('maps every status the tool emits onto exactly one of the six states; unknown input is OPERATION_FAILED', () => {
    expect(deletionStateOf({ status: 'DELETED' })).toBe('COMPLETE_VERIFIED_DELETION'); expect(deletionStateOf({ status: 'DELETED_IDENTIFIED' })).toBe('IDENTIFIED_RECORD_DELETION');
    expect(deletionStateOf({ status: 'PARTIAL' })).toBe('PARTIAL_DELETION'); expect(deletionStateOf({ status: 'TRANCHE_DELETED' })).toBe('PARTIAL_DELETION'); expect(deletionStateOf({ status: 'IN_PROGRESS' })).toBe('PENDING_VERIFICATION');
    expect(deletionStateOf({ status: 'IN_PROGRESS', reasonCode: 'VERIFICATION_FAILED' })).toBe('VERIFICATION_FAILED'); expect(deletionStateOf({ status: 'FAILED' })).toBe('OPERATION_FAILED'); expect(deletionStateOf({})).toBe('OPERATION_FAILED');
    expect(DELETION_STATES).toEqual(['COMPLETE_VERIFIED_DELETION', 'IDENTIFIED_RECORD_DELETION', 'PARTIAL_DELETION', 'PENDING_VERIFICATION', 'VERIFICATION_FAILED', 'OPERATION_FAILED']);
  });
});
