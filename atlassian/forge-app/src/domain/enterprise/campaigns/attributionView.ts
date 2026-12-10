/**
 * Dual-read of campaign payloads (R76F IDENT2, C4.2). Stored records are v1 (pseudonyms inside the hash) or v2 (commitments inside the hash, identity in a bound, erasable link outside it).
 * Consumers keep working on the v1 SHAPE: this module resolves a stored record into a VIEW through the attribution port.
 *   - v1 record: returned unchanged (readable, but the pseudonym stays in the hashed bytes until the record is transformed: see identityTransformation.ts).
 *   - v2 slot whose link verifies (ATTRIBUTED): the pseudonym, in memory only. The view is NEVER written back.
 *   - v2 slot erased / missing / mismatched / unverified: the ERASED sentinel. An unresolved identity has NO authority (it matches no actor and is never an approver or an independent reviewer): fail closed.
 */
import { ERASED_ACTOR_REF } from '../roleAssignments';
import { immutableCoreHashOf, type CampaignInstancePayload, type ReviewItemPayload, type StoredAssignee } from './payloads';
import { verifySlot, slotLinkId, validateStoredLink, type AttributionPurpose, type AttributionVerdict } from '../attributionBinding';
import type { GovernanceRecord } from '../governanceRecord';
import type { AssigneeRef } from './types';

export interface AttributionPort {
  readonly scopeDigest: string;
  /** The stored link cell (any shape) or null. */
  getLink(recordId: string, slotId: string): Promise<unknown | null>;
  /** The subject's binding key, or null (destroyed / unavailable). */
  keyFor(actorRef: string): Promise<Uint8Array | null>;
}
export const APPROVER_PURPOSE: AttributionPurpose = 'campaign-approver';
export const ASSIGNEE_PURPOSE: AttributionPurpose = 'item-assignee';
export const ASSIGNEE_SLOT = 'assignee';

export async function resolveSlot(port: AttributionPort, ctx: { recordId: string; slotId: string; purpose: AttributionPurpose }, boundHash: string, commitment: string | null): Promise<AttributionVerdict> {
  const stored = commitment === null ? null : await port.getLink(ctx.recordId, ctx.slotId);
  const l = stored === null ? null : validateStoredLink(stored);
  const key = l !== null && !('erased' in l) ? await port.keyFor(l.actorRef) : null;
  return verifySlot({ scopeDigest: port.scopeDigest, ...ctx }, boundHash, commitment, stored, key);
}

/** Approver pseudonyms the campaign can still ATTRIBUTE, plus counts of the rest. v1: the hashed list. */
export async function resolveApprovers(rec: GovernanceRecord, port: AttributionPort | null): Promise<{ refs: string[]; unresolved: number; version: 1 | 2 }> {
  const p = rec.payload as unknown as CampaignInstancePayload;
  if (p.attrVersion !== 2) return { refs: [...(p.approvers ?? [])], unresolved: 0, version: 1 };
  const slots = p.approverSlots ?? []; const refs: string[] = []; let unresolved = 0;
  const bound = immutableCoreHashOf(p);
  for (const s of slots) {
    if (port === null) { unresolved++; continue; }
    const v = await resolveSlot(port, { recordId: p.rootRecordId, slotId: s.slotId, purpose: APPROVER_PURPOSE }, bound, s.commitment);
    if (v.state === 'ATTRIBUTED' && v.actorRef !== null) refs.push(v.actorRef); else unresolved++;
  }
  return { refs: refs.sort(), unresolved, version: 2 };
}

/** The assignee as consumers expect it (`ACTOR` + pseudonym | `ROLE_SLOT`). Unresolvable => the ERASED sentinel (matches no person). */
export async function resolveAssignee(rec: GovernanceRecord, port: AttributionPort | null): Promise<AssigneeRef | null> {
  const p = rec.payload as unknown as ReviewItemPayload;
  const a = p.assignment?.assignee as AssigneeRef | StoredAssignee | undefined;
  if (!a) return null;
  if (a.kind === 'ACTOR' || a.kind === 'ROLE_SLOT') return a as AssigneeRef;
  if (a.kind === 'ACTOR_ERASED' || port === null) return { kind: 'ACTOR', ref: ERASED_ACTOR_REF };
  const v = await resolveSlot(port, { recordId: rec.recordId, slotId: ASSIGNEE_SLOT, purpose: ASSIGNEE_PURPOSE }, rec.contentHash, a.ref);
  return { kind: 'ACTOR', ref: v.state === 'ATTRIBUTED' && v.actorRef !== null ? v.actorRef : ERASED_ACTOR_REF };
}
/** A record copy whose assignment carries the resolved assignee, for READ paths only (the hash field is left as stored; the copy must never be validated or persisted). */
export async function viewItemRecord(rec: GovernanceRecord, port: AttributionPort | null): Promise<GovernanceRecord> {
  const p = rec.payload as unknown as ReviewItemPayload;
  if (!p.assignment) return rec;
  const k = (p.assignment.assignee as { kind: string }).kind;
  if (k === 'ACTOR' || k === 'ROLE_SLOT') return rec;
  const assignee = await resolveAssignee(rec, port);
  return Object.freeze({ ...rec, payload: { ...rec.payload, assignment: { ...p.assignment, assignee } } }) as unknown as GovernanceRecord;
}
export { slotLinkId };

export interface SlotRef { recordId: string; slotId: string; purpose: AttributionPurpose }
/** Writer side of the port (production: infra/enterprise/attributionStore.ts createAttributionWriter). */
export interface AttributionWriter extends AttributionPort {
  /** Creates (create-only, idempotent: the nonce is deterministic) the UNSEALED link of a slot and returns the commitment to put in the hashed payload. Creates the subject's binding key when needed. Throws on failure. */
  prepare(slot: SlotRef, actorRef: string): Promise<{ commitment: string }>;
  /** Seals the link once the record exists (`boundHash` = its content hash, or immutable-core hash). */
  seal(slot: SlotRef, boundHash: string, actorRef: string): Promise<'SEALED' | 'ALREADY_SEALED' | 'REFUSED'>;
}
