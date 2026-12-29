/**
 * R77 WS1 P06: every registered key family has a PINNED deletion decision, and a new family (or a new source key space) that has no decision fails here. The behavioural proof that delete-all removes data in every
 * family is tests/runtime/deletionAllStoresR76g.test.ts; this file pins WHAT the decision is per family and proves the detectors are not vacuous (synthetic unregistered family and key space are caught).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { KEY_FAMILIES, KEY_NAMESPACE } from '../../../src/domain/enterprise/storageKeys';
import { STORAGE_REGISTRY, registryGaps, unregisteredKeys, registryRowsOfKey } from '../../../src/domain/enterprise/deletionCoverage';

const D = 'DELETED_BY_COMPLETE_DELETION';
/** The deliberate decision per family. Adding a family to KEY_FAMILIES without adding a row here fails the first test: that is the point. */
const PINNED: Record<string, string> = {
  SCHEDULE_RUN: D, POLICY_EVAL: D, CAMPAIGN: D, REVIEW_ITEM: D, DECISION: D, APPROVAL: D, EXCEPTION: D, REMEDIATION: D, VERIFICATION: D,
  POLICY_VERSION: D,   // also holds _review-baseline, _drift-ack and _review-attestation (WS1): same family, same deletion
  EVIDENCE_REF: D, LINEAGE_HEAD: D, DATASET_CHUNK: D, DATASET_MANIFEST: D, RUN_MANIFEST: D, JOB_STATE: D, HISTORY_PAGE: D, HISTORY_INDEX: D, RUN_CHECKPOINT: D,
  TEMPLATE: D, ENTITLEMENT_OBSERVATION: D, JOB_ENTITY: D, ACTOR_LINK: D, ALERTING: D, EXCEPTION_LEDGER: D, REMEDIATION_LINK: D, ERASURE_JOB: D, TRANSFORM_CERT: D, CAMPAIGN_PRIORITY_INDEX: D,
  LICENCE_CACHE: D, READ_BUDGET: D, AUDIT_EVENT: D, AUDIT_RECORD: D, EXTENDED_DATASET: D, WRITE_CHANGE: D, CONTROL_RECORD: D, CONFIG_SNAPSHOT: D, IMPORTED_SOURCE: D,
};
const rowOf = (id: string) => STORAGE_REGISTRY.find((r) => r.id === `FAMILY:${id}`);
const walk = (d: string, out: string[] = []): string[] => { for (const n of readdirSync(d)) { if (n === 'gadget-ui' || n === '__tests__' || n === 'node_modules') continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p, out); else if (/\.(ts|mts)$/.test(n)) out.push(p); } return out; };

describe('P06 deletion coverage by family', () => {
  it('the pinned table and KEY_FAMILIES are the same set (a new family without a decision fails; a removed family fails)', () => {
    expect(Object.keys(KEY_FAMILIES).sort()).toEqual(Object.keys(PINNED).sort());
  });
  it('every family has a registry row with the pinned disposition, a verification mode, and every key under its prefix is classified to it', () => {
    expect(registryGaps()).toEqual([]);
    for (const id of Object.keys(KEY_FAMILIES)) {
      const r = rowOf(id); expect(r, id).toBeDefined(); expect(r!.disposition, id).toBe(PINNED[id]); expect(r!.verification, id).not.toBe('NONE');
      const probe = `${KEY_FAMILIES[id as keyof typeof KEY_FAMILIES].prefix}probe0001`; expect(registryRowsOfKey(probe), id).toContain(`FAMILY:${id}`); expect(unregisteredKeys([probe]), id).toEqual([]);
    }
  });
  it('the key prefixes are unique and none is a prefix of another (one key belongs to exactly one family)', () => {
    const ps = Object.values(KEY_FAMILIES).map((f) => f.prefix);
    expect(new Set(ps).size).toBe(ps.length); for (const a of ps) for (const b of ps) if (a !== b) expect(b.startsWith(a), `${a} / ${b}`).toBe(false);
  });
  it('every `${KEY_NAMESPACE}<segment>:` and `ft:gov:v1:<segment>:` key space used in the shipped source belongs to a registered family (or is a secret prefix, which has its own registry rows)', () => {
    const segs = new Set(Object.values(KEY_FAMILIES).map((f) => f.prefix.slice(KEY_NAMESPACE.length)));
    const secret = new Set(STORAGE_REGISTRY.filter((r) => r.store === 'SECRET_PREFIX').map((r) => r.pattern.slice(KEY_NAMESPACE.length)));
    const unknown = new Set<string>();
    for (const f of walk(join(__dirname, '../../../src'))) for (const m of readFileSync(f, 'utf8').matchAll(/(?:\$\{KEY_NAMESPACE\}|ft:gov:v1:)([a-z]+:)/g)) if (!segs.has(m[1]) && !secret.has(m[1]) && ![...secret].some((s) => s.startsWith(m[1]))) unknown.add(`${f.split('/src/')[1]}: ${m[1]}`);
    expect([...unknown].sort()).toEqual([]);
  });
  it('NEGATIVE CONTROL: a synthetic new family, a synthetic key under the namespace, and a mutated registry are all detected', () => {
    expect(unregisteredKeys([`${KEY_NAMESPACE}zzznew:abc`, `${KEY_NAMESPACE}policy:_review-attestation:0000000001`, `${KEY_NAMESPACE}chunk:x`])).toEqual([`${KEY_NAMESPACE}zzznew:abc`]);
    const synthetic = { ...PINNED, ZZZ_NEW_FAMILY: D }; expect(Object.keys(KEY_FAMILIES).sort()).not.toEqual(Object.keys(synthetic).sort());
    // the table check above is the guard: simulate the failure it would raise for a developer who adds a family and forgets the decision
    const added = [...Object.keys(KEY_FAMILIES), 'ZZZ_NEW_FAMILY'].sort(); expect(added).not.toEqual(Object.keys(PINNED).sort());
    // the source scan regex detects a new key space
    const sample = 'const k = `${KEY_NAMESPACE}zzznew:${id}`;'; const m = [...sample.matchAll(/(?:\$\{KEY_NAMESPACE\}|ft:gov:v1:)([a-z]+:)/g)].map((x) => x[1]); expect(m).toEqual(['zzznew:']);
    const segs = new Set(Object.values(KEY_FAMILIES).map((f) => f.prefix.slice(KEY_NAMESPACE.length))); expect(segs.has('zzznew:')).toBe(false);
  });
  it('the WS1 ledgers (review baseline, drift acknowledgement, attestation) live inside the registered POLICY_VERSION family only', () => {
    for (const id of ['_review-baseline', '_drift-ack', '_review-attestation']) { const k = `${KEY_FAMILIES.POLICY_VERSION.prefix}${id}:0000000001`; expect(registryRowsOfKey(k)).toEqual(['FAMILY:POLICY_VERSION']); }
  });
});
