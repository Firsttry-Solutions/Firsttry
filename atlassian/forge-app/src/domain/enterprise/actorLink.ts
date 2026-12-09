/**
 * Actor link (R68, ID-1; design AI-04/AI-05): the erasable record that ties a governance record to the pseudonym of the person who made it, and the commitment that can be
 * verified against it. Pure. `commitmentOf` = sha256("ft-actcommit:v1:" + recordId + ":" + actorRef + ":" + nonce): it cannot be reversed to the pseudonym without the link, so a
 * record that carries ONLY the commitment stays hash-verifiable after its link is erased. The actor field is outside the content hash, so erasing a link UNATTRIBUTES the record (infra/enterprise/actorErasure.ts: actor -> NONE in one conditional write, hash and chain unchanged, proven by tests/runtime/identityErasure.test.ts).
 */
import { sha256Hex } from './canonical';
import { parseActorRef, type ActorRef } from './actorRef';

export interface ActorLink { readonly recordId: string; readonly actorRef: string; readonly nonce: string }
const REC = /^[a-z]{3}_[0-9a-f]{32}$/, NONCE = /^[0-9a-f]{32}$/;
export const commitmentOf = (l: ActorLink): string => sha256Hex(`ft-actcommit:v1:${l.recordId}:${l.actorRef}:${l.nonce}`);
export function buildActorLink(recordId: string, actor: ActorRef, nonceHex: string): ActorLink | null {
  const a = parseActorRef(actor);
  if (!a.ok || a.value.kind !== 'PSEUDONYM' || !REC.test(recordId) || !NONCE.test(nonceHex)) return null;   // only a person is linked: SYSTEM_JOB and NONE have nothing to link
  return Object.freeze({ recordId, actorRef: a.value.ref as string, nonce: nonceHex });
}
export function validateActorLink(v: unknown): ActorLink | null {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join() !== 'actorRef,nonce,recordId') return null;
  const o = v as ActorLink;
  return typeof o.actorRef === 'string' && /^ap1_[0-9a-f]{16}$/.test(o.actorRef) && REC.test(o.recordId) && NONCE.test(o.nonce) ? o : null;
}
