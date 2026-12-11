/**
 * ActorRef: an opaque, pseudonymous reference to the person who performed a governed action.
 *
 * The actor-identity model is NOT decided (privacy assessment pending: r64 enterprise assurance matrix section 3.2, options A/B/C/C2), so this type is
 * deliberately thin and swappable. It can hold only:
 *   { kind: 'PSEUDONYM', ref: 'ap1_<16 hex>' }   an HMAC-derived per-install reference, or
 *   { kind: 'NONE',      ref: null }             no actor recorded.
 * There is no field for a raw Atlassian account id, display name or e-mail address, and `parseActorRef` rejects any value that is not exactly the
 * pseudonym format. The HMAC secret never enters this module: `ActorHmac` is an interface, the implementation (storage of the secret) belongs to a later,
 * privacy-approved slice. Nothing here logs, stores or echoes its input.
 */
import { fail, type Validation } from './canonical';

declare const ACTOR_BRAND: unique symbol;
export type ActorRef = (
  | { readonly kind: 'PSEUDONYM'; readonly ref: string }
  | { readonly kind: 'NONE'; readonly ref: null }
  /** R68 (ID-1): the actor of scheduled and asynchronous runs. It is NOT a person: it has no reference, equals nobody (never separated from anyone, never an approver), and carries no person capability. */
  | { readonly kind: 'SYSTEM_JOB'; readonly ref: null }
) & { readonly [ACTOR_BRAND]: true };

/** Provider of the per-install keyed hash. The secret lives behind this interface and is never visible to the domain code. */
export interface ActorHmac { hmacSha256Hex(message: string): string }

export const ACTOR_REF_PATTERN = /^ap1_[0-9a-f]{16}$/;
export const ACTOR_HMAC_DOMAIN = 'ft-actor:v1:';
const ACCOUNT_INPUT = /^[A-Za-z0-9:_.-]{1,128}$/;
const HEX64_LOWER = /^[0-9a-f]{64}$/;

export const NO_ACTOR: ActorRef = Object.freeze({ kind: 'NONE', ref: null }) as ActorRef;
export const SYSTEM_JOB_ACTOR: ActorRef = Object.freeze({ kind: 'SYSTEM_JOB', ref: null }) as ActorRef;

/**
 * Derive the pseudonym for an identifier held in memory by the caller. The identifier is read once to build the HMAC message and is not retained.
 * Errors carry fixed codes only; the input is never included in a message.
 */
export function derivePseudonym(identifier: string, hmac: ActorHmac): ActorRef {
  if (typeof identifier !== 'string' || !ACCOUNT_INPUT.test(identifier)) throw new Error('ACTOR_INPUT_INVALID');
  const out = hmac.hmacSha256Hex(ACTOR_HMAC_DOMAIN + identifier);   // a throwing provider propagates unchanged
  if (typeof out !== 'string' || !HEX64_LOWER.test(out)) throw new Error('ACTOR_PSEUDONYM_DERIVATION_FAILED');
  return Object.freeze({ kind: 'PSEUDONYM', ref: `ap1_${out.slice(0, 16)}` }) as ActorRef;
}

/** The only entry point for stored or deserialised actors. Never echoes the rejected value. */
export function parseActorRef(input: unknown): Validation<ActorRef> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('ACTOR_INVALID_SHAPE');
  const keys = Object.keys(input).sort().join(',');
  if (keys !== 'kind,ref') return fail('ACTOR_INVALID_FIELDS');
  const { kind, ref } = input as { kind: unknown; ref: unknown };
  if (kind === 'NONE') return ref === null ? { ok: true, value: NO_ACTOR } : fail('ACTOR_NONE_MUST_HAVE_NULL_REF');
  if (kind === 'SYSTEM_JOB') return ref === null ? { ok: true, value: SYSTEM_JOB_ACTOR } : fail('ACTOR_SYSTEM_JOB_MUST_HAVE_NULL_REF');
  if (kind === 'PSEUDONYM') return typeof ref === 'string' && ACTOR_REF_PATTERN.test(ref) ? { ok: true, value: Object.freeze({ kind: 'PSEUDONYM', ref }) as ActorRef } : fail('ACTOR_REF_NOT_A_PSEUDONYM');
  return fail('ACTOR_KIND_UNKNOWN');
}

/** Equality of two recorded actors for separation-of-duties checks. NONE is never equal to anything (an absent actor proves no separation). */
export const isSameActor = (a: ActorRef, b: ActorRef): boolean => a.kind === 'PSEUDONYM' && b.kind === 'PSEUDONYM' && a.ref === b.ref;

/** Redacted label safe for logs: a short pseudonym prefix, never an identifier. */
export const actorLogLabel = (a: ActorRef): string => (a.kind === 'PSEUDONYM' ? `actor:${a.ref.slice(0, 8)}` : a.kind === 'SYSTEM_JOB' ? 'actor:system-job' : 'actor:none');

const ACCOUNT_ID_SHAPES = [
  /(?<![0-9A-Za-z])[0-9a-f]{24}(?![0-9A-Za-z])/,                                                       // legacy 24-hex account id
  /(?<![0-9A-Za-z])\d{4,8}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z])/i, // "<digits>:<uuid>" account id
  /[A-Za-z0-9._%+-]@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}/,                                                                              // e-mail address (a one-character local part before the '@' is boolean-equivalent to the former {1,64} run and linear-time: the run made every start position rescan up to 64 characters, ~400x slower on a long descriptor, measured R77 1e)
];
/** Heuristic guard (defence in depth, not a proof): does the text contain something shaped like an Atlassian account id or an e-mail address? */
export const containsDirectIdentifier = (text: string): boolean => typeof text === 'string' && ACCOUNT_ID_SHAPES.some(re => re.test(text));
