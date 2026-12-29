/**
 * opsLicenceModule (R77 OPS-LICENCE): licence optimisation limited to SUPPORTED outcomes: the MEASURED inactive-account report (opintel/licenceInactivity.ts, counts only) and a governed REVIEW queue. No account is deactivated,
 * no seat is released, no application-role assignment is changed, and no saving is claimed (`savings.realised` is the literal NONE_CLAIMED and `savings.potential` NOT_COMPUTED). Four administrator keys, DEFAULT OFF and NOT WIRED
 * in production (`deps.opsLicence` is never set by the Forge shell, so every key answers ENTERPRISE_ADAPTER_NOT_WIRED); they read stored collections only and write only a review recommendation through the existing control-engine store:
 *
 *  ft_opsLicenceReport_v1  ADMIN VIEW_EVIDENCE        {}                              the measured report and what it does NOT measure. Reads stored evidence only.
 *  ft_opsLicenceQueue_v1   ADMIN MANAGE_REMEDIATION   {}                              puts the measured finding in the review queue (a LICENCE_INACTIVE_REVIEW recommendation, REVIEW_ONLY, never handed to a write lane).
 *  ft_opsLicenceGet_v1     ADMIN VIEW_EVIDENCE        {} | {recId}                    the queue, or one item.
 *  ft_opsLicenceDecide_v1  ADMIN APPROVE              {recId, decision:'REVIEWED'|'DISMISSED'}  a DIFFERENT administrator records the review outcome. It changes nothing in the platform.
 */
import { withFallbackDisclosure } from '../../../domain/enterprise/inventory/display';
import { analyseLicenceInactivity, licenceToRecommendation, type LicenceCapture } from '../../../domain/enterprise/opintel/licenceInactivity';
import { approve, isFail, reject, summarise } from '../../../domain/enterprise/opintel/controlEngine';
import { utilisationReview } from '../../../infra/enterprise/accessIntelService';
import { extendedDatasetKey } from '../../../domain/enterprise/storageKeys';
import { listRecommendations } from '../../../infra/enterprise/opintelStore';
import { bad, contextOf, loadRec, nowUtc, ok, payloadOf, recSummary, save, str, type Json } from './journeyKit';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';

export interface OpsLicenceWiring { readonly enabled: true }
const wiredOf = (c: EnterpriseCall): boolean => !!(c.deps as unknown as { opsLicence?: OpsLicenceWiring }).opsLicence;
const STATEMENT = 'These are measured counts and a review queue. Nothing is deactivated, no seat is released and no saving is claimed: the platform does not let this app change licence assignment or account state, and a deactivated account normally holds no paid seat.';

async function captureOf(c: EnterpriseCall): Promise<LicenceCapture | null> {
  const v = (await c.deps.kv.get(extendedDatasetKey('licence'))) as { schema?: string; result?: { id?: string; state?: string; items?: unknown } } | undefined;
  return v && v.schema === 'ft.extended-dataset@1' && v.result?.id === 'licence' && typeof v.result.state === 'string' && Array.isArray(v.result.items) ? { state: v.result.state, items: v.result.items } : null;
}
async function reportWithRun(c: EnterpriseCall) { const u = await utilisationReview(c.deps.kv); return { report: analyseLicenceInactivity({ series: u.series, licence: await captureOf(c), activity: null }), evidence: u.evidence }; }
async function report(c: EnterpriseCall) { return (await reportWithRun(c)).report; }

