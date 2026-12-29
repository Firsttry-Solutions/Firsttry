/**
 * licenceReviewModule (R77 FEAT-FIN; XP08 candidates, XP09 financial value). Administrator-only READS of already stored evidence: no Jira call, no collection, no write, no new scope, no new storage key, no account identifier.
 *
 *  ft_getLicenceReview_v1     ADMIN VIEW_EVIDENCE   {} | {price:{amount:'12.50',currency:'EUR',period:'MONTH'|'YEAR'} [,assumeInactiveHoldSeats:boolean] [,compare:{beforeRunId,afterRunId} [,assumeActiveHoldSeats:boolean]]}   account counts, seats by application role and group member counts (when the flag-gated
 *                             collection stored them), review candidates and, ONLY when the administrator entered a price, a POTENTIAL, UNVERIFIED range with its assumptions. Nothing is stored, including the price.
 *                             XP09: with `compare` it also returns `realised`, the before/after DELTA of two committed collections' stored account counts (UNKNOWN unless both are COMPLETE and reconcile); a currency figure only with an entered price AND the stated seat assumption.
 *  ft_exportLicenceReview_v1  ADMIN EXPORT_EVIDENCE {format:'JSON'|'CSV', ...the same arguments}   hash-bound document (JSON) or CSV of the same view. UNSIGNED: the hash proves internal consistency only.
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { utilisationReview } from '../../../infra/enterprise/accessIntelService';
import { extendedDatasetsEnabled, type ExtendedResult } from '../../../domain/enterprise/inventory/extendedDatasets';
import { extendedDatasetKey } from '../../../domain/enterprise/storageKeys';
import { INTEGRITY_UNPINNED, buildLicenceReview, formatMinor, licenceReviewCsv, licenceReviewDisplay, parseLicenceRequest, type LicenceReviewModel, type PriceRequest } from '../../../domain/enterprise/finance/licenceReview';
import { displayToText, fallbackText, withFallbackDisclosure } from '../../../domain/enterprise/inventory/display';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const emit = (e: AuditEvent) => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));
interface Stored { schema: 'ft.extended-dataset@1'; collectedAtUtc?: string; result: ExtendedResult }
const FORMATS = ['JSON', 'CSV'] as const;

export function createLicenceReviewModule(): EnterpriseResolverModule {
  const flagOf = (c: EnterpriseCall): boolean => extendedDatasetsEnabled(c.deps.flagEnv?.() ?? {});
  const storedOf = async (c: EnterpriseCall, id: 'licence' | 'groupMemberCounts'): Promise<{ result: ExtendedResult; collectedAtUtc: string | null } | null> => {
    const v = (await c.deps.kv.get(extendedDatasetKey(id))) as Stored | undefined;
    return v && v.schema === 'ft.extended-dataset@1' && v.result?.id === id ? { result: v.result, collectedAtUtc: typeof v.collectedAtUtc === 'string' ? v.collectedAtUtc : null } : null;
  };
  const model = async (c: EnterpriseCall, request: PriceRequest): Promise<LicenceReviewModel & { evidence: { runId: string | null; collectedAtUtc: string | null; newerRunsSkipped: ReadonlyArray<{ runId: string; reason: string }> } }> => {
    const u = await utilisationReview(c.deps.kv);
    const last = u.series.length > 0 ? u.series[u.series.length - 1] : null;
    const flag = flagOf(c);
    const lic = flag ? await storedOf(c, 'licence') : null, grp = flag ? await storedOf(c, 'groupMemberCounts') : null;
    return { ...buildLicenceReview({ accounts: last ? { runId: last.runId, collectedAtUtc: last.collectedAtUtc, state: last.state, counts: last.counts } : null, flagEnabled: flag,
      licence: lic?.result ?? null, licenceCollectedAtUtc: lic?.collectedAtUtc ?? null, groupCounts: grp?.result ?? null, request, series: u.series }), evidence: u.evidence };
  };

  const review: EnterpriseHandler = async (request, call) => {
    const p = parseLicenceRequest(payloadOf(request)); if ('reasons' in p) return bad(call, 'REQUEST_INVALID', p.reasons);
    const m = await model(call, p.value);
    return ok(call, withFallbackDisclosure({ ...m, display: licenceReviewDisplay(m) }, call.deps.clock.nowMs()));
  };

  const exportView: EnterpriseHandler = async (request, call) => {
    const { format, ...rest } = payloadOf(request);
    if (typeof format !== 'string' || !(FORMATS as readonly string[]).includes(format)) return bad(call, 'REQUEST_INVALID', ['FORMAT_INVALID']);
    const p = parseLicenceRequest(rest); if ('reasons' in p) return bad(call, 'REQUEST_INVALID', p.reasons);
    const m = await model(call, p.value);
    // Only a view that holds stored evidence is exported; "no committed collection and no licence data" is not turned into a document.
    if (m.accounts.counts === null && m.licence.state !== 'COMPLETE' && m.licence.state !== 'PARTIAL') return bad(call, 'NOTHING_TO_EXPORT', ['NO_EVIDENCE']);
    const pr = p.value.price;
    const fb = m.evidence.newerRunsSkipped.length > 0 ? { runId: m.evidence.runId, collectedAtUtc: m.evidence.collectedAtUtc, skipped: m.evidence.newerRunsSkipped } : null;   // a more recent collection passed over is part of the hashed document
    const fbNotice = fb ? fallbackText(fb, call.deps.clock.nowMs()) : null;
    const body = { schema: 'ft.licence-review-export@1', generatedAtUtc: at(call), integrity: { hash: 'SHA-256', canonicalisation: 'JSON, object keys sorted, no whitespace', anchored: false, signed: false, statement: INTEGRITY_UNPINNED },
      request: { price: pr === null ? null : { amount: formatMinor(pr.amountMinor), currency: pr.currency, period: pr.period }, assumeInactiveHoldSeats: p.value.assumeInactiveHoldSeats, ...(p.value.compare ? { compare: p.value.compare, assumeActiveHoldSeats: p.value.assumeActiveHoldSeats === true } : {}) }, result: m, ...(fb ? { collectionFallback: { shownRunId: fb.runId, newerRunsSkipped: fb.skipped, notice: fbNotice } } : {}) };
    const contentHash = sha256Hex(canonicalJson(body));
    const occurredAtUtc = at(call); const eventId = sha256Hex(canonicalJson({ kind: 'LICENCE_REVIEW_EXPORTED', occurredAtUtc, format, contentHash })).slice(0, 32);
    emit({ eventId, occurredAtUtc, kind: 'LICENCE_REVIEW_EXPORTED', actor: NO_ACTOR, capability: 'EXPORT_EVIDENCE', outcome: 'ALLOWED', subjectRef: contentHash.slice(0, 16), evidenceContentHash: null, reasonCode: 'EXPORTED' });
    const common = { format, filename: `firsttry-licence-review-${contentHash.slice(0, 12)}`, contentHash, auditEventIds: [eventId] };
    return ok(call, format === 'CSV'
      ? { ...common, csv: `${fbNotice ? `# ${fbNotice.replace(/\n/g, ' ')}\n` : ''}${licenceReviewCsv(m, contentHash)}` }
      : { ...common, document: { ...body, contentHash }, text: `${fbNotice ? `${fbNotice}\n\n` : ''}${displayToText(licenceReviewDisplay(m))}\n\nContent hash (SHA-256 of the JSON document body): ${contentHash}\n${INTEGRITY_UNPINNED}\nThis is a read of stored collections. It is not a certification, not a backup and not a verified saving.\n` });
  };

  return {
    name: 'licence-review',
    resolvers: { ft_getLicenceReview_v1: review, ft_exportLicenceReview_v1: exportView },
    classification: { ft_getLicenceReview_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_exportLicenceReview_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' } },
  };
}
export const licenceReviewModule: EnterpriseResolverModule = createLicenceReviewModule();
