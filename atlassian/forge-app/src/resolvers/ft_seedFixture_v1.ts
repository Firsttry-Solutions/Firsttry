/**
 * STAGING FIXTURE SEEDER. This file exists ONLY on the branch fixture/staging-seeder and in the throw-away staging build made from it. It is
 * never part of the commercial release artifact (the release candidate is a different commit with a different asset digest, and the release
 * guard approves each artifact separately).
 *
 * Purpose: let an administrator prepare a deterministic, disposable evidence dataset on the isolated staging installation in a few clicks
 * instead of hundreds of manual collections, so that multi-batch deletion can be accepted against the real hosted storage. It writes records of
 * exactly the shape and through exactly the same protocol as a real collection (registration in the hash chain first, then one atomic commit of
 * the snapshot, both pointers and the history index, each with the 90-day TTL), marked synthetic and not export-eligible. It holds the shared
 * lock, refuses while a deletion is open, is administrator-only (registered through adminOnly), reads no Jira data and sends nothing anywhere.
 */
import { createHash } from 'node:crypto';
import { kvs } from '@forge/kvs';
import { acquireLock, releaseLock } from '../infra/kvlock';
import { commitWithRetention, readLive, liveHistory } from '../infra/retention';
import { appendToChain } from '../governance/hashChain';
import { buildPhase1ChainPayload } from './ft_runAccessIntelligence_v1';
import { deletionInProgress } from './ft_deleteSnapshots_v1';

export const MAX_PER_CALL = 25;

export const handler = async (request: any): Promise<any> => {
  const p = request?.payload ?? request ?? {};
  const count = p.count;
  if (!Number.isInteger(count) || count < 1 || count > MAX_PER_CALL) return { ok: false, status: 'FAILED', reasonCode: 'INVALID_INPUT', reason: 'count must be a whole number from 1 to ' + MAX_PER_CALL };
  const lock = await acquireLock('seed');
  if (lock.acquired === false) return { ok: false, status: 'FAILED', reasonCode: 'OPERATION_IN_PROGRESS', reason: 'A collection or deletion is running.' };
  try {
    if (await deletionInProgress()) return { ok: false, status: 'FAILED', reasonCode: 'DELETION_IN_PROGRESS', reason: 'A deletion is in progress.' };
    let added = 0;
    let entries: any[] = liveHistory(((await readLive('ft:snapshot:index:v1')) as any)?.entries);
    for (let i = 0; i < count; i++) {
      let idMs = Date.now();
      while ((await kvs.get(`ft:snapshot:governance:${idMs}`)) !== undefined) idMs++;
      const snapshotId = `ft:snapshot:governance:${idMs}`;
      const createdAtUtc = new Date(idMs).toISOString();
      const canonicalHash = createHash('sha256').update(`synthetic:${snapshotId}`).digest('hex');
      const snapshot = { snapshotId, synthetic: true, schemaVersion: 'L0', createdAtUtc, canonicalHash, totals: { totalUsers: 0, activeUsers: 0, externalUsers: 0 } };
      const meta = { snapshotId, snapshotKind: 'GOVERNANCE', origin: 'SYNTHETIC_FIXTURE', initiator: 'staging-fixture', createdAtUtc, exportEligible: false, canonicalHash, schemaVersion: 'L0', containsText: 'Synthetic staging fixture.', totals: snapshot.totals, riskModel: null, exposure: null, toxicFindings: null, data: { phase1AccessScan: true, riskModel: null, totals: snapshot.totals, canonicalHash } };
      entries = liveHistory([{ snapshotId, createdAtUtc, canonicalHash, totalUsers: 0, activeUsers: 0, customerAccounts: 0, appAccounts: 0, projects: 0, globalAdminCount: 0, findingKeys: [], grantsStatus: 'NOT_EVALUATED' }, ...entries]);
      const chainPayload = buildPhase1ChainPayload({ siteId: 'staging-fixture', generatedUtc: createdAtUtc, totalUsers: 0, activeUsers: 0, externalUsers: 0, globalAdminCount: 0, publicProjectCount: 0, toxicFindingCount: 0, riskScore: 0, canonicalHash });
      await appendToChain(chainPayload, createdAtUtc, { snapshotKey: snapshotId });
      await commitWithRetention([[snapshotId, snapshot], ['ft:snapshot:last:v1', meta], ['ft:snapshot:index:v1', { schemaVersion: 1, entries }], ['ft:snapshot:latest:governance', meta]]);
      added++;
    }
    console.log('[FT_SEED_FIXTURE]', JSON.stringify({ added }));
    return { ok: true, status: 'SEEDED', added };
  } finally {
    await releaseLock(lock.owner);
  }
};