export const opsLicenceModule: EnterpriseResolverModule = (() => {
  const run = (allowed: readonly string[], fn: (p: Json, call: EnterpriseCall) => Promise<unknown>): EnterpriseHandler => async (request, call) => {
    if (!wiredOf(call)) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
    const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    try { return await fn(p, call); } catch (e) { void e; return bad(call, 'LICENCE_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }
  };
  const resolvers: Record<string, EnterpriseHandler> = {
    ft_opsLicenceReport_v1: run([], async (_p, call) => { const x = await reportWithRun(call); return ok(call, withFallbackDisclosure({ report: x.report, evidence: x.evidence, unsupported: UNSUPPORTED, statement: STATEMENT }, call.deps.clock.nowMs())); }),
    ft_opsLicenceQueue_v1: run([], async (_p, call) => {
      const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
      const r = await report(call); const b = licenceToRecommendation(r, ctx.actor, nowUtc(call)); if (isFail(b)) return bad(call, b.code, [b.detail.slice(0, 80)]);
      const ex = await listRecommendations(call.deps.kv); const open = ex.recommendations.find((x) => x.proposal.kind === 'LICENCE_INACTIVE_REVIEW' && x.lifecycle.state === 'PROPOSED' && x.proposal.basis.evidenceHash === b.rec.proposal.basis.evidenceHash);
      if (open) return ok(call, { status: 'ALREADY_QUEUED', recommendation: recSummary(open), statement: STATEMENT });
      const e = await save(call, b.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e]);
      return ok(call, { status: 'QUEUED', recommendation: recSummary(b.rec), executable: false, statement: STATEMENT });
    }),
    ft_opsLicenceGet_v1: run(['recId'], async (p, call) => {
      if (p.recId !== undefined) { const l = await loadRec(call, str(p.recId)); if ('out' in l) return l.out; return ok(call, { recommendation: recSummary(l.rec), statement: STATEMENT }); }
      const ls = await listRecommendations(call.deps.kv); const mine = ls.recommendations.filter((r) => r.proposal.kind === 'LICENCE_INACTIVE_REVIEW');
      return ok(call, { queue: mine.map(recSummary), summary: summarise(mine), invalidRecords: ls.invalid.length, truncated: ls.truncated, statement: STATEMENT });
    }),
    ft_opsLicenceDecide_v1: run(['recId', 'decision'], async (p, call) => {
      const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED'); if (p.decision !== 'REVIEWED' && p.decision !== 'DISMISSED') return bad(call, 'REQUEST_INVALID', ['DECISION_INVALID']);
      const l = await loadRec(call, str(p.recId)); if ('out' in l) return l.out; if (l.rec.proposal.kind !== 'LICENCE_INACTIVE_REVIEW') return bad(call, 'RECOMMENDATION_KIND_MISMATCH');
      const out = p.decision === 'REVIEWED' ? approve(l.rec, ctx.actor, nowUtc(call)) : reject(l.rec, ctx.actor, nowUtc(call), 'DISMISSED_BY_ADMIN');   // control-engine separation: the proposer cannot record the review outcome
      if (isFail(out)) return bad(call, out.code, [out.detail.slice(0, 80)]);
      const e = await save(call, out.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e]);
      return ok(call, { recommendation: recSummary(out.rec), executable: false, statement: `Recorded. ${STATEMENT}` });
    }),
  };
  return { name: 'ops-licence-review', resolvers, classification: {
    ft_opsLicenceReport_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_opsLicenceQueue_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' }, ft_opsLicenceGet_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_opsLicenceDecide_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE' } },
    separation: { ft_opsLicenceDecide_v1: async ({ request, actor, deps }) => {   // the central separation hook: proposer versus decider, from the stored recommendation
      const id = payloadOf(request).recId; if (typeof id !== 'string' || !/^rec_[0-9a-f]{32}$/.test(id) || actor.kind !== 'PSEUDONYM') return 'UNKNOWN';
      const { loadRecommendation } = await import('../../../infra/enterprise/opintelStore'); const l = await loadRecommendation(deps.kv, id); if (l.status !== 'FOUND') return 'UNKNOWN';
      const { isSameActor } = await import('../../../domain/enterprise/actorRef'); return isSameActor(actor, l.rec.lifecycle.proposedBy) ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR'; } } };
})();
export const OPS_LICENCE_LAPSE_CLASS = Object.freeze({ ft_opsLicenceReport_v1: 'EVIDENCE_ACCESS', ft_opsLicenceQueue_v1: 'NEW_PAID_WORK', ft_opsLicenceGet_v1: 'EVIDENCE_ACCESS', ft_opsLicenceDecide_v1: 'CONTINUE_AUTHORISED_WORK' } as const);
/** What the platform APIs do NOT let a Forge app do for licence saving. Documented, not offered. */
export const UNSUPPORTED: readonly string[] = Object.freeze([
  'Deactivating or deleting an account (user management is not available to a Forge app).', 'Removing a user from an application role, a group or a product (group and role membership changes are not offered to this app).',
  'Releasing, reassigning or reducing paid seats or changing the licence tier.', 'Reading when a person last used the product (last-active is not read with the current scopes), so an active account nobody uses is not measurable.',
  'Reading what the vendor bills, so a currency saving cannot be stated.',
]);
