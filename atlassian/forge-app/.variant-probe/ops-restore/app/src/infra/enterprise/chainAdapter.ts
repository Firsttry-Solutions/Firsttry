/**
 * ChainPort over the REAL hash chain (src/governance/hashChain.ts) with the G06 kind switch: a governance RUN MANIFEST is registered with the same hash formula as a
 * snapshot, without changing the hash, the stored bytes or the verification of any existing snapshot entry.
 *
 * REGISTRATION ORDER (publication.ts steps 4 to 6; every earlier write has already been verified by re-reading storage):
 *   a. lookup: a live entry with the same (snapshotKey, payload hash) is returned and NOTHING is appended (idempotent). If that entry is the last one and the head was not
 *      written yet (an interrupted append), the head is repaired first, so the chain is consistent before the caller commits.
 *   b. append entry  ft:chain:v2:e:<index>   create-only claim of the next index (hashChain.ts; two appenders cannot take the same index)
 *   c. write head    ft:chain:v2:head        (a crash between b and c leaves INCOMPLETE_APPEND_RECOVERABLE, repaired by the next register or by `repairChainHead`)
 *   d. the caller writes the COMMIT MARKER (job record COMMITTED carrying this registration, including `appendedUtc`): the anchor that outlives the 90-day chain entry.
 * AFTER AN INTERRUPTION: before b nothing exists; between b and c an entry without a head (detectable: reconcileChainRegistrations REGISTERED_PENDING_COMMIT, chain
 * reconciliation INCOMPLETE_APPEND_RECOVERABLE; recovered by the next register/resume); between c and d a registered entry with a DRAFT job (REGISTERED_PENDING_COMMIT: resume
 * re-uses it, no second entry). RESIDUAL: the chain is append-only, so an entry whose job is later abandoned stays (ABANDONED_AFTER_REGISTRATION, explained by the abandonment
 * record); and two registrants that both pass the lookup before either appends can leave a DUPLICATE entry for the same (key, hash): the lowest index is the canonical registration
 * every reader returns, the other is reported by reconcileChainRegistrations as DUPLICATE_REGISTRATION (informational; it cannot be removed).
 */
import { appendToChain, listLiveChainEntries, readChain, repairChainHead, verifyChainLinks, CHAIN_RETENTION_MS, RUN_MANIFEST_CHAIN_SCHEMA, validateRunManifestChainPayload, type SnapshotHashChain } from '../../governance/hashChain';
import { chainPayloadHash } from '../../domain/enterprise/governanceRecord';
import { verifyRunAnchor, type AnchorVerdict } from '../../domain/enterprise/chainAnchor';
import { readJobRecord } from '../../domain/enterprise/jobRecord';
import { validateRunManifest, runManifestKey } from '../../domain/enterprise/runManifest';
import type { ChainPort, ChainRegistration, ChainRequest, KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';

const toRegistration = (e: SnapshotHashChain): ChainRegistration => ({
  chainIndex: e.chainIndex, chainHash: e.chainHash, previousHash: e.previousHash, snapshotHash: e.snapshotHash, snapshotKey: e.snapshotKey ?? '', appendedUtc: e.appendedUtc,
});

/** The canonical registration of (snapshotKey, payload hash) among live entries: the LOWEST index. */
const canonicalOf = (entries: readonly SnapshotHashChain[], snapshotKey: string, snapshotHash: string): SnapshotHashChain | null => {
  const hits = entries.filter((e) => e.kind === 'RUN_MANIFEST' && e.snapshotKey === snapshotKey && e.snapshotHash === snapshotHash).sort((a, b) => a.chainIndex - b.chainIndex);
  return hits.length > 0 ? hits[0] : null;
};

export function createChainPort(deps: { clock: Clock }): ChainPort {
  if (!deps || !deps.clock || typeof deps.clock.nowMs !== 'function') throw new Error('CHAIN_PORT_DEPS_INVALID');
  const validated = (r: ChainRequest): { snapshotHash: string } => {
    if (!r || typeof r.snapshotKey !== 'string' || r.snapshotKey !== runManifestKey(String((r.payload as { runId?: unknown } | null)?.runId ?? ''))) throw new Error('CHAIN_REQUEST_INVALID');
    validateRunManifestChainPayload(r.payload);
    return { snapshotHash: chainPayloadHash(r.payload) };
  };
  return {
    async lookup(r) {
      const { snapshotHash } = validated(r);
      const hit = canonicalOf(await listLiveChainEntries(deps.clock.nowMs()), r.snapshotKey, snapshotHash);
      return hit ? toRegistration(hit) : null;
    },
    async register(r) {
      const { snapshotHash } = validated(r);
      const existing = canonicalOf(await listLiveChainEntries(deps.clock.nowMs()), r.snapshotKey, snapshotHash);
      if (existing) {
        const status = await repairChainHead(deps.clock.nowMs());
        if (status === 'INCONSISTENT') throw new Error('CHAIN_INCONSISTENT');
        return toRegistration(existing);
      }
      const appended = await appendToChain(r.payload, new Date(deps.clock.nowMs()).toISOString(), { snapshotKey: r.snapshotKey, kind: 'RUN_MANIFEST' });
      // If a concurrent registrant appended the same pair first, the lowest index is the registration every reader sees.
      const canonical = canonicalOf(await listLiveChainEntries(deps.clock.nowMs()), r.snapshotKey, snapshotHash) ?? appended;
      return toRegistration(canonical);
    },
    async listRegistrations() {
      return (await listLiveChainEntries(deps.clock.nowMs())).map(toRegistration);
    },
  };
}

/** Verifies the chain anchor of a retained run (job record + stored manifest + live chain). Reads only. */
export async function readRunAnchor(runId: string, kv: KvStore, clock: Clock): Promise<AnchorVerdict> {
  const rec = await readJobRecord(kv, runId);
  const run = validateRunManifest(await kv.get(runManifestKey(runId)));
  const nowMs = clock.nowMs();
  const entries = await listLiveChainEntries(nowMs);
  const state = await readChain();
  const links = state ? verifyChainLinks(state) : null;
  return verifyRunAnchor({
    runId, runManifestHash: run.ok ? run.value.runHash : null, recorded: rec?.chain ?? null, committedAtUtc: rec?.job.state === 'COMMITTED' ? rec.job.decidedAtUtc : null,
    liveEntries: entries, liveLinks: links ? links.verified : null, nowMs, chainRetentionMs: CHAIN_RETENTION_MS,
  });
}

export { RUN_MANIFEST_CHAIN_SCHEMA };
