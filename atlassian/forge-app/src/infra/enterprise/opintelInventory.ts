/** Newest stored inventory snapshot as an identification finding (R77 OPS-JOURNEY 2). READ-ONLY on storage; never calls Jira. Outcomes are explicit values. */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { findingFromSnapshot, type SnapshotFacts, type SnapshotFinding } from '../../domain/enterprise/opintel/inventoryIdentify';
import { listIndex, readSnapshot, type IndexEntry } from './inventoryStore';

export type LatestFinding = { readonly status: 'FOUND'; readonly result: SnapshotFinding; readonly latest: IndexEntry } | { readonly status: 'NO_SNAPSHOT' } | { readonly status: 'UNREADABLE'; readonly code: 'SNAPSHOT_UNREADABLE' | 'INDEX_INVALID' };
export async function latestInventory(kv: KvStore): Promise<{ status: 'FOUND'; facts: SnapshotFacts; fields: NonNullable<Awaited<ReturnType<typeof readSnapshot>>>; latest: IndexEntry } | { status: 'NO_SNAPSHOT' } | { status: 'UNREADABLE'; code: 'SNAPSHOT_UNREADABLE' | 'INDEX_INVALID' }> {
  const ix = await listIndex(kv);
  if (ix.entries.length === 0) return ix.invalid > 0 ? { status: 'UNREADABLE', code: 'INDEX_INVALID' } : { status: 'NO_SNAPSHOT' };
  const latest = ix.entries[ix.entries.length - 1];
  const snap = await readSnapshot(kv, latest); if (snap === null) return { status: 'UNREADABLE', code: 'SNAPSHOT_UNREADABLE' };
  return { status: 'FOUND', latest, fields: snap, facts: { seq: latest.seq, contentHash: latest.contentHash, createdAtUtc: latest.createdAtUtc, fieldsState: snap.payload.fields.state, fieldsReason: snap.payload.fields.reason, listsState: snap.listsState, fields: snap.fields } };
}
export async function latestFinding(kv: KvStore, nowMs: number): Promise<LatestFinding> {
  const l = await latestInventory(kv); if (l.status !== 'FOUND') return l;
  return { status: 'FOUND', result: findingFromSnapshot(l.facts, nowMs), latest: l.latest };
}
