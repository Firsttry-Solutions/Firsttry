import { canonicalJsonV2 } from "../shared/canonicalV2";
import { FT_LEDGER_KEY } from "./keys";
import { FtLedgerV1, FtStorageState } from "./contract";
import { nowUtcIso } from "./time";
import { uuidLike } from "./uuid";
import { storageGetJson, storageSetJson } from "./storage";
import { kvs } from "@forge/kvs";
import { createHash } from "crypto";
import { sanitizeKey } from "../utils/sanitizeKey";
import { Clock, SystemClock } from "../shared/clock";
import { failClosed } from "../shared/failClosed";

export async function loadOrInitLedger(buildShaBackend: string | null): Promise<{ ledger: FtLedgerV1; storage_state: FtStorageState }> {
  const got = await storageGetJson<FtLedgerV1>(FT_LEDGER_KEY);
  let ledger: FtLedgerV1;
  if (got.state === "MISSING" || !got.value) {
    ledger = {
      version: 1,
      install_id: uuidLike(),
      installed_at_utc: nowUtcIso(),
      build_sha_last_seen_ui: null,
      build_sha_last_seen_backend: buildShaBackend ?? null,
      storage_verified_at_utc: null,
      scheduler_last_attempt_at_utc: null,
      scheduler_last_success_at_utc: null,
      scheduler_consecutive_failures: 0,
      scheduler_last_error: null,
      snapshot_count: 0,
      snapshot_last_id: null,
      snapshot_last_at_utc: null,
      snapshot_last_build_sha: null,
      snapshot_last_hash: null,
    };
    await storageSetJson(FT_LEDGER_KEY, ledger);
    return { ledger, storage_state: "MISSING" };
  }
  ledger = got.value;
  if (buildShaBackend) {
    ledger = { ...ledger, build_sha_last_seen_backend: buildShaBackend };
    await storageSetJson(FT_LEDGER_KEY, ledger);
  }
  return { ledger, storage_state: got.state };
}

export async function updateLedger(mutator: (l: FtLedgerV1) => FtLedgerV1): Promise<FtLedgerV1> {
  const got = await storageGetJson<FtLedgerV1>(FT_LEDGER_KEY);
  const base = got.value;
  if (!base) throw new Error("FtLedger missing during updateLedger (should not happen)");
  const next = mutator(base);
  await storageSetJson(FT_LEDGER_KEY, next);
  return next;
}

// ============================================================================
// PHASE 5.1.8 BLOCK LEDGER: Snapshot + Certification chain with metrics
// ============================================================================

/**
 * FT_PROOF_LEDGER_SNAPSHOT_MIN_METRICS_v1
 * Block ledger payload includes minimal metrics for Enterprise Sellability
 */
export type LedgerAppendInput = {
  snapshot: any;
  snapshotHash: string;
  blockType: "SNAPSHOT" | "CERTIFICATION";
  certificationQuarterId?: string;
  certificationPayload?: any;
};

/**
 * Payload schema for snapshot blocks in the ledger
 * FT_PROOF_LEDGER_HASH_DEF_v1
 */
function createSnapshotBlockPayload(input: LedgerAppendInput): Record<string, any> {
  const { snapshot, snapshotHash } = input;
  return {
    schemaVersion: "ft-ledger-snapshot@1",
    snapshotHash,
    totalChanges: normalizeInt(snapshot?.diff?.totalChanges),
    riskScore: normalizeInt(snapshot?.metrics?.riskScore),
    shadowAdmins: normalizeInt(snapshot?.metrics?.shadowAdmins),
    unresolvedDrifts: normalizeInt(snapshot?.metrics?.unresolvedDrifts),
  };
}

function normalizeInt(v: unknown): number {
  if (!Number.isFinite(v)) return 0;
  const n = v as number;
  if (n < 0 || Math.floor(n) !== n) return 0;
  return n;
}

/**
 * Compute SHA256 hash (FT_PROOF_LEDGER_HASH_DEF_v1)
 */
