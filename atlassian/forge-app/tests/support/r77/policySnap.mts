/** Stored inventory snapshots for the policy-enforcement tests (R77 item 14): the REAL inventory store over an in-memory KV. Synthetic data only. */
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import { appendBatch, refOf, requestHashOf, saveSnapshot } from '../../../src/infra/enterprise/inventoryStore';
import { buildInventoryPayload, datasetIdFor, type FieldEntry } from '../../../src/domain/enterprise/inventory/inventory';

export const fe = (i: string, n: string, over: Partial<FieldEntry> = {}): FieldEntry => ({ i, n, t: 'text', c: true, s: 1, x: 1, u: 'NO_INFORMATION', d: null, r: false, ...over });
export async function snap(kv: KvStore, id: string, at: string, fields: readonly FieldEntry[], o: { complete?: boolean; runId?: string | null; schemes?: ReadonlyArray<{ i: string; n: string; p: number }> } = {}) {
  const ds = datasetIdFor(requestHashOf(id), 'fields'); const a = await appendBatch(kv, ds, [...fields], 0); if (a.ok === false) throw new Error(a.errors.join());
  const complete = o.complete !== false;
  const r = await saveSnapshot(kv, { clientRequestId: id, nowIso: at, build: (seq) => buildInventoryPayload({ seq, runId: o.runId ?? null, runContentHash: null, accounts: null, groupNames: null,
    ...(o.schemes ? { catalogs: { groups: null, issueTypes: null, schemes: { complete: true, reason: null, items: o.schemes } } } : {}),
    fields: { complete, reason: complete ? null : 'PAGE_BUDGET', unreadable: 0, readCount: fields.length, dataset: refOf(ds, a.refs) }, trashed: null }) });
  if (r.status === 'REFUSED') throw new Error(`snapshot refused ${r.code}`);
  return r;
}
