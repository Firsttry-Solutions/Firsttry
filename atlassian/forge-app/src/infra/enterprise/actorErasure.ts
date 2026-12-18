/**
 * Actor erasure (R68, ID-1): erasing a person's link UNATTRIBUTES the governance record it points to. The record's `actor` field is outside the content hash and the chain
 * (governanceRecord.ts), so replacing it with NONE leaves the hash, the lineage and the ledger head valid; this is the only field ever rewritten, and only in this direction
 * (PSEUDONYM -> NONE). The rewrite is one conditional write that expects the exact cell version read (a concurrent change makes it CONFLICT, nothing applied). Order: record
 * first, link second, so an interruption leaves the link in place and a re-run completes (idempotent: an already unattributed record only loses its link).
 * The result carries a redaction proof (hash before == hash after, the actor kind now NONE, the link gone) and an audit event without any pseudonym.
 * LIMIT (stated): separation-of-duties evidence that depended on the erased pseudonym is not re-derivable afterwards; that is the purpose of erasure.
 */
import { validateGovernanceRecord, RECORD_KINDS, RECORD_ID_PREFIX, type RecordKind } from '../../domain/enterprise/governanceRecord';
import { recordKey } from '../../domain/enterprise/storageKeys';
import { sha256Hex } from '../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import { PAYLOAD_VALIDATORS } from '../../domain/enterprise/decisions/payloads';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { AuditEvent } from '../../domain/enterprise/sharedContracts';
import type { ActorLinkStore } from './actorLinkStore';

export type ActorErasureStatus = 'UNATTRIBUTED' | 'ALREADY_UNATTRIBUTED' | 'NOT_FOUND' | 'CONFLICT' | 'INVALID';
export interface ActorErasureResult {
  status: ActorErasureStatus; recordId: string | null; contentHashBefore: string | null; contentHashAfter: string | null; actorKindAfter: 'NONE' | 'SYSTEM_JOB' | null; linkRemoved: boolean; audit: AuditEvent | null;
}
const RECORD_ID = /^[a-z]{3}_[0-9a-f]{32}$/;
const result = (status: ActorErasureStatus, recordId: string | null, o: Partial<ActorErasureResult> = {}): ActorErasureResult => ({ status, recordId, contentHashBefore: null, contentHashAfter: null, actorKindAfter: null, linkRemoved: false, audit: null, ...o });

export async function eraseActorAttribution(deps: { store: GovernanceStore; links: ActorLinkStore; nowMs: number }, recordId: string): Promise<ActorErasureResult> {
  if (typeof recordId !== 'string' || !RECORD_ID.test(recordId)) return result('INVALID', null);
  const kind = RECORD_KINDS.find((k: RecordKind) => recordId.startsWith(`${RECORD_ID_PREFIX[k]}_`));
  if (!kind) return result('INVALID', null);
  const key = recordKey(kind, recordId);
  const cell = await deps.store.get(key);
  if (!cell) { const had = (await deps.links.get(recordId)) !== null; if (had) await deps.links.erase(recordId); return result('NOT_FOUND', recordId, { linkRemoved: had }); }
  let raw: unknown; try { raw = JSON.parse(cell.value); } catch { return result('INVALID', recordId); }
  const v = validateGovernanceRecord(raw, { payloadValidators: PAYLOAD_VALIDATORS });
  if (!v.ok || v.value.recordId !== recordId) return result('INVALID', recordId);
  const rec = v.value;
  let status: ActorErasureStatus = 'ALREADY_UNATTRIBUTED';
  if (rec.actor.kind === 'PSEUDONYM') {
    const next = { ...(raw as Record<string, unknown>), actor: NO_ACTOR };
    const again = validateGovernanceRecord(next, { payloadValidators: PAYLOAD_VALIDATORS });
    if (!again.ok || again.value.contentHash !== rec.contentHash) return result('INVALID', recordId);   // the hash must be unchanged by construction; never write otherwise
    const t = await deps.store.transact([{ key, expectVersion: cell.version, value: JSON.stringify(next) }]);
    if (t.status !== 'COMMITTED') return result('CONFLICT', recordId, { contentHashBefore: rec.contentHash });
    status = 'UNATTRIBUTED';
  }
  const had = (await deps.links.get(recordId)) !== null;
  await deps.links.erase(recordId);
  const audit: AuditEvent = {
    eventId: `ev_${sha256Hex(`ACTOR_ATTRIBUTION_ERASED\n${recordId}\n${rec.contentHash}`).slice(0, 32)}`, occurredAtUtc: new Date(deps.nowMs).toISOString(), kind: 'ACTOR_ATTRIBUTION_ERASED',
    actor: NO_ACTOR, capability: null, outcome: 'ALLOWED', subjectRef: recordId, evidenceContentHash: rec.contentHash, reasonCode: status,
  };
  return result(status, recordId, { contentHashBefore: rec.contentHash, contentHashAfter: rec.contentHash, actorKindAfter: 'NONE', linkRemoved: had, audit });
}
