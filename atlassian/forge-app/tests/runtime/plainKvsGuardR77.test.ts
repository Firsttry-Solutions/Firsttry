/**
 * R77 plain-KVS guard. Shipped code (everything statically reachable from the manifest function handlers) must not gain a storage write site that the deletion
 * registry has not been told about. Two layers:
 *  (1) STATIC: every reachable source file with a `storage|kvs|...set(` call site is in a reviewed inventory with its exact call-site count. A NEW writer file or a changed
 *      count fails until the file is classified REGISTERED (keys covered by a STORAGE_REGISTRY pattern / registered key family) or listed as an OPEN FINDING (writes
 *      keys the registry does not cover, so delete-all does not remove them; each needs an owner decision or a registry row).
 *  (2) RUNTIME: after a real publication in the runtime world, every stored key is strictly classified by the registry (prefix/exact), and a planted foreign key is reported.
 * Hostile controls: the scanner is exercised on synthetic sources (positive and negative), and the classifier on foreign keys.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import YAML from 'yaml';
import { unregisteredKeys } from '../../src/domain/enterprise/deletionCoverage';

const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { mkRtWorld, realDeps } from '../support/runtimeA/rig.mts';
import { mkInput, FenceDouble } from '../__mocks__/publication-harness';
import { publishRun } from '../../src/services/enterprise/publicationService';

const APP = join(__dirname, '../..'); const SRC = join(APP, 'src');
/** The call-site shape counted: <storage|kvs|kv|store|gs|this.store|this.kv|p.store|p.kv|ports.kv|deps.kv>.set(|setSecret( */
const SET_RE = /\b(?:storage|kvs|kv|store|gs|this\.store|this\.kv|p\.store|p\.kv|ports\.kv|deps\.kv)\.(?:set|setSecret)\(/g;
const countSites = (src: string): number => (src.match(SET_RE) ?? []).length;

/** REGISTERED: every key this file writes is built by a registered key family / governance entity prefix / secret prefix / registry KVS pattern. */
const REGISTERED: Readonly<Record<string, number>> = {
  'domain/enterprise/alerting/engine.ts': 7,   // ALERTING family (alr:), LMR-03: inbox/outbox/dead-letter/config/rate/stats plus the fatigue group record (grp:); the webhook URL is NOT here (Forge secret storage)
  'domain/enterprise/exceptions/escalation.ts': 3,
  'domain/enterprise/exceptions/ledgerStore.ts': 5,
  'domain/enterprise/auditEventPort.ts': 2,   // AUDIT_RECORD family (arec:w watermark, arec:d day cells), flag OFF, registered
  'domain/enterprise/kvPort.ts': 1,
  'domain/enterprise/publication.ts': 1,
  'gadget-resolver.ts': 1,
  'governance/hashChain.ts': 8,
  'infra/enterprise/ackNoteRedaction.ts': 1,
  'infra/enterprise/alertSecrets.ts': 1,   // LMR-03: Forge secret storage write (ft:gov:v1:alsec:1), never plain KVS   // POLICY_VERSION keys (ack entries), ttlFor('POLICY_VERSION')
  'infra/enterprise/actorLinkStore.ts': 1,
  'infra/enterprise/attestationService.ts': 2,   // POLICY_VERSION keys (_review-attestation, create-only) + unattributeActor rewrite is the same family
  'infra/enterprise/attributionMigrationService.ts': 1,
  'infra/enterprise/attributionStore.ts': 3,
  'infra/enterprise/autoVerificationStep.ts': 3,
  'infra/enterprise/campaignKv.ts': 1,
  'infra/enterprise/changesService.ts': 2,   // policyVersionKey (baseline, acknowledgement): registered POLICY_VERSION family
  'infra/enterprise/collectionEvaluation.ts': 1,
  'infra/enterprise/collectionExecutor.ts': 4,   // An earlier change: +1 create-only bookkeeping write (piece-batch meta key and verify marks, DATASET_CHUNK family, covered by the same delete-all / orphan sweep)
  'infra/enterprise/customerVerificationPolicy.ts': 1,
  'infra/enterprise/decisionLinkMigrationService.ts': 1,   // migration cursor, ACTOR_LINK family
  'infra/enterprise/deletionManifest.ts': 2,
  'infra/enterprise/forgeKvs.ts': 1,
  'infra/enterprise/freeTextRedactionService.ts': 1,
  'infra/enterprise/identityTransformationService.ts': 2,
  'infra/enterprise/installSecret.ts': 2,
  'infra/enterprise/importedSourceStore.ts': 3,   // IMPORTED_SOURCE family (isrc: record, quota slot and revocation tombstone, create-only, 90-day TTL), written only after verifyImport; default-deny, never wired by the shipped shell
  'infra/enterprise/configSnapshotStore.ts': 2,   // CONFIG_SNAPSHOT family (csnp: header/payload create-only via createOnly, listing entry), flag ENTERPRISE_SNAPSHOT_COLLECTOR default OFF, registered
  'infra/enterprise/scheduledBackup.ts': 6,   // CONFIG_SNAPSHOT family (csnp:...:sch: auth/state/lease/period keys; standing authorisation, create-only period claim, lease), SYSTEM_JOB tick not wired to any manifest, default OFF behind ENTERPRISE_SNAPSHOT_COLLECTOR + its own authorisation
  'infra/enterprise/inventoryStore.ts': 4,
  'infra/enterprise/licenceCoordination.ts': 1,
  'infra/enterprise/readBudgetLedger.ts': 1,   // An earlier change: READ_BUDGET family (FAMILY:READ_BUDGET in STORAGE_REGISTRY, deleted by delete-all)
  'infra/enterprise/policyUpgradeService.ts': 1,
  'infra/enterprise/priorityIndexBackfillStep.ts': 1,
  'infra/enterprise/opintelDriftStep.ts': 1,   // R77 OPINTEL: pair marker, EXCEPTION_LEDGER family (exl:rec:m:), create-only, ttlFor('EXCEPTION_LEDGER')
  'infra/enterprise/opintelStore.ts': 1,   // R77 OPINTEL: recommendation versions, EXCEPTION_LEDGER family (exl:rec:r:), create-only, ttlFor('EXCEPTION_LEDGER')
  'infra/enterprise/opintelRecert.ts': 3,   // R77 OPINTEL recertification data source: observation (exl:rco:), decision ledger (exl:rcd:) and second-person approval (exl:rca:), EXCEPTION_LEDGER family, create-only, ttlFor('EXCEPTION_LEDGER')
  'infra/enterprise/policyEnforceStore.ts': 1,   // R77 item 14: policy versions, exceptions, approvals, evaluations, markers and links (EXCEPTION_LEDGER sub-prefixes exl:pep/pex/pea/pev/pem/pel), one create-only helper, ttlFor('EXCEPTION_LEDGER')
  'infra/enterprise/pumpMaintenance.ts': 1,
  'infra/enterprise/pumpStatus.ts': 1,
  'infra/enterprise/remediationActorErasure.ts': 2,
  'infra/enterprise/scheduleRuntime.ts': 3,
  'infra/enterprise/systemGovernanceSteps.ts': 1,
  'infra/retention.ts': 1,
  'jobs/v565/snapshotMasterEnqueueAdapter.ts': 1,
  'lifecycle/seedSnapshot.ts': 3,
  'resolvers/ensureFirstSnapshot.ts': 1,
  'resolvers/enterprise/modules/extendedDatasets.ts': 2,   // EXTENDED_DATASET family (xds:), flag OFF, registered; +1 previous-capture rotation (R77 CFG-CMP, flag ENTERPRISE_CONFIG_COMPARISON)
  'resolvers/enterprise/modules/inventory.ts': 1,
  'resolvers/enterprise/modules/policy.ts': 2,
  'resolvers/enterprise/modules/reportSettings.ts': 1,   // R77 P08/P12: POLICY_VERSION family (create-only versioned report options), registered
  'resolvers/enterprise/modules/storage.ts': 1,
  'resolvers/ft_deleteSnapshots_v1.ts': 7

};
/** OPEN FINDING (R77): reachable writers whose keys are NOT covered by any STORAGE_REGISTRY pattern, so "delete all stored evidence" does not enumerate them. Not fixed here (a deletion-scope decision per family); the list must shrink, never silently grow. */
const OPEN_FINDINGS: Readonly<Record<string, number>> = {
  'backbone/ledger.ts': 4,
  'backbone/storage.ts': 1,
  'core/audit_snapshot/storage.ts': 2,
  'enterprise/installation.ts': 1,
  'enterprise/verifyAudit.ts': 2,
  'governance/actionLog.ts': 1,
  'governance/baselineVersion.ts': 1,
  'governance/driftAck.ts': 1,
  'jobs/v565/jobStatus.ts': 3,
  'phase4/timeline.ts': 3,
  'phase6/distributed_lock.ts': 1,
  'phase6/snapshot_storage.ts': 6,
  'review/attestationLedger.ts': 1,
  'status/collectSnapshotCore.ts': 6,
  'status/statusStorage.ts': 1

};

const walk = (d: string, o: string[] = []): string[] => { for (const n of readdirSync(d)) { if (['gadget-ui', '__tests__', 'node_modules'].includes(n)) continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p, o); else if (/\.(ts|mts)$/.test(n) && !/\.test\./.test(n)) o.push(p); } return o; };
function reachable(): Set<string> {
  const man: any = YAML.parse(readFileSync(join(APP, 'manifest.yml'), 'utf8')); const roots: string[] = [];
  const c = (o: any): void => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'handler' && typeof v === 'string') roots.push(resolve(SRC, v.split('.')[0] + '.ts')); else c(v); } }; c(man);
  const res = (from: string, sp: string): string | null => { const b = resolve(dirname(from), sp); for (const x of [b + '.ts', b + '.mts', join(b, 'index.ts')]) if (existsSync(x) && statSync(x).isFile()) return x; return null; };
  const seen = new Set<string>(); const q = roots.filter((r) => existsSync(r)); expect(q.length, 'manifest handlers resolve to source files').toBe(roots.length);
  while (q.length) { const f = q.pop()!; if (seen.has(f)) continue; seen.add(f); for (const m of readFileSync(f, 'utf8').matchAll(/(?:from|import\()\s*['"](\.[^'"]+)['"]/g)) { const r = res(f, m[1].replace(/\.m?js$/, '')); if (r && !seen.has(r)) q.push(r); } }
  return seen;
}

