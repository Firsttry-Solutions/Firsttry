/**
 * extendedDatasetsModule (R77; XP01/XP04/XP07/XP08/XP09/D10). Administrator-only, default OFF. Reads the ten extended datasets and the Jira audit records as the invoking administrator
 * through a READ-ONLY port, stores minimised results, and states per dataset DISABLED / NOT_PERMITTED / UNKNOWN / PARTIAL / COMPLETE: it never claims coverage without the scope.
 *
 *  ft_getExtendedCoverage_v1    ADMIN VIEW_EVIDENCE  {}                    coverage of the extended datasets from stored results (no Jira call); flag state stated.
 *  ft_collectExtendedDatasets_v1 ADMIN COLLECT       {datasets?: string[]}  one bounded read of the named (default all) datasets, flag-gated; fan-out datasets use the newest saved inventory.
 *  ft_compareExtendedDatasets_v1 ADMIN VIEW_EVIDENCE {datasets?: string[]}  R77 CFG-CMP, flag ENTERPRISE_CONFIG_COMPARISON ('ON', default OFF): previous vs current capture per dataset, COMPLETE-only comparison, no Jira call.
 *  ft_getChangeAttribution_v1   ADMIN VIEW_EVIDENCE  {collect?: boolean}    who changed configuration according to the Jira audit records (pseudonyms), with its coverage statement; `collect` reads new records first (flag ENTERPRISE_AUDIT_RECORD_SOURCE).
 * Flags are environment variables of the app (default absent = OFF). No write to Jira, no egress, no scope on the shipped manifest (the variant manifest adds them).
 */
import { forgeEnvironment } from '../../../shared/forgeEnvironment';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { collectExtended } from '../../../infra/enterprise/extendedDatasetCollector';
import { collectAuditRecords, readAttribution, AUDIT_RECORD_FLAG } from '../../../infra/enterprise/auditRecordSource';
import { EXTENDED_DATASET_IDS, EXTENDED_DATASETS_FLAG, extendedCoverageDto, extendedDatasetsEnabled, planOf, type ExtendedDatasetId, type ExtendedResult } from '../../../domain/enterprise/inventory/extendedDatasets';
import { extendedCoverageDisplay, attributionDisplay } from '../../../domain/enterprise/inventory/extendedDisplay';
import { emptyAttribution, type ChangeAttribution } from '../../../domain/enterprise/changeAttribution';
import { extendedDatasetKey, extendedDatasetPrevKey, ttlFor } from '../../../domain/enterprise/storageKeys';
import { listIndex, readSnapshot } from '../../../infra/enterprise/inventoryStore';
import { effectiveConsent } from '../../../domain/enterprise/identityConsent';
import { readConsentSafe } from '../../../infra/enterprise/identityConsentStore';
import { compareExtendedCaptures, comparisonDisplay, comparisonFreshness, type Capture } from '../../../domain/enterprise/inventory/extendedComparison';
import { evaluateConfigHealthRules, healthRulesDisplay } from '../../../domain/enterprise/inventory/configHealthRules';
import { AUDIT_TTL_DEFAULT_DAYS } from '../../../domain/enterprise/auditRetention';

type Json = Record<string, unknown>;
export interface ExtendedDeps { readPort: () => { get(path: string): Promise<import('../../../domain/enterprise/collection/quotaGovernor').HttpResponseLike> }; env: (call: EnterpriseCall) => Readonly<Record<string, string | undefined>>; grantedScopes: () => readonly string[] | null }
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const MAX_STORED_ITEMS = 1500;   // keeps one record far below the 240 KiB value budget

interface Stored { schema: 'ft.extended-dataset@1'; collectedAtUtc: string; result: ExtendedResult }
async function readStored(call: EnterpriseCall): Promise<ExtendedResult[]> {
  const out: ExtendedResult[] = [];
  for (const id of EXTENDED_DATASET_IDS) { const v = (await call.deps.kv.get(extendedDatasetKey(id))) as Stored | undefined; if (v && v.schema === 'ft.extended-dataset@1' && v.result?.id === id) out.push(v.result); }
  return out;
}
const slim = (r: ExtendedResult): ExtendedResult => (r.items.length <= MAX_STORED_ITEMS ? r : { ...r, state: r.state === 'COMPLETE' ? 'PARTIAL' : r.state, reason: r.reason ?? 'STORAGE_CAP', items: r.items.slice(0, MAX_STORED_ITEMS) });

