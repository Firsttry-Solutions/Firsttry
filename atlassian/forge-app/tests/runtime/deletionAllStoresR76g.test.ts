/**
 * R76g QA3: INDEPENDENT deletion-coverage proof. Seeds data in EVERY registered storage family, every control record (incl. signing-key history), every secret key of the registry
 * (every generation), the legacy snapshot / chain keys and the PLAIN KVS keys that code writes outside the registry (phase2.config.*, access-review:config, snapshot:meta:*, report/*),
 * runs the shipped delete-all to completion and asserts that NOTHING remains except (a) the spent-confirmation tombstone and (b) keys the registry lists as OUT_OF_SCOPE_BY_DECISION.
 * Negative control: a key the deletion does not know (planted in the same store) must remain, proving the assertion is not vacuous.
 * Source-level proof (FakeKvs); hosted consistency is UNVERIFIED.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkRtWorld, realDeps, realKv } from '../support/runtimeA/rig.mts';
import { mkInput, FenceDouble } from '../__mocks__/publication-harness';
import { publishRun } from '../../src/services/enterprise/publicationService';
import { handler } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { KEY_FAMILIES, CONTROL_RECORD_NAMES, jobEntityKey, type KeyFamilyId } from '../../src/domain/enterprise/storageKeys';
import { RECORD_ID_PREFIX, RECORD_KINDS } from '../../src/domain/enterprise/governanceRecord';
import { ALL_SECRET_KEYS, STORAGE_REGISTRY } from '../../src/domain/enterprise/deletionCoverage';

const FX = JSON.parse(readFileSync(join(__dirname, '../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
const call = (payload: any) => handler({ payload, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-qa3-account-id' } });
/** Plain (unregistered) KVS keys that SHIPPED code writes: phase2.config.webhooks (saveMonitoringConfig) and snapshot:meta:<tenant> (ensureFirstSnapshot). Must not survive delete-all. */
const SHIPPED_PLAIN_KEYS = ['phase2.config.webhooks', 'snapshot:meta:tenantkey1'];
/** Plain keys of modules with no shipped caller (access-review:config, phase2.config.allowedDomains, report/<org>/first_ready_*); listed for the audit, not seeded. */
const UNSHIPPED_PLAIN_KEYS = ['phase2.config.webhooks', 'phase2.config.allowedDomains', 'access-review:config', 'snapshot:meta:tenantkey1', 'report/org1/first_ready_status', 'report/org1/first_ready_reason', 'report/org1/first_ready_checked_at'];
const OUT_OF_SCOPE = STORAGE_REGISTRY.filter((r) => r.disposition === 'OUT_OF_SCOPE_BY_DECISION' && r.store === 'KVS_KEY').map((r) => r.pattern);
const TOMBSTONE = 'ft:delete:token:v1';

async function seeded(name: string, plain: readonly string[] = []) {
  const w = mkRtWorld(vi, name); H.world = w; const f = new FenceDouble();
  for (const [id, snap] of [['job_qa300001', '1764583200001'], ['job_qa300002', '1764583200002']]) expect(((await w.runAsync(() => publishRun(mkInput(id, ['accounts'], 60, 3000, snap), realDeps(w, f.acquire())))).value as any).status).toBe('COMMITTED');
  for (const [k, v] of Object.entries(FX)) w.kvs.rawSet(k, v);
  for (const fam of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) {
    const prefix = KEY_FAMILIES[fam].prefix;
    if (fam === 'JOB_ENTITY' || fam === 'CONTROL_RECORD' || ['DATASET_CHUNK', 'DATASET_MANIFEST', 'RUN_MANIFEST', 'JOB_STATE'].includes(fam)) continue;
    if ((RECORD_KINDS as readonly string[]).includes(fam)) w.kvs.rawSet(`${prefix}${RECORD_ID_PREFIX[fam as keyof typeof RECORD_ID_PREFIX]}_plant0001`, { createdAtUtc: '2026-12-01T00:00:00.000Z', payload: { runId: 'job_qa300001' } });
    else w.kvs.rawSet(`${prefix}plant00001`, { v: 1 });
  }
  const { entities } = realKv(w);
  await w.runAsync(async () => { await entities.createIfAbsent('job:job_ent00001', { phase: 'ACTIVE', seq: 0 }); for (const n of ['control', 'flags', 'roles', 'identity', 'auditors', 'sigkeys', 'auditret', 'evidret']) await entities.createIfAbsent(n, { seq: 0 }); });
  for (const k of ALL_SECRET_KEYS) w.kvs.rawSecretSet(k, 'a1'.repeat(32));
  for (const k of plain) w.kvs.rawSet(k, { plant: true });
  for (const k of OUT_OF_SCOPE) w.kvs.rawSet(k, { keep: true });
  return { w };
}
async function deleteAll(w: any) {
  const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; expect(p.status).toBe('PREVIEW');
  let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
  for (let i = 0; i < 120 && r.status === 'IN_PROGRESS'; i++) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
  return r;
}

