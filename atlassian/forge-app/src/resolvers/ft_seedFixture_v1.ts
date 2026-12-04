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
import { acquireLock, releaseLock, isAlreadyExists } from '../infra/kvlock';
import { commitWithRetention, readLive, liveHistory, RETENTION_TTL } from '../infra/retention';
import { GENESIS_HASH, chainEntryKey, CHAIN_HEAD_KEY } from '../governance/hashChain';
import { canonicalStringify } from '../utils/canonicalJson';
import { SNAPSHOT_SCHEMA_VERSION, RULESET_VERSION } from '../governance/snapshotSchema';
import { buildPhase1ChainPayload } from './ft_runAccessIntelligence_v1';
import { deletionInProgress } from './ft_deleteSnapshots_v1';

/** Collections added per invocation. Each costs about three writes and no reads, so 40 stay far inside the 25 s runtime and the 4,000 writes per minute quota. */
export const MAX_PER_CALL = 40;
const sha256Hex = (o: unknown) => createHash('sha256').update(canonicalStringify(o), 'utf8').digest('hex');

export const handler = async (request: any): Promise<any> => {
  const p = request?.payload ?? request ?? {};
  const count = p.count;
  if (!Number.isInteger(count) || count < 1 || count > MAX_PER_CALL) return { ok: false, status: 'FAILED', reasonCode: 'INVALID_INPUT', reason: 'count must be a whole number from 1 to ' + MAX_PER_CALL };
  const lock = await acquireLock('seed');
  if (lock.acquired === false) return { ok: false, status: 'FAILED', reasonCode: 'OPERATION_IN_PROGRESS', reason: 'A collection or deletion is running.' };
  try {
    if (await deletionInProgress()) return { ok: false, status: 'FAILED', reasonCode: 'DELETION_IN_PROGRESS', reason: 'A deletion is in progress.' };
    // Continue the chain exactly where the head says it ends, in memory: no query over the existing entries is needed.
    const head: any = await kvs.get(CHAIN_HEAD_KEY);
    let lastIndex = Number.isInteger(head?.lastIndex) ? head.lastIndex : -1;
    let lastHash: string = typeof head?.lastHash === 'string' ? head.lastHash : GENESIS_HASH;
    let entries: any[] = liveHistory(((await readLive('ft:snapshot:index:v1')) as any)?.entries);
    let lastMeta: any = null; let lastSnapshotId = '';
    let idMs = Date.now();
    for (let i = 0; i < count; i++) {
      idMs++;
      while ((await kvs.get(`ft:snapshot:governance:${idMs}`)) !== undefined) idMs++;
      const snapshotId = `ft:snapshot:governance:${idMs}`;
      const createdAtUtc = new Date(idMs).toISOString();
      const canonicalHash = createHash('sha256').update(`synthetic:${snapshotId}`).digest('hex');
      const snapshot = { snapshotId, synthetic: true, schemaVersion: 'L0', createdAtUtc, canonicalHash, totals: { totalUsers: 0, activeUsers: 0, externalUsers: 0 } };
      const payload = buildPhase1ChainPayload({ siteId: 'staging-fixture', generatedUtc: createdAtUtc, totalUsers: 0, activeUsers: 0, externalUsers: 0, globalAdminCount: 0, publicProjectCount: 0, toxicFindingCount: 0, riskScore: 0, canonicalHash });
      const index = lastIndex + 1;
      const chainHash = sha256Hex({ previousHash: lastHash, snapshotPayload: payload });
      const entry = { chainIndex: index, snapshotHash: sha256Hex(payload), previousHash: lastHash, chainHash, appendedUtc: createdAtUtc, schemaVersion: SNAPSHOT_SCHEMA_VERSION, ruleSetVersion: RULESET_VERSION, snapshotKey: snapshotId };
      try {
        await kvs.set(chainEntryKey(index), entry, { keyPolicy: 'FAIL_IF_EXISTS', ttl: RETENTION_TTL });   // same registration-first protocol as a real collection
      } catch (e: any) {
        if (!isAlreadyExists(e)) throw e;
        // An earlier call was killed between the entry and the head: adopt that entry if it links to the chain end, advance the head, and go on.
        const ex: any = await kvs.get(chainEntryKey(index));
        if (!ex || ex.previousHash !== lastHash || typeof ex.chainHash !== 'string') throw new Error('chain entry conflict at index ' + index);
        await kvs.set(CHAIN_HEAD_KEY, { lastIndex: index, lastHash: ex.chainHash }, { ttl: RETENTION_TTL });
        lastIndex = index; lastHash = ex.chainHash; i--; continue;
      }
      await kvs.set(CHAIN_HEAD_KEY, { lastIndex: index, lastHash: chainHash }, { ttl: RETENTION_TTL });
      await kvs.set(snapshotId, snapshot, { ttl: RETENTION_TTL });
      lastIndex = index; lastHash = chainHash; lastSnapshotId = snapshotId;
      lastMeta = { snapshotId, snapshotKind: 'GOVERNANCE', origin: 'SYNTHETIC_FIXTURE', initiator: 'staging-fixture', createdAtUtc, exportEligible: false, canonicalHash, schemaVersion: 'L0', containsText: 'Synthetic staging fixture.', totals: snapshot.totals, riskModel: null, exposure: null, toxicFindings: null, data: { phase1AccessScan: true, riskModel: null, totals: snapshot.totals, canonicalHash } };
      entries = liveHistory([{ snapshotId, createdAtUtc, canonicalHash, totalUsers: 0, activeUsers: 0, customerAccounts: 0, appAccounts: 0, projects: 0, globalAdminCount: 0, findingKeys: [], grantsStatus: 'NOT_EVALUATED' }, ...entries]);
    }
    // Pointers and the history index move once per call, to the newest synthetic snapshot, in one atomic commit (the snapshot is already stored).
    await commitWithRetention([['ft:snapshot:last:v1', lastMeta], ['ft:snapshot:index:v1', { schemaVersion: 1, entries }], ['ft:snapshot:latest:governance', lastMeta]]);
    console.log('[FT_SEED_FIXTURE]', JSON.stringify({ added: count, lastIndex, last: lastSnapshotId.slice(-6) }));
    return { ok: true, status: 'SEEDED', added: count, lastIndex };
  } finally {
    await releaseLock(lock.owner);
  }
};
