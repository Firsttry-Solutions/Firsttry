/**
 * reportSettingsModule (R77 P08/P12): the installation-wide, administrator-controlled, DEFAULT-OFF options of the evidence pack.
 *
 *  ft_reportSettings_v1  {action:'GET'}                                                         the stored setting (seq, periodCadence, listDecisionsInReport) and what each option adds to a pack
 *                        {action:'SET', expectedSeq, periodCadence?, listDecisionsInReport?}    applies it as the next immutable version (create-only; a stale expectedSeq is a CONFLICT)
 *
 * periodCadence: null (off) | 'DAILY' | 'WEEKLY' | 'MONTHLY' | whole hours 1..8760 (the cadence the installation EXPECTS to collect at; the pack then states committed runs and gaps against it, never a promise).
 * listDecisionsInReport: boolean (the report PDF also lists decisions and sign-offs by pack-local label).
 * Free floor (class ADMIN, capability EXPORT_EVIDENCE: the same authority as exporting): packs of existing evidence are free, and so is choosing what they state. Every change is mandatory-audited by the registry hook.
 */
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';
import { KEY_FAMILIES, policyVersionKey, ttlFor } from '../../../domain/enterprise/storageKeys';
import { contentHashOf } from '../../../domain/enterprise/canonical';
import { cadenceHoursOf } from '../../../domain/enterprise/reporting/periodCoverage';

