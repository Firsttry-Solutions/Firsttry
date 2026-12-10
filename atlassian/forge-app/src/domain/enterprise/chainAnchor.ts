/**
 * Chain anchor verification for a RETAINED run manifest (P07; pure, deterministic, injected time).
 *
 * Why it exists: the hash chain keeps an entry for 90 days (hashChain.ts TTL) while a run manifest and its job record live up to 365 days. The chain entry that registered
 * a run therefore expires BEFORE the manifest does. The committed job record keeps the registration it received (`chain`: index, chain hash, previous hash, payload hash,
 * manifest key and, since R66, the append time). That retained registration is the manifest's CHAIN ANCHOR: it is disclosed, it is not independent evidence once the live
 * entry is gone, and verification must say which of these holds instead of reporting an expired entry as tampering (or hiding tampering behind "expired"):
 *
 *   ANCHOR_VERIFIED       the live chain entry at the recorded index equals the recorded anchor, the anchor matches the stored manifest, and the live links verify.
 *   ANCHOR_EXPIRED        the live entry is gone AND the chain retention has provably passed (append time, or at the latest the commit time, plus 90 days <= now). The recorded
 *                         anchor is still disclosed; the ordering and integrity of that entry can no longer be checked against the live chain.
 *   ANCHOR_TAMPERED       something contradicts the record: the anchor does not match the manifest, the live entry differs, the live links are broken, or the entry is
 *                         missing while its retention has NOT passed.
 *   ANCHOR_UNVERIFIABLE   the entry is missing and the record does not carry enough time information to tell expiry from removal (a registration retained without its
 *                         append time, committed less than the chain retention ago). Never reported as expired and never as tampering.
 *   ANCHOR_NOT_RECORDED   the run has no recorded registration (not committed, or committed before registrations were recorded).
 * A recorded registration whose manifest is no longer stored (expired or deleted) is ANCHOR_UNVERIFIABLE: there is nothing to match it against.
 * Wording never claims independent verification after expiry (RETENTION design 4.3).
 */
import { chainHashOf, chainPayloadHash } from './governanceRecord';
import { parseUtcIso } from './canonical';
import type { ChainRegistration } from './kvPort';
import { runManifestKey } from './runManifest';

export const ANCHOR_STATES = ['ANCHOR_VERIFIED', 'ANCHOR_EXPIRED', 'ANCHOR_TAMPERED', 'ANCHOR_UNVERIFIABLE', 'ANCHOR_NOT_RECORDED'] as const;
export type AnchorState = typeof ANCHOR_STATES[number];

/** The only wording a surface may use for each anchor state. */
export const ANCHOR_STATE_TEXT: Readonly<Record<AnchorState, string>> = Object.freeze({
  ANCHOR_VERIFIED: 'The recorded chain registration matches the live chain entry and the stored run manifest. This shows ordering and integrity of the stored copy, not who produced it.',
  ANCHOR_EXPIRED: 'The chain entry for this run passed its 90-day chain retention and was removed as designed. The registration recorded with the run is kept and disclosed, but it can no longer be checked against the live chain.',
  ANCHOR_TAMPERED: 'The recorded chain registration contradicts the stored data. Do not rely on this run.',
  ANCHOR_UNVERIFIABLE: 'The chain entry for this run is missing and the stored record cannot show whether it expired. It is not reported as expired and not reported as altered.',
  ANCHOR_NOT_RECORDED: 'No chain registration is recorded for this run.',
});

export interface AnchorInput {
  readonly runId: string;
  /** Hash of the stored (re-validated) run manifest; null when the manifest is absent or invalid (expired, deleted, damaged): the anchor then cannot be matched to it. */
  readonly runManifestHash: string | null;
  /** The registration retained in the committed job record, or null. */
  readonly recorded: ChainRegistration | null;
  /** Commit time of the job (upper bound of the append time), or null when not committed. */
  readonly committedAtUtc: string | null;
  /** Live (unexpired) chain entries in index order. */
  readonly liveEntries: ReadonlyArray<{ chainIndex: number; chainHash: string; previousHash: string; snapshotHash: string; snapshotKey?: string }>;
  /** verifyChainLinks over the live chain: true, false, or null when there is no live chain. */
  readonly liveLinks: boolean | null;
  readonly nowMs: number;
  readonly chainRetentionMs: number;
}
export interface AnchorVerdict { readonly state: AnchorState; readonly reasons: readonly string[]; readonly text: string; readonly expiresAtUtc: string | null }

