/**
 * Deterministic jitter from a hash of an opaque installation key (SCALE 3.4 items 1, 2 and 5): installations spread their start and their resume
 * over a window WITHOUT any shared coordinator and without randomness, so a restart of the same installation always lands at the same offset and a
 * test can assert it. The key is the per-installation opaque slot label (never a cloud id from a request, never an account id).
 */
import { createHash } from 'crypto';

/** Fraction in [0, 1) from sha256(key | salt): the first 32 bits. */
export function hashedFraction(installationKey: string, salt: string): number {
  if (typeof installationKey !== 'string' || installationKey === '' || typeof salt !== 'string') throw new Error('JITTER_INPUT_INVALID');
  return createHash('sha256').update(`${installationKey}|${salt}`, 'utf8').digest().readUInt32BE(0) / 4_294_967_296;
}
/** Integer milliseconds in [0, maxMs). */
export function hashedJitterMs(installationKey: string, salt: string, maxMs: number): number {
  if (!Number.isFinite(maxMs) || maxMs < 0) throw new Error('JITTER_INPUT_INVALID');
  return Math.floor(hashedFraction(installationKey, salt) * maxMs);
}
