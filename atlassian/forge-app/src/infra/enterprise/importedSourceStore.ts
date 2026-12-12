/**
 * Store of IMPORTED SOURCE snapshots (R77 OPS-DEPLOY) over the enterprise KvStore: the separate family IMPORTED_SOURCE (prefix ft:gov:v1:isrc:), raw-evidence 90-day TTL on every key, registered in the key, retention,
 * erasure/export/cost and privacy-assessment registries and covered by the delete-all tool. Keys are bound to the SOURCE tenant scope (`<source scope16>`), never to this installation's own scope:
 * `<prefix><source scope16>:<snapshot id>` (the verified import record) and `<prefix><source scope16>:x:<snapshot id>` (a revocation tombstone).
 * NOT THE INSTALLATION'S OWN SNAPSHOTS: it shares no key with the CONFIG_SNAPSHOT family (the snapshot collector, its listing and the restore engine never read it), and its records carry the SOURCE tenant binding, so the
 * restore engine of THIS installation (which verifies the target tenant) refuses them with SNAPSHOT_CROSS_TENANT.
 * Every write is create-only (`failIfExists`): an import of a snapshot id that exists is a REPLAY (never overwritten, never extended), a revoked id stays blocked by its tombstone for the TTL. The read side (`SnapshotStorePort`)
 * answers NOT_FOUND for a revoked or expired import, so the deployment engine can never plan from one. Nothing here is written unless the caller verified the document first (`verifyImport`).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { importedSourceKey, importedSourcePrefix, importedSourceSlotKey, importedSourceTombstoneKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { IMPORT_MAX_STORED, parseStoredImport, type ImportedRecord } from '../../domain/enterprise/writes/importedSource';
import { parseUtcIso } from '../../domain/enterprise/canonical';
import { KVS_VALUE_BUDGET_BYTES } from '../../domain/enterprise/valueBudget';
import type { SnapshotStorePort } from '../../domain/enterprise/writes/snapshotProvenance';
import type { PortOutcome } from '../../domain/enterprise/writes/writePort';
import { isAlreadyExists } from '../kvlock';

const s16 = (scope: string): string => scope.slice(0, 16);
const SLOT_ORPHAN_GRACE_MS = 5 * 60 * 1000;
const SNAP_ID = /^snap_[0-9a-f]{8,64}$/;
export type PutResult = { readonly status: 'CREATED' } | { readonly status: 'REPLAY' | 'REVOKED' | 'QUOTA_REACHED' | 'TOO_LARGE' | 'ERROR' };
export type RevokeResult = { readonly status: 'REVOKED' | 'NOT_FOUND' | 'ERROR' };
export type ImportListing = { readonly status: 'OK' | 'ERROR'; readonly records: readonly ImportedRecord[]; readonly invalid: number };
export interface ImportedSourceStore extends SnapshotStorePort {
  /** Create-only write of one VERIFIED import. REPLAY: the id already exists. REVOKED: its tombstone exists. */
  put(record: ImportedRecord): Promise<PutResult>;
  list(sourceScope: string): Promise<ImportListing>;
  /** Writes the tombstone (create-only; an existing one is fine) THEN deletes the record: a delete that fails still leaves the import unusable. */
  revoke(sourceScope: string, snapshotId: string): Promise<RevokeResult>;
}
export function createKvImportedSourceStore(kv: KvStore, clockMs: () => number): ImportedSourceStore {
  const ttl = ttlFor('IMPORTED_SOURCE');
  const present = async (key: string): Promise<boolean> => { const v = await kv.get(key); return v !== undefined && v !== null; };
  const valid = (scope: string, id: string): boolean => SNAP_ID.test(id) && /^[0-9a-f]{16}$/.test(s16(scope));
  const keyOf = (scope: string, id: string): string | null => (valid(scope, id) ? importedSourceKey(s16(scope), id) : null);
  const tombOf = (scope: string, id: string): string | null => (valid(scope, id) ? importedSourceTombstoneKey(s16(scope), id) : null);
  /** Atomic quota: one create-only slot `<scope16>:q:<NN>` per stored import (the platform's create-only write is the only arbiter, so two concurrent imports cannot both take the last slot). */
  async function claimSlot(scope: string, id: string): Promise<number | 'FULL'> {
    for (let n = 0; n < IMPORT_MAX_STORED; n += 1) {
      try { await kv.set(importedSourceSlotKey(s16(scope), n), { schema: 'ft.importedSourceSlot@1', snapshotId: id, claimedAtMs: clockMs() }, { ttl, failIfExists: true }); return n; } catch (e) { if (!isAlreadyExists(e)) throw e; }
    }
    return 'FULL';
  }
  /** Frees the slots whose import is gone (revoked, expired or never written): never a slot of a usable import. */
  async function reapSlots(scope: string): Promise<void> {
    for (let n = 0; n < IMPORT_MAX_STORED; n += 1) {
      const sk = importedSourceSlotKey(s16(scope), n); const v = await kv.get(sk) as { snapshotId?: unknown; claimedAtMs?: unknown } | undefined | null;
      if (v === undefined || v === null) continue;
      const id = typeof v.snapshotId === 'string' ? v.snapshotId : ''; const u = id === '' ? { status: 'NOT_FOUND' as const } : await readUsable(scope, id);
      if (u.status !== 'NOT_FOUND') continue;
      const kk = id === '' ? null : keyOf(scope, id); const tk = id === '' ? null : tombOf(scope, id); const hasRecord = (kk !== null && await present(kk)) || (tk !== null && await present(tk));
      const age = typeof v.claimedAtMs === 'number' ? clockMs() - v.claimedAtMs : Number.POSITIVE_INFINITY;
      if (hasRecord || age > SLOT_ORPHAN_GRACE_MS) await kv.delete(sk);   // revoked or expired import; or a claim whose write never happened (an in-flight import is never reaped inside the grace period)
    }
  }
  async function readUsable(scope: string, id: string): Promise<{ status: 'OK'; rec: ImportedRecord } | { status: 'NOT_FOUND' } | { status: 'ERROR' }> {
    const k = keyOf(scope, id); const t = tombOf(scope, id); if (k === null || t === null) return { status: 'NOT_FOUND' };
    try {
      if (await present(t)) return { status: 'NOT_FOUND' };   // revoked
      const raw = await kv.get(k); if (raw === undefined || raw === null) return { status: 'NOT_FOUND' };
      const rec = parseStoredImport(raw); if (rec === null || rec.snapshotId !== id || rec.sourceScope16 !== s16(scope)) return { status: 'ERROR' };
      if ((parseUtcIso(rec.expiresAtUtc) as number) <= clockMs()) return { status: 'NOT_FOUND' };   // expired
      return { status: 'OK', rec };
    } catch (e) { void e; return { status: 'ERROR' }; }
  }
  const list = async (scope: string): Promise<ImportListing> => {
    let prefix: string; try { prefix = importedSourcePrefix(s16(scope)); } catch (e) { void e; return { status: 'ERROR', records: [], invalid: 0 }; }
    const records: ImportedRecord[] = []; let invalid = 0; let cursor: string | null = null;
    try {
      for (let page = 0; page < 5; page += 1) {
        const p = await kv.list(prefix, cursor, 50);
        for (const k of p.keys) { const raw = await kv.get(k); const rec = parseStoredImport(raw); if (rec === null) invalid += 1; else records.push(rec); }
        if (!p.nextCursor) break; cursor = p.nextCursor;
      }
    } catch (e) { void e; return { status: 'ERROR', records, invalid }; }
    return { status: 'OK', records, invalid };
  };
  return {
    async get(scope, snapshotId): Promise<PortOutcome<unknown>> {
      const r = await readUsable(scope, snapshotId);
      return r.status === 'OK' ? { status: 'OK', value: r.rec.header } : r.status === 'NOT_FOUND' ? { status: 'NOT_FOUND' } : { status: 'ERROR', transient: false, detail: 'SNAPSHOT_IMPORT_RECORD_INVALID' };
    },
    async getPayload(scope, snapshotId, ref): Promise<PortOutcome<unknown>> {
      const r = await readUsable(scope, snapshotId);
      if (r.status === 'NOT_FOUND') return { status: 'NOT_FOUND' }; if (r.status === 'ERROR') return { status: 'ERROR', transient: false, detail: 'SNAPSHOT_IMPORT_RECORD_INVALID' };
      const o = r.rec.objects.find((x) => x.ref === ref); return o ? { status: 'OK', value: { ref: o.ref, descriptor: o.descriptor } } : { status: 'NOT_FOUND' };
    },
    async put(record): Promise<PutResult> {
      const k = keyOf(record.sourceScope16, record.snapshotId); const t = tombOf(record.sourceScope16, record.snapshotId); if (k === null || t === null) return { status: 'ERROR' };
      const json = JSON.stringify(record); if (json === undefined || json.length > KVS_VALUE_BUDGET_BYTES) return { status: 'TOO_LARGE' };
      try {
        if (await present(t)) return { status: 'REVOKED' };
        if (await present(k)) return { status: 'REPLAY' };
        let slot = await claimSlot(record.sourceScope16, record.snapshotId);
        if (slot === 'FULL') { await reapSlots(record.sourceScope16); slot = await claimSlot(record.sourceScope16, record.snapshotId); }
        if (slot === 'FULL') return { status: 'QUOTA_REACHED' };
        const sk = importedSourceSlotKey(s16(record.sourceScope16), slot);
        try { await kv.set(k, record, { ttl, failIfExists: true }); return { status: 'CREATED' }; } catch (e) { await kv.delete(sk); return isAlreadyExists(e) ? { status: 'REPLAY' } : { status: 'ERROR' }; }   // the slot claimed for a write that did not happen is released
      } catch (e) { void e; return { status: 'ERROR' }; }
    },
    list,
    async revoke(scope, snapshotId): Promise<RevokeResult> {
      const k = keyOf(scope, snapshotId); const t = tombOf(scope, snapshotId); if (k === null || t === null) return { status: 'NOT_FOUND' };
      try {
        if (!(await present(k))) return { status: (await present(t)) ? 'REVOKED' : 'NOT_FOUND' };
        try { await kv.set(t, { schema: 'ft.importedSourceRevoked@1', snapshotId, revokedAtUtc: new Date(clockMs()).toISOString().replace(/\.\d{3}Z$/, 'Z') }, { ttl, failIfExists: true }); } catch (e) { if (!isAlreadyExists(e)) return { status: 'ERROR' }; }
        await kv.delete(k); await reapSlots(scope); return { status: 'REVOKED' };
      } catch (e) { void e; return { status: 'ERROR' }; }
    },
  };
}
