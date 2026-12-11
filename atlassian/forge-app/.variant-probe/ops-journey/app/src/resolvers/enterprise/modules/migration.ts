/**
 * migrationModule (R77 B12/B13/B16; XP12/XP13/XP16). Administrator-only, DOCUMENT-BASED reads: the two inventory export files are in the request; nothing is read from or written to storage, no Jira call,
 * no scope, no audit event (routine read). Default OFF: the app environment value ENTERPRISE_MIGRATION_READINESS must be exactly 'ON' (read by the Forge shell, deps.migrationReadinessEnabled).
 *
 *  ft_getMigrationReadiness_v1  ADMIN VIEW_EVIDENCE  {source, target}                    readiness report by dataset with mapping candidates, conflicts, coverage and UNKNOWN; not JCMA.
 *  ft_getMigrationPlan_v1       ADMIN VIEW_EVIDENCE  {source, target}                    dry-run plan (what would change, risk, rollback note); execution NONE, no write port; plus the per-section equivalence plan (WS2 XP16: candidates only).
 *  ft_getMigrationIdRemap_v1    ADMIN VIEW_EVIDENCE  {source, target, lookup?: {dataset, ids[<=100]}}  candidate id remap; one-to-one name matches only.
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { verifyDocument, MAX_DOCUMENT_BYTES, type InventoryDocument } from '../../../domain/enterprise/inventory/transfer';
import { buildEquivalencePlan, equivalenceDisplay } from '../../../domain/enterprise/inventory/equivalencePlan';
import { DATASET_IDS, MAX_LOOKUP_IDS, type Computed, buildMigrationPlan, buildRemap, computeReadiness, planDisplay, readinessDisplay, remapDisplay, type DatasetId, type Side } from '../../../domain/enterprise/inventory/migration';

export const MAX_COMBINED_BYTES = MAX_DOCUMENT_BYTES;   // both files together; hosted payload limit UNVERIFIED
type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });

function side(label: 'SOURCE' | 'TARGET', doc: unknown): { side: Side } | { reason: string } {
  const v = verifyDocument(doc);
  if (v.ok === false) return { reason: `${label}:${v.code}` };
  const d = doc as InventoryDocument;
  return { side: { payload: v.payload, lists: d.lists, documentHash: d.documentHash, exportedAtUtc: d.exportedAtUtc } };
}

export function createMigrationModule(): EnterpriseResolverModule {
  const handler = (build: (c: Computed, p: Json, call: EnterpriseCall) => unknown, allowed: readonly string[]): EnterpriseHandler => async (request, call) => {
    const on = (() => { try { return call.deps.migrationReadinessEnabled?.() === true; } catch { return false; } })();
    if (!on) return ok(call, { status: 'DISABLED', reason: 'FLAG_OFF' });   // nothing is read or computed
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => !allowed.includes(k)) || p.source === undefined || p.target === undefined) return bad(call, 'REQUEST_INVALID', ['SOURCE_AND_TARGET_REQUIRED_NO_UNKNOWN_FIELDS']);
    // Combined size cap: the Forge invocation payload limit is UNVERIFIED, so both files together stay within the single-file cap that the existing compare key already sends. Refused before any parsing work.
    const size = (() => { try { return JSON.stringify(p.source).length + JSON.stringify(p.target).length; } catch { return Infinity; } })();
    if (size > MAX_COMBINED_BYTES) return bad(call, 'PAYLOAD_TOO_LARGE', [`LIMIT_${MAX_COMBINED_BYTES}_BYTES_BOTH_FILES`]);
    const s = side('SOURCE', p.source); if ('reason' in s) return bad(call, 'DOCUMENT_INVALID', [s.reason]);   // an unverified file is never compared
    const t = side('TARGET', p.target); if ('reason' in t) return bad(call, 'DOCUMENT_INVALID', [t.reason]);
    const c = computeReadiness(s.side, t.side);
    if ('refused' in c) return bad(call, c.refused);
    const d = build(c, p, call);
    return d && typeof d === 'object' && '__bad' in d ? bad(call, 'REQUEST_INVALID', (d as { __bad: string[] }).__bad) : ok(call, d);
  };
  const readiness = handler((c) => ({ status: c.readiness.status, report: c.readiness, display: readinessDisplay(c.readiness) }), ['source', 'target']);
  // WS2 XP16: the dry-run plan also carries the per-section equivalence plan (candidates only, ids never matched, every unread dataset named); no new key.
  const plan = handler((c) => { const pl = buildMigrationPlan(c); const eq = buildEquivalencePlan(c); return { status: pl.status, plan: pl, display: planDisplay(pl), equivalence: eq, equivalenceDisplay: equivalenceDisplay(eq) }; }, ['source', 'target']);
  const remap = handler((c, p) => {
    const lk = p.lookup;
    if (lk !== undefined) {
      const o = plain(lk);
      if (!o || Object.keys(o).some((k) => k !== 'dataset' && k !== 'ids') || !(DATASET_IDS as readonly unknown[]).includes(o.dataset) || !Array.isArray(o.ids) || o.ids.length < 1 || o.ids.length > MAX_LOOKUP_IDS || o.ids.some((x) => typeof x !== 'string' || x.length < 1 || x.length > 256)) return { __bad: ['LOOKUP_INVALID'] };
      const m = buildRemap(c, { dataset: o.dataset as DatasetId, ids: [...new Set(o.ids as string[])] }); return { status: 'OK', remap: m, display: remapDisplay(m) };
    }
    const m = buildRemap(c, null); return { status: 'OK', remap: m, display: remapDisplay(m) };
  }, ['source', 'target', 'lookup']);
  return {
    name: 'migration',
    resolvers: { ft_getMigrationReadiness_v1: readiness, ft_getMigrationPlan_v1: plan, ft_getMigrationIdRemap_v1: remap },
    classification: {
      ft_getMigrationReadiness_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getMigrationPlan_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getMigrationIdRemap_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    },
  };
}
export const migrationModule: EnterpriseResolverModule = createMigrationModule();
