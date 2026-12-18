/**
 * Evaluation-policy selection (R68, E06): which authored policy version the SCHEDULED evaluation of a committed run uses. A selection is an immutable, hash-linked entry stored
 * create-only under the registered POLICY_VERSION family with the RESERVED policy id `_evaluation-selection` (authored ids cannot start with `_`, so the two never collide):
 * sequence 1, 2, 3 ... Concurrent selections of the same sequence collide on the create-only write (one wins). The CURRENT selection is the highest sequence; every selection
 * names the exact policy version AND its content hash, so a policy that is later missing or different is detected (the evaluation then falls back to the default policy and
 * says so). Pure: no clock, no storage.
 */
import { HEX64, UTC_ISO_PATTERN, compileStrict, contentHashOf, deepFreeze, type Validation, fail } from './canonical';
import { policyVersionKey } from './storageKeys';

export const SELECTION_POLICY_ID = '_evaluation-selection';
export const SELECTION_SCHEMA = 1 as const;
export const MAX_SELECTIONS = 1000;
export interface PolicySelection {
  readonly schemaVersion: typeof SELECTION_SCHEMA; readonly seq: number; readonly policyId: string; readonly policyVersion: number; readonly policyContentHash: string;
  readonly selectedAtUtc: string; readonly previous: { readonly seq: number; readonly contentHash: string } | null; readonly contentHash: string;
}
export const selectionKey = (seq: number): string => policyVersionKey(SELECTION_POLICY_ID, seq);
const body = (s: Omit<PolicySelection, 'contentHash'>) => ({ schemaVersion: s.schemaVersion, seq: s.seq, policyId: s.policyId, policyVersion: s.policyVersion, policyContentHash: s.policyContentHash, selectedAtUtc: s.selectedAtUtc, previous: s.previous });
const check = compileStrict({
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'seq', 'policyId', 'policyVersion', 'policyContentHash', 'selectedAtUtc', 'previous', 'contentHash'],
  properties: {
    schemaVersion: { const: SELECTION_SCHEMA }, seq: { type: 'integer', minimum: 1, maximum: MAX_SELECTIONS }, policyId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' },
    policyVersion: { type: 'integer', minimum: 1, maximum: 1000000 }, policyContentHash: { type: 'string', pattern: HEX64.source }, selectedAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    previous: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['seq', 'contentHash'], properties: { seq: { type: 'integer', minimum: 1 }, contentHash: { type: 'string', pattern: HEX64.source } } }] },
    contentHash: { type: 'string', pattern: HEX64.source },
  },
});
export function validateSelection(input: unknown): Validation<PolicySelection> {
  const errs = check(input); if (errs.length > 0) return fail(...errs.map((e) => `SELECTION_${e}`));
  const s = input as PolicySelection;
  if (s.contentHash !== contentHashOf(body(s))) return fail('SELECTION_HASH_MISMATCH');
  if ((s.seq === 1) !== (s.previous === null) || (s.previous !== null && s.previous.seq !== s.seq - 1)) return fail('SELECTION_LINK_INVALID');
  return { ok: true, value: deepFreeze(s) };
}
export function createSelection(i: { seq: number; policyId: string; policyVersion: number; policyContentHash: string; selectedAtUtc: string }, previous: PolicySelection | null): Validation<PolicySelection> {
  const b = { schemaVersion: SELECTION_SCHEMA, seq: i.seq, policyId: i.policyId, policyVersion: i.policyVersion, policyContentHash: i.policyContentHash, selectedAtUtc: i.selectedAtUtc, previous: previous ? { seq: previous.seq, contentHash: previous.contentHash } : null };
  return validateSelection({ ...b, contentHash: contentHashOf(b) });
}