const verdict = (state: AnchorState, reasons: string[], expiresAtMs: number | null = null): AnchorVerdict =>
  Object.freeze({ state, reasons: Object.freeze([...reasons].sort()), text: ANCHOR_STATE_TEXT[state], expiresAtUtc: expiresAtMs === null ? null : new Date(expiresAtMs).toISOString() });

/** The payload a run registration hashes (the same object publication.ts registers). */
export const anchorPayload = (runId: string, runManifestHash: string) => ({ kind: 'RUN_MANIFEST', runId, runManifestHash }) as const;

export function verifyRunAnchor(i: AnchorInput): AnchorVerdict {
  if (!i || typeof i.nowMs !== 'number' || !Number.isFinite(i.nowMs) || !Number.isInteger(i.chainRetentionMs) || i.chainRetentionMs <= 0) throw new Error('ANCHOR_INPUT_INVALID');
  const r = i.recorded;
  if (!r) return verdict('ANCHOR_NOT_RECORDED', ['NO_RECORDED_REGISTRATION']);
  if (i.runManifestHash === null) return verdict('ANCHOR_UNVERIFIABLE', ['MANIFEST_NOT_AVAILABLE']);
  const payload = anchorPayload(i.runId, i.runManifestHash);
  const bad: string[] = [];
  if (r.snapshotKey !== runManifestKey(i.runId)) bad.push('RECORDED_KEY_IS_NOT_THIS_RUN');
  if (r.snapshotHash !== chainPayloadHash(payload)) bad.push('RECORDED_PAYLOAD_HASH_DIFFERS_FROM_STORED_MANIFEST');
  if (r.chainHash !== chainHashOf(r.previousHash, payload)) bad.push('RECORDED_CHAIN_HASH_NOT_DERIVED_FROM_PREVIOUS_AND_PAYLOAD');
  if (bad.length > 0) return verdict('ANCHOR_TAMPERED', bad);

  const live = i.liveEntries.find((e) => e.chainIndex === r.chainIndex);
  if (live) {
    const diff: string[] = [];
    if (live.chainHash !== r.chainHash) diff.push('LIVE_CHAIN_HASH_DIFFERS');
    if (live.previousHash !== r.previousHash) diff.push('LIVE_PREVIOUS_HASH_DIFFERS');
    if (live.snapshotHash !== r.snapshotHash) diff.push('LIVE_PAYLOAD_HASH_DIFFERS');
    if (live.snapshotKey !== undefined && live.snapshotKey !== r.snapshotKey) diff.push('LIVE_KEY_DIFFERS');
    if (diff.length > 0) return verdict('ANCHOR_TAMPERED', diff);
    if (i.liveLinks === false) return verdict('ANCHOR_TAMPERED', ['LIVE_CHAIN_LINKS_BROKEN']);
    return verdict('ANCHOR_VERIFIED', []);
  }

  // The entry is not live: expired, or removed.
  const appended = r.appendedUtc === undefined ? null : parseUtcIso(r.appendedUtc);
  const committed = i.committedAtUtc === null ? null : parseUtcIso(i.committedAtUtc);
  const lastLive = i.liveEntries.length > 0 ? i.liveEntries[i.liveEntries.length - 1].chainIndex : null;
  if (appended !== null) {
    const expiresAt = appended + i.chainRetentionMs;
    if (expiresAt <= i.nowMs) return verdict('ANCHOR_EXPIRED', ['CHAIN_RETENTION_PASSED'], expiresAt);
    return verdict('ANCHOR_TAMPERED', ['ENTRY_MISSING_BEFORE_RETENTION_PASSED', ...(lastLive !== null && r.chainIndex > lastLive ? ['INDEX_BEYOND_LIVE_HEAD'] : [])], expiresAt);
  }
  // No append time: the commit time is an UPPER bound of it, so retention is proven passed only when commit + retention <= now.
  if (committed !== null && committed + i.chainRetentionMs <= i.nowMs) return verdict('ANCHOR_EXPIRED', ['CHAIN_RETENTION_PASSED', 'APPEND_TIME_NOT_RECORDED_BOUNDED_BY_COMMIT_TIME'], committed + i.chainRetentionMs);
  return verdict('ANCHOR_UNVERIFIABLE', ['ENTRY_MISSING', 'APPEND_TIME_NOT_RECORDED']);
}