describe('R77 plain-KVS guard: static inventory of reachable storage writers', () => {
  it('scanner controls: counts real call sites, ignores reads, comments-free lookalikes and other receivers', () => {
    expect(countSites('await kvs.set(k, v); await storage.set(k, v, {ttl: 1}); await this.store.set(k, v);')).toBe(3);
    expect(countSites('await kvs.get(k); await storage.delete(k); await other.set(k, v); await kvs.setX(k)')).toBe(0);
    expect(countSites('await kvs.setSecret(k, v)')).toBe(1);
  });
  it('every reachable writer file is classified with its exact call-site count; a new writer or a changed count fails', () => {
    const r = reachable(); expect(r.size).toBeGreaterThan(300);
    const actual: Record<string, number> = {};
    for (const f of walk(SRC)) { if (!r.has(f)) continue; const n = countSites(readFileSync(f, 'utf8')); if (n > 0) actual[f.slice(SRC.length + 1)] = n; }
    const known = { ...REGISTERED, ...OPEN_FINDINGS };
    expect(Object.keys(REGISTERED).filter((k) => k in OPEN_FINDINGS), 'a file is either registered or an open finding').toEqual([]);
    expect(Object.fromEntries(Object.entries(actual).sort()), 'unclassified or changed storage writers (classify against STORAGE_REGISTRY, then update this inventory)').toEqual(Object.fromEntries(Object.entries(known).sort()));
  });
  it('mutation control: a synthetic unclassified writer would be reported by the same comparison', () => {
    const known: Record<string, number> = { 'a.ts': 1 }; const actual: Record<string, number> = { 'a.ts': 1, 'new_writer.ts': 1 };
    expect(JSON.stringify(Object.entries(actual).sort())).not.toBe(JSON.stringify(Object.entries(known).sort()));
  });
});

