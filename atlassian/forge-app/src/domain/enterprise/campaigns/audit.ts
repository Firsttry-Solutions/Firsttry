/** Audit events as returned data (no ambient logging, no identifiers). The event id is deterministic from its content, so a replayed operation yields the same id. */
import { sha256Hex, canonicalJson } from '../canonical';
import type { AuditEvent, Capability } from '../sharedContracts';
import type { ActorRef } from '../actorRef';

export interface AuditInput {
  kind: string; occurredAtUtc: string; actor: ActorRef; capability: Capability | null; outcome: AuditEvent['outcome'];
  subjectRef: string | null; evidenceContentHash: string | null; reasonCode: string | null; discriminator?: string;
}
export function makeAuditEvent(i: AuditInput): AuditEvent {
  const eventId = `aud_${sha256Hex(canonicalJson({ k: i.kind, s: i.subjectRef, o: i.outcome, r: i.reasonCode, a: i.actor.ref, d: i.discriminator ?? null })).slice(0, 32)}`;
  return { eventId, occurredAtUtc: i.occurredAtUtc, kind: i.kind, actor: i.actor, capability: i.capability, outcome: i.outcome, subjectRef: i.subjectRef, evidenceContentHash: i.evidenceContentHash, reasonCode: i.reasonCode };
}