export function createExtendedDatasetsModule(deps: ExtendedDeps): EnterpriseResolverModule {
  const coverage: EnterpriseHandler = async (request, call) => {
    if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const flag = extendedDatasetsEnabled(deps.env(call));
    const dto = { ...extendedCoverageDto(flag, flag ? await readStored(call) : []), auditRecordSource: deps.env(call)[AUDIT_RECORD_FLAG] === 'true' ? 'ENABLED' : 'DISABLED' };
    return ok(call, { ...dto, display: extendedCoverageDisplay(dto) });
  };
  const subjectsOf = async (call: EnterpriseCall, id: ExtendedDatasetId): Promise<string[]> => {
    const idx = (await listIndex(call.deps.kv)).entries; const e = idx[idx.length - 1]; if (!e) return [];
    const s = await readSnapshot(call.deps.kv, e); if (!s) return [];
    return id === 'fieldContexts' ? (s.fields ?? []).filter((f) => f.c).map((f) => f.i) : (s.groupCatalogue ?? []).map((g) => g.i);
  };
  const collect: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'datasets')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    let ids: ExtendedDatasetId[] = [...EXTENDED_DATASET_IDS];
    if (p.datasets !== undefined) {
      if (!Array.isArray(p.datasets) || p.datasets.length === 0 || p.datasets.length > EXTENDED_DATASET_IDS.length || !p.datasets.every((d) => typeof d === 'string' && (EXTENDED_DATASET_IDS as readonly string[]).includes(d))) return bad(call, 'REQUEST_INVALID', ['DATASETS_INVALID']);
      ids = [...new Set(p.datasets as ExtendedDatasetId[])];
    }
    const env = deps.env(call);
    if (!extendedDatasetsEnabled(env)) return ok(call, { status: 'DISABLED', reason: 'FLAG_OFF', results: [] });   // no Jira call, nothing written
    const port = deps.readPort(); const t0 = call.deps.clock.nowMs(); const results: ExtendedResult[] = [];
    for (const id of ids) {
      const pl = planOf(id);
      const subjects = pl.fanOut ? await subjectsOf(call, id) : undefined;
      const r = slim(await collectExtended(id, port, { env, grantedScopes: deps.grantedScopes(), subjects, outOfTime: () => call.deps.clock.nowMs() - t0 > 20_000 }));
      results.push(r);
      if (r.state !== 'DISABLED') {
        // R77 CFG-CMP (flag ENTERPRISE_CONFIG_COMPARISON, default OFF: nothing extra is written while off). The record being replaced becomes the previous capture only when it holds data
        // (COMPLETE or PARTIAL), so a denied or unreadable run never destroys the last usable baseline.
        if ((() => { try { return call.deps.configComparisonEnabled?.() === true; } catch { return false; } })()) {
          const old = (await call.deps.kv.get(extendedDatasetKey(id))) as Stored | undefined;
          if (old && old.schema === 'ft.extended-dataset@1' && old.result?.id === id && (old.result.state === 'COMPLETE' || old.result.state === 'PARTIAL')) await call.deps.kv.set(extendedDatasetPrevKey(id), old, { ttl: ttlFor('EXTENDED_DATASET') });
        }
        await call.deps.kv.set(extendedDatasetKey(id), { schema: 'ft.extended-dataset@1', collectedAtUtc: at(call), result: r } satisfies Stored, { ttl: ttlFor('EXTENDED_DATASET') });
      }
    }
    return ok(call, { status: 'DONE', results: results.map((r) => ({ id: r.id, state: r.state, reason: r.reason, readCount: r.readCount, unreadable: r.unreadable, retryAfterSeconds: r.retryAfterSeconds, missingScopes: r.missingScopes })), dto: extendedCoverageDto(true, results), display: extendedCoverageDisplay({ ...extendedCoverageDto(true, results), auditRecordSource: env[AUDIT_RECORD_FLAG] === 'true' ? 'ENABLED' : 'DISABLED' }) });
  };
    const asCapture = (v: unknown, id: ExtendedDatasetId): Capture | null => {
    const o = plain(v); const r = plain(o?.result);
    if (!o || !r || o.schema !== 'ft.extended-dataset@1' || r.id !== id || typeof r.state !== 'string' || !Array.isArray(r.items)) return null;
    return { collectedAtUtc: typeof o.collectedAtUtc === 'string' ? o.collectedAtUtc : null, state: r.state as Capture['state'], reason: typeof r.reason === 'string' ? r.reason : null, items: r.items };
  };
  const compare: EnterpriseHandler = async (request, call) => {
    const on = (() => { try { return call.deps.configComparisonEnabled?.() === true; } catch { return false; } })();
    if (!on) return ok(call, { status: 'DISABLED', reason: 'FLAG_OFF' });   // nothing is read or computed
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'datasets')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    let ids: ExtendedDatasetId[] = [...EXTENDED_DATASET_IDS];
    if (p.datasets !== undefined) {
      if (!Array.isArray(p.datasets) || p.datasets.length === 0 || p.datasets.length > EXTENDED_DATASET_IDS.length || !p.datasets.every((d) => typeof d === 'string' && (EXTENDED_DATASET_IDS as readonly string[]).includes(d))) return bad(call, 'REQUEST_INVALID', ['DATASETS_INVALID']);
      ids = [...new Set(p.datasets as ExtendedDatasetId[])];
    }
    const caps: Partial<Record<ExtendedDatasetId, { before: Capture | null; after: Capture | null }>> = {};
    for (const id of ids) caps[id] = { before: asCapture(await call.deps.kv.get(extendedDatasetPrevKey(id)), id), after: asCapture(await call.deps.kv.get(extendedDatasetKey(id)), id) };
    const c = compareExtendedCaptures(caps, ids);
    // WS2: freshness of the compared datasets and the deterministic health rules (XP05/XP06). Both are pure over the stored captures read here; the rules read the CURRENT capture of every dataset (no Jira call, nothing written).
    const freshness = comparisonFreshness(c, call.deps.clock.nowMs());
    const current: Partial<Record<ExtendedDatasetId, Capture | null>> = {};
    for (const id of EXTENDED_DATASET_IDS) current[id] = caps[id] ? caps[id]!.after : asCapture(await call.deps.kv.get(extendedDatasetKey(id)), id);
    const healthRules = evaluateConfigHealthRules({ current, comparison: c });
    return ok(call, { status: c.status, comparison: c, freshness, healthRules, display: comparisonDisplay(c, freshness), healthDisplay: healthRulesDisplay(healthRules) });
  };
  const attribution: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'collect') || (p.collect !== undefined && typeof p.collect !== 'boolean')) return bad(call, 'REQUEST_INVALID', ['REQUEST_INVALID_FIELD']);
    const env = deps.env(call);
    const show = (a: ChangeAttribution, extra: object = {}) => ok(call, { ...a, ...extra, display: attributionDisplay(a) });
    if (env[AUDIT_RECORD_FLAG] !== 'true') return show(emptyAttribution('DISABLED', 'FLAG_OFF'));
    if (p.collect === true) {
      const consented = effectiveConsent(await readConsentSafe(call.deps.identityConsent)).enabled;   // no consent: every author stays unattributed (NONE)
      if (call.deps.actors.prepare) await call.deps.actors.prepare(consented);
      const o = await collectAuditRecords(call.deps.kv, deps.readPort(), { env, grantedScopes: deps.grantedScopes(), nowMs: call.deps.clock.nowMs(), deriveActor: (id) => call.deps.actors.derive(id, consented), retentionTtlDays: AUDIT_TTL_DEFAULT_DAYS });
      return show(o.attribution, { retryAfterSeconds: o.retryAfterSeconds });
    }
    return show(await readAttribution(call.deps.kv, call.deps.clock.nowMs()));
  };
  return {
    name: 'extended-datasets',
    resolvers: { ft_getExtendedCoverage_v1: coverage, ft_collectExtendedDatasets_v1: collect, ft_compareExtendedDatasets_v1: compare, ft_getChangeAttribution_v1: attribution },
    classification: { ft_getExtendedCoverage_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_collectExtendedDatasets_v1: { class: 'ADMIN', capability: 'COLLECT' }, ft_compareExtendedDatasets_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getChangeAttribution_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' } },
  };
}

/** Production module: the Forge adapter is loaded lazily (only an administrator-context call reaches it); flags come from the app's environment (absent = OFF); the granted scopes are not observable at runtime, so the 401/403 of the call decides. */
export const extendedDatasetsModule: EnterpriseResolverModule = createExtendedDatasetsModule({
  readPort: () => (require('../../../infra/enterprise/extendedForgePort') as typeof import('../../../infra/enterprise/extendedForgePort')).forgeExtendedReadPort(),
  env: (call) => call.deps.flagEnv?.() ?? {}, grantedScopes: () => null,
});