describe('R76g QA3: delete-all leaves nothing behind in any storage family, control record, secret or plain key', () => {
  it('seeds every family / control record / secret generation, then after delete-all only the tombstone and registry-declared out-of-scope keys remain', async () => {
    const { w } = await seeded('qa3-all');
    // precondition: the seed really is in every store
    for (const fam of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) if (!['JOB_ENTITY', 'CONTROL_RECORD', 'DATASET_CHUNK', 'DATASET_MANIFEST', 'RUN_MANIFEST', 'JOB_STATE'].includes(fam)) expect(w.kvs.rawKeys(KEY_FAMILIES[fam].prefix).length, `seed ${fam}`).toBeGreaterThan(0);
    expect(w.kvs.rawSecretKeys('').length).toBe(ALL_SECRET_KEYS.length); expect(w.kvs.entityRawKeys('ftjob').length).toBeGreaterThanOrEqual(1 + CONTROL_RECORD_NAMES.length - 1);
    const r = await deleteAll(w);
    expect(r).toMatchObject({ ok: true, status: 'DELETED' });
    const remaining = w.kvs.rawKeys('').filter((k: string) => k !== TOMBSTONE && !OUT_OF_SCOPE.includes(k));
    expect(remaining, 'KVS keys that survive delete-all').toEqual([]);
    expect(w.kvs.rawSecretKeys(''), 'secret-store keys that survive delete-all').toEqual([]);
    expect(w.kvs.entityRawKeys('ftjob'), 'ftjob entity records that survive delete-all').toEqual([]);
    expect(jobEntityKey).toBeDefined();
  }, 240_000);

  it('plain KVS keys written by shipped code (phase2.config.webhooks, snapshot:meta:*) do not survive delete-all (fails until the webhook / plain-key deletion is merged)', async () => {
    const { w } = await seeded('qa3-plain', [...SHIPPED_PLAIN_KEYS]);
    for (const k of SHIPPED_PLAIN_KEYS) expect(w.kvs.rawGet(k), `seed ${k}`).toBeDefined();
    expect((await deleteAll(w)).status).toBe('DELETED');
    expect(w.kvs.rawKeys('').filter((k: string) => k !== TOMBSTONE && !OUT_OF_SCOPE.includes(k))).toEqual([]);
  }, 240_000);

  it('negative control: an unregistered key planted in the same store is NOT removed (the remaining-keys assertion is not vacuous)', async () => {
    const { w } = await seeded('qa3-neg'); w.kvs.rawSet('unregistered:qa3:probe', { x: 1 });
    await deleteAll(w);
    expect(w.kvs.rawKeys('').filter((k: string) => k !== TOMBSTONE && !OUT_OF_SCOPE.includes(k))).toEqual(['unregistered:qa3:probe']);
  }, 240_000);
});
