/**
 * EvidenceDocumentPort over COMMITTED SHARDED runs (R68 B2): builds the format 4 evidence document of a run from its stored dataset chunks, by the SAME builder as the
 * shipped export (`buildEvidenceDocument`), so the format 5 pack stays verifiable by the existing offline verifier. Honest by construction:
 *  - coverage per dataset is the dataset manifest's own state; a run without the deep datasets (shallow or scheduled) has grants NOT_EVALUATED (`GRANTS_NOT_IN_SHARDED_RUN`);
 *    a run with them carries the findings derived by the shipped builders (shardedSnapshot.ts): absence of findings is never an all-clear;
 *  - administrators are NOT_EVALUATED (group lookup is not in the plane); the collection duration is not recorded for a sharded run and is stated as 0;
 *  - only the datasets it can read within one invocation are read (at most the chunk-size bound chunks per dataset): a larger run answers null = EVIDENCE_DOCUMENT_UNAVAILABLE,
 *    never a document built from a part of the data.
 * Read-only; no account identifier, name or e-mail address is read into the document (accounts contribute only type and active counts).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { materializeShardedSnapshot } from './shardedSnapshot';
import { buildEvidenceDocument } from '../../export/evidencePack';
import type { EvidenceDocumentPort } from './exportSource';

export type EvidenceDocumentOutcome = { ok: true; doc: NonNullable<Awaited<ReturnType<EvidenceDocumentPort['evidenceDocument']>>> } | { ok: false; code: string };

export function createShardedEvidenceDocumentPort(kv: KvStore): EvidenceDocumentPort & { evidenceDocumentOutcome(run: Parameters<EvidenceDocumentPort['evidenceDocument']>[0], ctx: Parameters<EvidenceDocumentPort['evidenceDocument']>[1]): Promise<EvidenceDocumentOutcome> } {
  const outcome = async (run: Parameters<EvidenceDocumentPort['evidenceDocument']>[0], ctx: Parameters<EvidenceDocumentPort['evidenceDocument']>[1]): Promise<EvidenceDocumentOutcome> => {
    const m = await materializeShardedSnapshot(kv, run.runId);
    if (m.status !== 'OK') return { ok: false, code: `SNAPSHOT_${String(m.status)}` };
    try { return { ok: true, doc: buildEvidenceDocument(m.snapshot, ctx) }; } catch { return { ok: false, code: 'EVIDENCE_DOCUMENT_BUILD_FAILED' }; }
  };
  return {
    evidenceDocumentOutcome: outcome,
    async evidenceDocument(run, ctx) { const o = await outcome(run, ctx); return o.ok ? o.doc : null; },
  };
}