type Json = Record<string, unknown>;
export const REPORT_SETTINGS_ID = '_report-settings';
export interface ReportSettings { readonly schema: 'ft.report-settings@1'; readonly seq: number; readonly periodCadence: 'DAILY' | 'WEEKLY' | 'MONTHLY' | number | null; readonly listDecisionsInReport: boolean; readonly savedAtUtc: string; readonly previousHash: string | null; readonly contentHash: string }
export const NEVER_SET: Pick<ReportSettings, 'seq' | 'periodCadence' | 'listDecisionsInReport'> = Object.freeze({ seq: 0, periodCadence: null, listDecisionsInReport: false });
const payloadOf = (request: unknown): Json => { const p = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {}; };
const at = (c: EnterpriseCall): string => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const body = (s: Omit<ReportSettings, 'contentHash'>): Json => ({ ...s });
const valid = (v: unknown): ReportSettings | null => {
  if (!v || typeof v !== 'object') return null; const s = v as ReportSettings;
  if (s.schema !== 'ft.report-settings@1' || !Number.isInteger(s.seq) || s.seq < 1 || typeof s.listDecisionsInReport !== 'boolean' || typeof s.savedAtUtc !== 'string') return null;
  if (s.periodCadence !== null && cadenceHoursOf(s.periodCadence) === null) return null;
  const { contentHash, ...rest } = s; return contentHash === contentHashOf(body(rest)) ? s : null;
};
/** The newest stored setting. `invalid` = a stored record is unreadable or altered: callers fail closed to the defaults (nothing optional is added). */
export async function readReportSettings(kv: EnterpriseCall['deps']['kv']): Promise<{ settings: ReportSettings | null; invalid: boolean }> {
  const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${REPORT_SETTINGS_ID}:`; let cursor: string | null = null, last: string | null = null;
  do { const pg = await kv.list(prefix, cursor, 50); for (const k of pg.keys) if (last === null || k > last) last = k; cursor = pg.nextCursor; } while (cursor !== null);
  if (last === null) return { settings: null, invalid: false };
  const s = valid(await kv.get(last));
  return s && policyVersionKey(REPORT_SETTINGS_ID, s.seq) === last ? { settings: s, invalid: false } : { settings: null, invalid: true };
}
/** The effective options a pack export applies (defaults when nothing is stored or the store is invalid). */
export async function effectiveReportOptions(kv: EnterpriseCall['deps']['kv']): Promise<{ expectedCadenceHours: number | null; listDecisionsInReport: boolean }> {
  const { settings } = await readReportSettings(kv);
  return { expectedCadenceHours: settings && settings.periodCadence !== null ? cadenceHoursOf(settings.periodCadence) : null, listDecisionsInReport: settings?.listDecisionsInReport === true };
}
const view = (s: ReportSettings | null) => ({ seq: s?.seq ?? 0, periodCadence: s?.periodCadence ?? null, listDecisionsInReport: s?.listDecisionsInReport === true, savedAtUtc: s?.savedAtUtc ?? null,
  options: { periodCadence: 'Adds a period-coverage section to the pack: committed collections in the review period and stretches longer than 1.5x the expected cadence without one. It states what was collected, not that the period was fully covered.', listDecisionsInReport: 'Adds the decisions and sign-offs (by pack-local label, no names beyond what the pack already states) to the report PDF.' },
  defaults: 'Both options are off until an administrator turns them on; existing packs are unchanged.' });

export function createReportSettingsModule(): EnterpriseResolverModule {
  const handler = async (request: unknown, call: EnterpriseCall) => {
    const p = payloadOf(request);
    if (p.action === 'GET' && Object.keys(p).length === 1) { const { settings, invalid } = await readReportSettings(call.deps.kv); return invalid ? bad(call, 'SETTINGS_STORE_INVALID') : ok(call, view(settings)); }
    if (p.action !== 'SET' || Object.keys(p).some((k) => !['action', 'expectedSeq', 'periodCadence', 'listDecisionsInReport'].includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    if (!Number.isInteger(p.expectedSeq) || (p.expectedSeq as number) < 0 || (p.expectedSeq as number) > 100_000) return bad(call, 'REQUEST_INVALID', ['EXPECTED_SEQ_INVALID']);
    if (p.periodCadence === undefined && p.listDecisionsInReport === undefined) return bad(call, 'REQUEST_INVALID', ['NO_CHANGE_REQUESTED']);
    if (p.periodCadence !== undefined && p.periodCadence !== null && cadenceHoursOf(p.periodCadence) === null) return bad(call, 'REQUEST_INVALID', ['PERIOD_CADENCE_INVALID']);
    if (p.listDecisionsInReport !== undefined && typeof p.listDecisionsInReport !== 'boolean') return bad(call, 'REQUEST_INVALID', ['LIST_DECISIONS_INVALID']);
    const { settings, invalid } = await readReportSettings(call.deps.kv); if (invalid) return bad(call, 'SETTINGS_STORE_INVALID');
    const cur = settings?.seq ?? 0;
    if (cur !== p.expectedSeq) return bad(call, 'CONFLICT', ['SETTINGS_CHANGED']);
    const next: Omit<ReportSettings, 'contentHash'> = { schema: 'ft.report-settings@1', seq: cur + 1, periodCadence: p.periodCadence !== undefined ? (p.periodCadence as ReportSettings['periodCadence']) : (settings?.periodCadence ?? null), listDecisionsInReport: p.listDecisionsInReport !== undefined ? (p.listDecisionsInReport as boolean) : (settings?.listDecisionsInReport === true), savedAtUtc: at(call), previousHash: settings?.contentHash ?? null };
    if (settings && next.periodCadence === settings.periodCadence && next.listDecisionsInReport === settings.listDecisionsInReport) return ok(call, { status: 'UNCHANGED', ...view(settings) });
    const made: ReportSettings = { ...next, contentHash: contentHashOf(body(next)) };
    try { await call.deps.kv.set(policyVersionKey(REPORT_SETTINGS_ID, made.seq), made, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); } catch (e) { if ((await readReportSettings(call.deps.kv)).settings?.seq === made.seq) return bad(call, 'CONFLICT', ['SETTINGS_CHANGED']); throw e; }
    return ok(call, { status: 'APPLIED', ...view(made) });
  };
  return { name: 'report-settings', resolvers: { ft_reportSettings_v1: handler }, classification: { ft_reportSettings_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' } } };
}
export const reportSettingsModule: EnterpriseResolverModule = createReportSettingsModule();
