/**
 * S1b: the server-side disclosure boundary shared by the reachable evidence consumers. The READER is derived from the sealed call (never a payload field):
 *  - an auditor-guard call (a live, in-scope grant re-read for THIS call) is GRANTED_AUDITOR;
 *  - the central guard's administrator probe (`call.authz.adminCheck === 'VERIFIED_ADMIN'`), or a sealed context that carries an ADMINISTRATOR-ONLY capability (such a capability is
 *    never delegated, so only a verified administrator can hold it), is VERIFIED_ADMIN;
 *  - anything else is NONE.
 * The collection authority label is evidence metadata; it is consulted here only to QUALIFY or to refuse, never to grant.
 */
import { DELEGATED_CAPABILITY_ROLE, type Capability } from '../../domain/enterprise/sharedContracts';
import { disclosureForReader, type CollectionAuthority, type ReaderKind } from '../../domain/enterprise/collection/authority';

export interface ReaderCall {
  readonly authz?: { readonly adminCheck?: unknown } | undefined;
  readonly auth?: { readonly capabilities?: readonly string[] } | null | undefined;
  readonly auditor?: unknown;
  readonly capability?: Capability | string | undefined;
}
export function readerKindOfCall(call: ReaderCall | null | undefined): ReaderKind {
  if (!call || typeof call !== 'object') return 'NONE';
  if (call.auditor) return 'GRANTED_AUDITOR';
  if (call.authz && call.authz.adminCheck === 'VERIFIED_ADMIN') return 'VERIFIED_ADMIN';
  const cap = call.capability;
  if (typeof cap === 'string' && call.auth && Array.isArray(call.auth.capabilities) && call.auth.capabilities.includes(cap) && (DELEGATED_CAPABILITY_ROLE as Record<string, unknown>)[cap] === undefined) return 'VERIFIED_ADMIN';
  return 'NONE';
}

/** Why a run may not be disclosed to this reader (null = allowed; `qualified` tells the caller to label the output). Installation: the evidence is read from the calling installation's own storage partition; both slots are that installation's. */
export function runDisclosure(reader: ReaderKind, authority: CollectionAuthority, installationSlot: string | null): { allow: true; qualified: boolean } | { allow: false; reason: string } {
  // Evidence of unknown authority is SENSITIVE (refused to every reader); a run whose authority is merely not attested is disclosed qualified to a verified administrator or a granted auditor.
  const d = disclosureForReader({ authority, observationSlot: installationSlot, readerSlot: installationSlot, reader, sensitivity: authority === 'LEGACY_UNKNOWN' ? 'SENSITIVE' : 'AGGREGATE' });
  return d.allow === true ? d : { allow: false, reason: (d as { reason: string }).reason };
}
