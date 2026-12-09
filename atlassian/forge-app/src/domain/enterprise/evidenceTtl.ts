/**
 * The ENFORCED raw-evidence retention (R77): one holder read by every writer and reader of raw evidence (legacy snapshots, pointers, history index, hash chain, dataset chunks, checkpoints, sweeps, retention
 * classification). Default 90 days (unchanged). It is set per invocation from the customer's stored setting (evidenceRetentionStore.loadEvidenceRetention) and holds ONLY a validated value; anything else keeps 90.
 * Pure: no I/O. The platform KVS TTL ceiling (365 days) bounds it: a longer value is not representable and is never accepted here.
 */
export const EVIDENCE_DEFAULT_DAYS = 90;
export const EVIDENCE_MAX_DAYS = 365;
let days = EVIDENCE_DEFAULT_DAYS;
export const evidenceRawDays = (): number => days;
export const evidenceRawTtl = (): { unit: 'DAYS'; value: number } => ({ unit: 'DAYS', value: days });
export const evidenceRawMs = (): number => days * 86_400_000;
export function setEvidenceRawDays(n: unknown): boolean {
  if (!Number.isInteger(n) || (n as number) < EVIDENCE_DEFAULT_DAYS || (n as number) > EVIDENCE_MAX_DAYS) { days = EVIDENCE_DEFAULT_DAYS; return false; }   // invalid: back to the safe default, reported
  days = n as number; return true;
}