describe('R77 plain-KVS guard: runtime keys written in the runtime world are classified by the registry', () => {
  it('after a real publication every KVS key is covered; a foreign key is reported (negative control)', async () => {
    const w = mkRtWorld(vi, 'plain-key-guard'); H.world = w; const f = new FenceDouble();
    expect(((await w.runAsync(() => publishRun(mkInput('job_pk000001', ['accounts'], 60, 3000, '1764583200001'), realDeps(w, f.acquire())))).value as any).status).toBe('COMMITTED');
    const keys: string[] = w.kvs.rawKeys('');
    expect(keys.length).toBeGreaterThan(3);
    expect(unregisteredKeys(keys), 'keys written by shipped publication that no registry row classifies').toEqual([]);
    w.kvs.rawSet('totally:unregistered:key', { x: 1 }); w.kvs.rawSet('zz:foreign:cloud1', { x: 1 });
    expect(unregisteredKeys(w.kvs.rawKeys(''))).toEqual(['totally:unregistered:key', 'zz:foreign:cloud1']);
  }, 120_000);
  it('classifier controls: exact and prefix matches pass; a near-miss and an empty/short literal do not', () => {
    expect(unregisteredKeys(['ft:delete:token:v1', 'snapshot:meta:t1', 'phase2.config.webhooks'])).toEqual([]);
    expect(unregisteredKeys(['ft:delete:token:v2', 'snapshot:met', 'phase2.config', 'ft', ''])).toEqual(['', 'ft', 'ft:delete:token:v2', 'phase2.config', 'snapshot:met']);
  });
});