function hashSha256(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Canonical JSON: stable key sort + LF normalization
 */
function canonicalJson(obj: Record<string, any>): string {
  // R77 hv:2: recursive canonical form. The ledger payload is a flat object of primitives, for which this is byte-identical to the former top-level key allow-list,
  // so existing blocks keep their payloadHash; any nested value added to a payload later is now covered instead of silently dropped.
  const json = canonicalJsonV2(obj);
  return json.replace(/\r\n/g, "\n");
}

// ============================================================================
// R77-CONV-12: versioned block format (blockSchemaVersion 2) and full-chain verification
// ============================================================================
//
// Stored-data compatibility (never rewritten):
//   LEGACY v1 blocks carry no blockSchemaVersion. Their previousBlockKey is the HEAD key (not the previous block), the head record is a copy of the block
//   WITHOUT payload, and chainHash = sha256(payloadHash + "\n" + prevChainHash), which binds neither sequenceId, segmentId, observedAtUtc, blockType nor the link.
//   They are verified read-only, with the weaker guarantee LEDGER_GUARANTEE_LEGACY_V1 (see below); no stored block is ever re-hashed or rewritten.
//   v2 blocks carry blockSchemaVersion: 2, the real previous block key, the payload also in the head, and a chainHash bound to every field (chainHashV2).
// A chain is v1 blocks followed by v2 blocks. A v1 block that appears AFTER a v2 block (walking back from the head: v1 then v2) is refused (no downgrade).

export const LEDGER_BLOCK_SCHEMA_V2 = 2 as const;
export type LedgerGuarantee = "FULL_V2" | "LEGACY_V1" | "MIXED_LEGACY_V1_AND_V2";
export const LEDGER_GUARANTEE_NOTES: Record<LedgerGuarantee, string> = {
  FULL_V2: "Every block: payload hash, chain hash and every bound field (type, sequence, segment, time, tenant, previous link) re-verified.",
  LEGACY_V1:
    "WEAKER GUARANTEE (legacy v1 blocks): payload hash and chain hash re-verified and the predecessor located by sequence number (the stored link points at the head, not the predecessor); " +
    "blockType, sequenceId, segmentId, observedAtUtc and the stored link are not covered by the v1 chain hash and are not authenticated. Stored blocks are never rewritten.",
  MIXED_LEGACY_V1_AND_V2: "v2 blocks verified in full; the legacy v1 blocks below them carry only the weaker v1 guarantee (see LEGACY_V1). The first v2 block binds the last legacy chain hash.",
};
/**
 * R77-CONV-12 certification evidence classes. OK_VERIFIED alone says "no mismatch was found in what was examined"; it does NOT say how much
 * was examined or how strong the examined blocks' guarantee is. Consumers that gate full-strength claims must use the class (guarantee + coverage
 * + chainComplete), never the status alone. Stored blocks are never relabelled: a legacy chain stays LEGACY_V1 forever.
 */
export type LedgerEvidenceClass =
  | "EMPTY"                         // no ledger blocks: nothing was verified
  | "LEGACY_PAYLOAD_ONLY_GENESIS"   // a single legacy genesis block stored without a chainHash: only its payload hash can be checked
  | "LEGACY_V1_CHAIN"               // legacy v1 blocks only (window or whole chain; see coverage)
  | "MIXED_LEGACY_V1_AND_V2_CHAIN"  // v2 blocks over legacy v1 blocks
  | "V2_BOUNDED_WINDOW"             // v2 blocks only, but verification stopped before genesis
  | "V2_COMPLETE_CHAIN"             // v2 blocks only, verified to genesis: the only full-strength class
  | "UNVERIFIED";                   // status is not OK_VERIFIED (mismatch / degraded) or the result carries no usable evidence
export type LedgerCoverage = "COMPLETE" | "WINDOW";

/** Derive the evidence class from a verify result. Works on results of any vintage (older results without the additive fields classify conservatively). */
export function classifyLedgerEvidence(result: { status?: string; detail?: any } | null | undefined): LedgerEvidenceClass {
  if (!result || result.status !== "OK_VERIFIED") return "UNVERIFIED";
  const d = result.detail;
  if (d === "Empty ledger") return "EMPTY";
  if (!d || typeof d !== "object") return "UNVERIFIED";
  switch (d.guarantee) {
    case "FULL_V2": return d.chainComplete === true ? "V2_COMPLETE_CHAIN" : "V2_BOUNDED_WINDOW";
    case "MIXED_LEGACY_V1_AND_V2": return "MIXED_LEGACY_V1_AND_V2_CHAIN";
    case "LEGACY_V1": return d.payloadOnlyGenesis === true ? "LEGACY_PAYLOAD_ONLY_GENESIS" : "LEGACY_V1_CHAIN";
    default: return "UNVERIFIED";
  }
}

const CHAIN_DOMAIN_V2 = "ft-ledger-chain@2";

export type LedgerVerifyStatus = "OK_VERIFIED" | "DEGRADED_STORAGE_READ" | "FAIL_MISMATCH";

function ledgerPrefix(tenantKey: string): string {
  return `ft:ledger:v1:${sanitizeKey(tenantKey)}`;
}

/** Key a block is stored under (also used as the real predecessor link of the next block). */
export function ledgerBlockKey(tenantKey: string, segmentId: string, sequenceId: number): string {
  return `${ledgerPrefix(tenantKey)}:s:${segmentId}:b:${sequenceId}`;
}

/** v2 chain hash: bound to the block type, position, time, tenant, payload hash, the real previous link and the previous chain hash. */
export function chainHashV2(f: { tenantKey: string; blockType: string; sequenceId: number; segmentId: string; observedAtUtc: string; payloadHash: string; previousBlockKey: string | null; prevChainHash: string }): string {
  const binding = canonicalJsonV2({
    tenant: sanitizeKey(f.tenantKey),
    blockType: f.blockType,
    sequenceId: f.sequenceId,
    segmentId: f.segmentId,
    observedAtUtc: f.observedAtUtc,
    payloadHash: f.payloadHash,
    previousBlockKey: f.previousBlockKey,
    prevChainHash: f.prevChainHash,
  });
  return hashSha256(CHAIN_DOMAIN_V2 + "\n" + binding);
}

/**
 * Extract quarter from ISO UTC time: YYYYQ#
 */
function getQuarterFromUtc(isoStr: string): string {
  const match = isoStr.match(/^(\d{4})-(\d{2})/);
  if (!match) return "2026Q1";
  const year = match[1];
  const month = parseInt(match[2], 10);
  const quarter = Math.ceil(month / 3);
  return `${year}Q${quarter}`;
}

/**
 * FT_PROOF_LEDGER_TENANT_KEYING_v1
 */
function getTenantKeyFromSnapshot(snapshot: any): string {
  const tenantKey = snapshot?.meta?.siteId;
  if (!tenantKey || typeof tenantKey !== "string") {
    throw new Error("FT_PROOF_TENANT_KEY_MISSING_v1");
  }
  return tenantKey;
}

/**
 * Minimal lock implementation
 * FT_PROOF_LEDGER_LOCKED_v1
 */
async function acquireLedgerLock(tenantKey: string): Promise<() => Promise<void>> {
  const lockKey = `ft:lock:ledger:v1:${sanitizeKey(tenantKey)}`;
  const lockToken = uuidLike();
  const lockTtl = 330; // 5.5 minutes

  try {
    await kvs.set(lockKey, JSON.stringify({ token: lockToken, acquiredAtUtc: new Date().toISOString() }), { ttl: { unit: 'SECONDS', value: lockTtl } });
  } catch (err) {
    throw new Error(`FT_PROOF_LEDGER_LOCK_FAILED_v1: ${err}`);
  }

  return async () => {
    try {
      await kvs.delete(lockKey);
    } catch (err) {
      throw failClosed('FT_LEDGER_LOCK_RELEASE_FAILED', 'Cannot release ledger lock', err);
    }
  };
}

/**
 * Main ledger append function
 * FT_PROOF_LEDGER_IDEMPOTENT_APPEND_v1
 * FT_PROOF_LEDGER_WRITE_ORDER_v1
 * @param input - Snapshot/certification input
 * @param clock - Clock for canonical timestamps (use FixedClock for determinism)
 */
export async function appendLedgerBlock_v1(input: LedgerAppendInput, clock: Clock = SystemClock): Promise<{ head: any; meta: any }> {
  const tenantKey = getTenantKeyFromSnapshot(input.snapshot);
  const releaseLock = await acquireLedgerLock(tenantKey);

  try {
    const now = clock.nowISO(); // FT_PROOF_TIME_ONLY_AT_APPEND_v1 (deterministic via injected clock)
    const headKey = `ft:ledger:v1:${sanitizeKey(tenantKey)}:head`;
    const metaKey = `ft:ledger:v1:${sanitizeKey(tenantKey)}:meta`;

    // Read current head/meta (genesis if missing)
    let head: any = null;
    let meta: any = null;

    try {
      const headData = await kvs.get(headKey);
      head = headData ? JSON.parse(headData as string) : null;
    } catch (err) {
      throw failClosed('FT_LEDGER_HEAD_READ_FAILED', 'Cannot read ledger head from storage', err);
    }

    try {
      const metaData = await kvs.get(metaKey);
      meta = metaData ? JSON.parse(metaData as string) : null;
    } catch (err) {
      throw failClosed('FT_LEDGER_META_READ_FAILED', 'Cannot read ledger meta from storage', err);
    }

    // IDEMPOTENT: if this snapshot hash already stored, return existing state
    if (input.blockType === "SNAPSHOT" && meta?.lastSnapshotHash === input.snapshotHash) {
      return { head, meta };
    }

    // Build payload
    const payload = createSnapshotBlockPayload(input);
    const canonicalPayload = canonicalJson(payload);
    const payloadHash = hashSha256(canonicalPayload);

    if (head && (!Number.isSafeInteger(head.sequenceId) || head.sequenceId < 1 || typeof head.segmentId !== "string" || typeof head.chainHash !== "string")) {
      throw new Error('FT_LEDGER_HEAD_MALFORMED: ledger head has no usable sequenceId/segmentId/chainHash; refusing to extend the chain');
    }
    const sequenceId = (head?.sequenceId || 0) + 1;
    const segmentId = getQuarterFromUtc(now);

    // R77-CONV-12: the previous link is the REAL previous block key (v1 stored the head key here), whether the head is a v1 or a v2 block.
    const previousBlockKey: string | null = head ? ledgerBlockKey(tenantKey, head.segmentId, head.sequenceId) : null;
    const prevChainHash = head?.chainHash || "";
    const chainHash = chainHashV2({ tenantKey, blockType: input.blockType, sequenceId, segmentId, observedAtUtc: now, payloadHash, previousBlockKey, prevChainHash });

    // Build new block (blockSchemaVersion 2)
    const newBlock = {
      blockSchemaVersion: LEDGER_BLOCK_SCHEMA_V2,
      blockType: input.blockType,
      sequenceId,
      segmentId,
      observedAtUtc: now,
      payloadHash,
      chainHash,
      payload,
      previousBlockKey,
    };

    // FT_PROOF_LEDGER_WRITE_ORDER_v1: Write block first, then head/meta
    const blockKey = ledgerBlockKey(tenantKey, segmentId, sequenceId);
    await kvs.set(blockKey, JSON.stringify(newBlock));

    // Update head (v2: the head is a full copy of the block, payload included, so it can be verified without a second read)
    const newHead = { ...newBlock };
    await kvs.set(headKey, JSON.stringify(newHead));

    // Update metadata
    const newMeta = {
      tenantKey,
      createdAtUtc: meta?.createdAtUtc || now,
      lastSnapshotHash: input.snapshotHash,
      lastSegmentId: segmentId,
      lastSequenceId: sequenceId,
      segments: getSegments(meta?.segments || [], segmentId),
    };
    await kvs.set(metaKey, JSON.stringify(newMeta));

    // FT_PROOF_LEDGER_SEGMENT_RULE_v1 + FT_PROOF_LEDGER_PRUNE_BY_SEGMENT_v1: Prune old segments
    await pruneOldSegments(tenantKey, newMeta.segments);

    return { head: newHead, meta: newMeta };
  } finally {
    await releaseLock();
  }
}

/**
 * Maintain segment list (latest 8 quarters)
 * FT_PROOF_LEDGER_SEGMENT_RULE_v1
 */
function getSegments(existing: string[], currentSegmentId: string): string[] {
  const segments = new Set(existing);
  segments.add(currentSegmentId);
  const sorted = Array.from(segments).sort().reverse();
  return sorted.slice(0, 8); // Keep last 8 segments
}

/**
 * Delete old segment keys
 * FT_PROOF_LEDGER_PRUNE_BY_SEGMENT_v1
 */
async function pruneOldSegments(tenantKey: string, keptSegments: string[]): Promise<void> {
  // In a real implementation, we would enumerate all segments in storage and delete those not in keptSegments.
  // For now, this is a placeholder that documents the rule.
  // Storage enumeration would require additional Forge APIs or a separate segment index.
  console.debug(`[ledger] Segment retention: keeping ${keptSegments.length} segment(s)`);
}

/**
 * Window verification (last N blocks)
 * FT_PROOF_LEDGER_STATUS_RULES_v1
 *
 * R77-CONV-12: walks the REAL chain from the head: every block's payload hash and chain hash are recomputed, every previous link is checked against the
 * predecessor it points to, sequence numbers must descend by one to genesis, and v1/v2 ordering is enforced. Legacy v1 blocks verify read-only with the
 * weaker guarantee reported in detail.guarantee. `limit` bounds the number of blocks verified from the head (the predecessor of the last one is read only
 * to obtain its stored chain hash).
 */
export async function verifyLedgerWindow_v1(
  tenantKey: string,
  limit: number = 50,
): Promise<{ status: LedgerVerifyStatus; detail?: any }> {
  const prefix = ledgerPrefix(tenantKey);
  const headKey = `${prefix}:head`;
  const metaKey = `${prefix}:meta`;
  const mismatch = (block: number | undefined, reason: string, extra: Record<string, unknown> = {}) => ({ status: "FAIL_MISMATCH" as const, detail: { block, reason, ...extra } });

  const readRecord = async (key: string): Promise<any | null> => {
    const raw = await kvs.get(key);
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string") return raw;   // already structured (non-JSON-faithful stores)
    try { return JSON.parse(raw); } catch { return { __unparseable: true }; }
  };
  const sameCanonical = (a: any, b: any): boolean => { try { return canonicalJsonV2(a) === canonicalJsonV2(b); } catch { return false; } };

  try {
    let headRec: any;
    try { headRec = await readRecord(headKey); } catch (err) { return { status: "DEGRADED_STORAGE_READ", detail: { error: String(err) } }; }
    if (!headRec) return { status: "OK_VERIFIED", detail: "Empty ledger" };
    if (headRec.__unparseable) return mismatch(undefined, "Head record is not valid JSON");

    // Resolve the head to a full block (with payload).
    let current: any;
    if (headRec.blockSchemaVersion === LEDGER_BLOCK_SCHEMA_V2) {
      if (!Number.isSafeInteger(headRec.sequenceId) || typeof headRec.segmentId !== "string") return mismatch(headRec.sequenceId, "Head record malformed");
      const blk = await readRecord(ledgerBlockKey(tenantKey, headRec.segmentId, headRec.sequenceId)).catch((err) => ({ __storage: String(err) }));
      if (blk?.__storage) return { status: "DEGRADED_STORAGE_READ", detail: { error: blk.__storage } };
      if (!blk) return mismatch(headRec.sequenceId, "Head block record missing");
      if (!sameCanonical(blk, headRec)) return mismatch(headRec.sequenceId, "Head record differs from its stored block");
      current = blk;
    } else if (headRec.payload && typeof headRec.payload === "object") {
      current = headRec;   // legacy head that carries its payload
    } else {
      // legacy v1 head: stored WITHOUT payload; the payload lives in the block record the head was copied from
      if (!Number.isSafeInteger(headRec.sequenceId) || typeof headRec.segmentId !== "string") return mismatch(headRec.sequenceId, "Legacy head record malformed");
      const blk = await readRecord(ledgerBlockKey(tenantKey, headRec.segmentId, headRec.sequenceId)).catch((err) => ({ __storage: String(err) }));
      if (blk?.__storage) return { status: "DEGRADED_STORAGE_READ", detail: { error: blk.__storage } };
      if (!blk) return mismatch(headRec.sequenceId, "Head block record missing");
      for (const f of ["blockType", "sequenceId", "segmentId", "observedAtUtc", "payloadHash", "chainHash"]) {
        if (blk[f] !== headRec[f]) return mismatch(headRec.sequenceId, `Head record differs from its stored block (${f})`);
      }
      current = blk;
    }

    let metaSegments: string[] | null = null;   // loaded lazily, only legacy predecessor lookup needs it
    const loadSegments = async (): Promise<string[]> => {
      if (metaSegments) return metaSegments;
      const m = await readRecord(metaKey);
      metaSegments = Array.isArray(m?.segments) ? m.segments.filter((x: unknown) => typeof x === "string") : [];
      return metaSegments;
    };

    const headSequenceId = current.sequenceId;
    let verified = 0, v2Blocks = 0, legacyBlocks = 0, sawLegacy = false, chainComplete = false, payloadOnlyGenesis = false;
    let expectedSeq: number = headSequenceId;

    while (current && verified < limit) {
      const seq = current.sequenceId;
      const isV2 = current.blockSchemaVersion === LEDGER_BLOCK_SCHEMA_V2;
      if (current.blockSchemaVersion !== undefined && !isV2) return mismatch(seq, "Unknown block schema version", { blockSchemaVersion: current.blockSchemaVersion });
      if (!Number.isSafeInteger(seq) || seq < 1 || seq !== expectedSeq) return mismatch(seq, "Sequence discontinuity", { expected: expectedSeq });
      if (isV2 && sawLegacy) return mismatch(seq, "Version order violated: a v2 block sits below a legacy block (downgrade refused)");
      if (!current.payload || typeof current.payload !== "object") return mismatch(seq, "Payload missing");
      if (typeof current.payloadHash !== "string") return mismatch(seq, "Block hashes missing");
      // A legacy GENESIS block stored without a chainHash (hand-seeded or very old data) is read compatibly: only its payload hash can be checked (weaker guarantee).
      const legacyGenesisNoChain = current.blockSchemaVersion === undefined && seq === 1 && current.chainHash === undefined;
      if (typeof current.chainHash !== "string" && !legacyGenesisNoChain) return mismatch(seq, "Block hashes missing");

      if (legacyGenesisNoChain) payloadOnlyGenesis = true;

      let expectedPayloadHash: string;
      try { expectedPayloadHash = hashSha256(canonicalJson(current.payload)); } catch (e) { return mismatch(seq, "Payload cannot be canonicalised", { error: String(e) }); }
      if (expectedPayloadHash !== current.payloadHash) return mismatch(seq, "Payload hash mismatch");

      let pred: any = null;
      let prevChainHash = "";
      if (isV2) {
        const link = current.previousBlockKey;
        if (seq === 1) {
          if (link !== null) return mismatch(seq, "Genesis block has a previous link");
        } else {
          const m = typeof link === "string" && link.startsWith(`${prefix}:s:`) ? /:s:([^:]+):b:(\d+)$/.exec(link) : null;
          if (!m || Number(m[2]) !== seq - 1 || link !== ledgerBlockKey(tenantKey, m[1], seq - 1)) return mismatch(seq, "Previous link is not the previous block key", { previousBlockKey: link });
          try { pred = await readRecord(link); } catch (err) { return { status: "DEGRADED_STORAGE_READ", detail: { error: `Failed to read previous block: ${err}` } }; }
          if (!pred) return mismatch(seq, "Previous block missing");
          if (pred.__unparseable) return mismatch(seq - 1, "Block record is not valid JSON");
          if (pred.sequenceId !== seq - 1 || pred.segmentId !== m[1]) return mismatch(seq, "Previous link does not match the block it points to");
          if (typeof pred.chainHash !== "string") return mismatch(seq - 1, "Block hashes missing");
          prevChainHash = pred.chainHash;
        }
        const expectedChain = chainHashV2({ tenantKey, blockType: current.blockType, sequenceId: seq, segmentId: current.segmentId, observedAtUtc: current.observedAtUtc, payloadHash: current.payloadHash, previousBlockKey: link ?? null, prevChainHash });
        if (expectedChain !== current.chainHash) return mismatch(seq, "Chain hash mismatch");
        v2Blocks++;
      } else {
        sawLegacy = true;
        if (seq > 1) {
          // The stored v1 link points at the head, so the predecessor is located by sequence number: own segment first, then the recorded segments.
          try {
            const candidates = [current.segmentId, ...(await loadSegments())].filter((x, i, a) => typeof x === "string" && a.indexOf(x) === i);
            for (const seg of candidates) { const r = await readRecord(ledgerBlockKey(tenantKey, seg, seq - 1)); if (r) { pred = r; break; } }
          } catch (err) { return { status: "DEGRADED_STORAGE_READ", detail: { error: `Failed to read previous block: ${err}` } }; }
          if (!pred) return mismatch(seq, "Previous block missing");
          if (pred.__unparseable) return mismatch(seq - 1, "Block record is not valid JSON");
          if (pred.sequenceId !== seq - 1) return mismatch(seq, "Previous block sequence mismatch");
          if (typeof pred.chainHash !== "string") return mismatch(seq - 1, "Block hashes missing");
          prevChainHash = pred.chainHash;
        }
        if (!legacyGenesisNoChain && hashSha256(current.payloadHash + "\n" + prevChainHash) !== current.chainHash) return mismatch(seq, "Chain hash mismatch");
        legacyBlocks++;
      }

      verified++;
      if (seq === 1) { chainComplete = true; break; }
      current = pred;
      expectedSeq = seq - 1;
    }

    const guarantee: LedgerGuarantee = legacyBlocks === 0 ? "FULL_V2" : v2Blocks === 0 ? "LEGACY_V1" : "MIXED_LEGACY_V1_AND_V2";
    // Additive evidence fields (existing fields unchanged): coverage, payloadOnlyGenesis, evidenceClass.
    const coverage: LedgerCoverage = chainComplete ? "COMPLETE" : "WINDOW";
    const detail: any = { guarantee, guaranteeNote: LEDGER_GUARANTEE_NOTES[guarantee], blocksVerified: verified, v2Blocks, legacyBlocks, headSequenceId, chainComplete, coverage, payloadOnlyGenesis };
    detail.evidenceClass = classifyLedgerEvidence({ status: "OK_VERIFIED", detail });
    return { status: "OK_VERIFIED", detail };
  } catch (err) {
    return { status: "DEGRADED_STORAGE_READ", detail: { error: String(err) } };
  }
}

/**
 * Full ledger verification (every block from the head to genesis)
 * FT_PROOF_LEDGER_STATUS_RULES_v1
 */
export async function verifyLedgerFull_v1(tenantKey: string): Promise<{ status: LedgerVerifyStatus; detail?: any }> {
  return verifyLedgerWindow_v1(tenantKey, Number.MAX_SAFE_INTEGER);
}
