/** Governance by exception ports. The store holds the ledger AND the last run's outputs in one record, so a replay after a crash returns the same candidates. Persistence is optimistic (expectedVersion). */
import { applyObservation, emptyLedger, type ApplyResult, type Ledger, type NotificationCandidate, type Observation, type SuppressionRecord } from './findingLedger';
export interface StoredLedger { readonly ledger: Ledger; readonly candidates: readonly NotificationCandidate[]; readonly suppressed: readonly SuppressionRecord[] }
export interface FindingLedgerStore { load(): Promise<StoredLedger | null>; /** Resolves false when expectedVersion no longer matches (a concurrent writer won). */ save(next: StoredLedger, expectedVersion: number): Promise<boolean> }
export const memoryLedgerStore = (): FindingLedgerStore => { let cur: StoredLedger | null = null; return { load: async () => cur, save: async (n, v) => { if ((cur?.ledger.version ?? 0) !== v) return false; cur = n; return true; } }; };

/** One pump-callable unit: ledger update + candidates, no customer action. Replay returns the stored outputs. Wiring into pumpMaintenance is a documented seam (see GOVERNANCE_BY_EXCEPTION.md). */
export async function recordObservation(store: FindingLedgerStore, obs: Observation): Promise<ApplyResult> {
  const cur = await store.load();
  const r = applyObservation(cur?.ledger ?? emptyLedger(), obs);
  if (r.status === 'IDEMPOTENT_REPLAY' && cur) return { ...r, candidates: cur.candidates, suppressed: cur.suppressed };
  if (r.status !== 'APPLIED') return r;
  if (!(await store.save({ ledger: r.ledger, candidates: r.candidates, suppressed: r.suppressed }, cur?.ledger.version ?? 0))) return { ...r, status: 'INVALID', reasons: ['CONCURRENT_UPDATE_RETRY'], candidates: [], suppressed: [] };
  return r;
}
