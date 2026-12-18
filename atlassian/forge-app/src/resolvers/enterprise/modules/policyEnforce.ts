/**
 * policyEnforceModule (R77 item 14: automated policy enforcement). Five administrator keys over EXISTING engines:
 *   Get       (free floor: read) the policy, its modes, the newest evaluation (complete-or-UNKNOWN per rule), the violation recommendations, the exceptions;
 *   Define    (licensed) a new immutable policy VERSION (policyVersion.ts): rules, parameters and the per-rule mode EVALUATION_ONLY | ENFORCE_WITH_APPROVAL;
 *   ExceptionRequest / ExceptionApprove (licensed) a per-rule (optionally per-subject) exception with an expiry; a DIFFERENT administrator approves, bound to the request hash;
 *   Propose   (licensed) hands ONE violation recommendation to the SAME journey path (ft_opsJourneyPropose_v1: impact assessment, hash-sealed plan, typed CLEAN_UP recommendation);
 *             approve -> execute -> verify -> monitor are the ft_opsJourney* keys, unchanged.
 * Evaluation itself is NOT a key: the existing pump step (E.evaluateExceptions -> policyEnforceStep) evaluates stored evidence. Nothing here reads or writes Jira; the only Jira write in the whole path remains the
 * governed, flag- and kill-switch-gated trash of the journey. A violation without a governed lane (access, baseline, duplicates) is a REVIEW item and says so.
 */
import { isSameActor, parseActorRef } from '../../../domain/enterprise/actorRef';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { buildApproval, buildEnforcementPolicy, buildException, exceptionCovers, PE_MODES, PE_RULE_IDS, PE_STATEMENT, type PeException, type PeRuleInput } from '../../../domain/enterprise/opintel/policyEnforcement';
import { countsAsRemediation, expireIfDue, isFail, summarise, type Recommendation } from '../../../domain/enterprise/opintel/controlEngine';
import { listIndex } from '../../../infra/enterprise/inventoryStore';
import { listRecommendations, loadRecommendation } from '../../../infra/enterprise/opintelStore';
import { currentPolicy, latestEvaluation, listExceptions, loadException, loadLink, policyHistory, saveApproval, saveException, saveLink, savePolicy } from '../../../infra/enterprise/policyEnforceStore';
import { opsJourneyModule } from './opsJourney';
import { deepDescriptor, deepDescriptorChecked } from '../../../infra/enterprise/inventoryService';
import { datasetsNotCompleteFresh } from '../../../domain/enterprise/drift/driftEngine';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const nowUtc = (c: EnterpriseCall): string => new Date(c.deps.clock.nowMs()).toISOString();
const bad = (c: EnterpriseCall, code: string, reasons: string[] = [], extra: Json = {}) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: nowUtc(c), ...extra });
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: nowUtc(c), data });
const REC_ID = /^rec_[0-9a-f]{32}$/;

/** Guard shared by the write keys: no unknown request fields, an attributable verified administrator. */
const guarded = (allowed: readonly string[], fn: (p: Json, actor: NonNullable<EnterpriseCall['attribution']>['storedActor'], call: EnterpriseCall) => Promise<unknown>): EnterpriseHandler => async (request, call) => {
  const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const attr = call.attribution; if (!call.auth?.tenantId || !attr || !attr.persistable || attr.storedActor.kind !== 'PSEUDONYM' || !call.authz || call.authz.adminCheck !== 'VERIFIED_ADMIN') return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
  try { return await fn(p, attr.storedActor, call); } catch (e) { void e; return bad(call, 'POLICY_ENFORCE_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }   // a value, never "done"
};

const recView = async (kv: EnterpriseCall['deps']['kv'], r: Recommendation, active: readonly PeException[]) => {
  const link = await loadLink(kv, r.recId);
  // The violation itself never counts as fixed: only the journey recommendation it was handed to, after an independent read-back, does (control engine rule, unchanged).
  const jl = link ? await loadRecommendation(kv, link.journeyRecId) : null;
  const rule = (r.proposal.evidence.find((e) => e.startsWith('rule:')) ?? '').slice(5); const ex = active.find((e) => exceptionCovers(e, rule, r.proposal.subject.id));
  const lj = link !== null;
  const queue = ex ? 'EXCUSED' : lj ? (jl && jl.status === 'FOUND' && countsAsRemediation(jl.rec) ? 'CLOSED_VERIFIED' : 'IN_JOURNEY') : r.lifecycle.state !== 'PROPOSED' ? 'CLOSED' : r.proposal.executable ? 'PROPOSE' : 'REVIEW';
  return { queue, excusedByException: ex ? ex.excId : null, excusedUntilUtc: ex ? ex.expiresAtUtc : null, journeyState: jl && jl.status === 'FOUND' ? jl.rec.lifecycle.state : null, journeyCountsAsRemediation: jl && jl.status === 'FOUND' ? countsAsRemediation(jl.rec) : false,
    recId: r.recId, state: r.lifecycle.state, kind: r.proposal.kind, intent: r.proposal.intent, executable: r.proposal.executable, subject: r.proposal.subject, change: r.proposal.change, rationale: r.proposal.rationale,
    rule, remediation: (r.proposal.evidence.find((e) => e.startsWith('remediation:')) ?? '').slice(12), mode: (r.proposal.evidence.find((e) => e.startsWith('mode:')) ?? '').slice(5),
    limitations: r.proposal.limitations, expiresAtUtc: r.proposal.expiresAtUtc, countsAsRemediation: countsAsRemediation(r), journeyRecId: link?.journeyRecId ?? null };
};

export const policyEnforceModule: EnterpriseResolverModule = {
  name: 'policy-enforce',
  resolvers: {
    ft_policyEnforceGet_v1: async (request, call) => {
      const p = payloadOf(request); if (Object.keys(p).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
      try {
        const kv = call.deps.kv; const now = call.deps.clock.nowMs();
        const cp = await currentPolicy(kv); const hist = await policyHistory(kv); const ev = await latestEvaluation(kv); const ex = await listExceptions(kv, now);
        const ls = await listRecommendations(kv); const mine = ls.recommendations.filter((r) => r.proposal.kind === 'POLICY_VIOLATION').map((r) => { const e = expireIfDue(r, nowUtc(call)); return isFail(e) ? r : e.rec; });
        const active = ex.exceptions.filter((e) => e.state === 'ACTIVE').map((e) => e.exception); const recs = await Promise.all(mine.map((r) => recView(kv, r, active)));
        const policy = cp.status === 'OK' ? { policyId: cp.stored.policy.policyId, version: cp.stored.policy.version, contentHash: cp.stored.policy.contentHash, createdAtUtc: cp.stored.policy.createdAtUtc,
          rules: cp.stored.policy.rules.map((r) => ({ ruleId: r.ruleId, ruleVersion: r.ruleVersion, parameters: r.parameters })) } : null;
        return ok(call, { policyStatus: cp.status, policy, history: hist.versions, snapshots: (await listIndex(kv)).entries.slice(-30).reverse().map((e) => ({ seq: e.seq, contentHash: e.contentHash, createdAtUtc: e.createdAtUtc })), ruleCatalogue: PE_RULE_IDS, modes: PE_MODES, evaluation: ev === null ? null : ev.record,
          exceptions: ex.exceptions.map((e) => ({ excId: e.exception.excId, ruleId: e.exception.ruleId, subjectId: e.exception.subjectId, reason: e.exception.reason, expiresAtUtc: e.exception.expiresAtUtc, state: e.state, approved: e.approval !== null })), invalidExceptions: ex.invalid,
          recommendations: recs, summary: { ...summarise(mine), fixedViaJourneyVerified: recs.filter((x) => x.journeyCountsAsRemediation).length }, invalidRecords: ls.invalid.length, truncated: ls.truncated || ex.truncated, statement: PE_STATEMENT });
      } catch (e) { void e; return bad(call, 'POLICY_ENFORCE_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }
    },
    ft_policyEnforceDefine_v1: guarded(['rules'], async (p, actor, call) => {
      if (!Array.isArray(p.rules)) return bad(call, 'REQUEST_INVALID', ['RULES_REQUIRED']);
      const rules: PeRuleInput[] = [];
      for (const r of p.rules as unknown[]) { const o = plain(r); if (!o || Object.keys(o).some((k) => k !== 'ruleId' && k !== 'mode' && k !== 'parameters')) return bad(call, 'REQUEST_INVALID', ['RULE_SHAPE_INVALID']); const pr = o.parameters === undefined ? {} : plain(o.parameters); if (!pr) return bad(call, 'REQUEST_INVALID', ['RULE_PARAMETERS_INVALID']); rules.push({ ruleId: str(o.ruleId) as PeRuleInput['ruleId'], mode: str(o.mode) as PeRuleInput['mode'], parameters: pr }); }
      // D07: a grant baseline names ONE committed run of THIS installation; the server (never the client) binds its comparable-subset digest, and refuses a run that is missing, unreadable or not COMPLETE and FRESH in every compared dataset.
      for (const r of rules) {
        const pr = r.parameters as Json | undefined; if (r.ruleId !== 'PE_BASELINE_DRIFT' || !pr || pr.baselineRunId === undefined) continue;
        if (pr.baselineSubsetHash !== undefined) return bad(call, 'REQUEST_INVALID', ['BASELINE_SUBSET_HASH_IS_SERVER_BOUND']);
        if (typeof pr.baselineRunId !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(pr.baselineRunId)) return bad(call, 'POLICY_REFUSED', ['PE_BASELINE_DRIFT:BASELINE_RUN_ID_INVALID']);
        const { descriptor: d } = await deepDescriptorChecked(() => deepDescriptor(call.deps.kv, pr.baselineRunId as string, nowUtc(call), { schemeIds: true }));
        if (!d) return bad(call, 'POLICY_REFUSED', ['PE_BASELINE_DRIFT:BASELINE_RUN_NOT_AVAILABLE']);
        const incomplete = datasetsNotCompleteFresh(d); if (incomplete.length > 0) return bad(call, 'POLICY_REFUSED', ['PE_BASELINE_DRIFT:BASELINE_RUN_INCOMPLETE', ...incomplete.slice(0, 6).map((k) => `DATASET:${k}`)]);
        (r as { parameters: Json }).parameters = { ...pr, baselineSubsetHash: d.subsetHash };
      }
      const cur = await currentPolicy(call.deps.kv); if (cur.status === 'INVALID') return bad(call, 'POLICY_RECORD_INVALID');
      const built = buildEnforcementPolicy(rules, nowUtc(call), cur.status === 'OK' ? cur.stored.policy : null);
      if (!built.ok) return bad(call, 'POLICY_REFUSED', built.errors.slice(0, 8));
      if ((await savePolicy(call.deps.kv, { schema: 'ft.pe.policy@1', policy: built.value, definedBy: actor })) === 'CONFLICT') return bad(call, 'POLICY_VERSION_CONFLICT', ['RELOAD_AND_RETRY']);
      return ok(call, { version: built.value.version, contentHash: built.value.contentHash, statement: 'The policy is stored as an immutable version. The next scheduled evaluation applies it to the newest stored inventory; nothing is changed in Jira, and a rule in ENFORCE_WITH_APPROVAL mode only raises recommendations.' });
    }),
    ft_policyEnforceExceptionRequest_v1: guarded(['ruleId', 'subjectId', 'reason', 'expiresAtUtc'], async (p, actor, call) => {
      const b = buildException({ ruleId: str(p.ruleId), subjectId: str(p.subjectId), reason: str(p.reason), requestedBy: actor, nowUtc: nowUtc(call), expiresAtUtc: str(p.expiresAtUtc) });
      if ('code' in b) return bad(call, 'EXCEPTION_REFUSED', [b.code]);
      const s = await saveException(call.deps.kv, b.exception);
      return ok(call, { excId: b.exception.excId, created: s === 'CREATED', state: 'PENDING_APPROVAL', expiresAtUtc: b.exception.expiresAtUtc, statement: 'The exception excuses nothing until a DIFFERENT administrator approves it, and it ends at its expiry.' });
    }),
    ft_policyEnforceExceptionApprove_v1: guarded(['excId'], async (p, actor, call) => {
      const l = await loadException(call.deps.kv, str(p.excId), call.deps.clock.nowMs());
      if ('error' in l) return bad(call, l.error === 'NOT_FOUND' ? 'EXCEPTION_NOT_FOUND' : 'EXCEPTION_INVALID');
      if (l.approval !== null) return bad(call, 'EXCEPTION_ALREADY_APPROVED');
      const a = buildApproval(l.exception, actor, nowUtc(call)); if ('code' in a) return bad(call, 'EXCEPTION_APPROVAL_REFUSED', [a.code]);
      const s = await saveApproval(call.deps.kv, a.approval); if (s === 'EXISTS') return bad(call, 'EXCEPTION_ALREADY_APPROVED');
      return ok(call, { excId: l.exception.excId, state: 'ACTIVE', expiresAtUtc: l.exception.expiresAtUtc });
    }),
    // Hands ONE violation recommendation to the SAME journey path. Only a CLEAN_UP violation has a governed lane; everything else is a review item and is refused here with that reason.
    ft_policyEnforcePropose_v1: guarded(['recId', 'acknowledgeEffects'], async (p, actor, call) => {
      const id = str(p.recId); if (!REC_ID.test(id)) return bad(call, 'REQUEST_INVALID', ['RECOMMENDATION_ID_INVALID']);
      const l = await loadRecommendation(call.deps.kv, id); if (l.status !== 'FOUND') return bad(call, l.status === 'NOT_FOUND' ? 'RECOMMENDATION_NOT_FOUND' : 'RECOMMENDATION_INVALID');
      const e = expireIfDue(l.rec, nowUtc(call)); if (isFail(e)) return bad(call, e.code); const rec = e.rec;
      if (rec.proposal.kind !== 'POLICY_VIOLATION') return bad(call, 'NOT_A_POLICY_VIOLATION');
      if (rec.lifecycle.state !== 'PROPOSED') return bad(call, 'RECOMMENDATION_NOT_PROPOSED', [rec.lifecycle.state]);
      if (!rec.proposal.executable || rec.proposal.change?.operation !== 'TRASH_FIELD') return bad(call, 'NO_GOVERNED_LANE_FOR_THIS_VIOLATION', [], { explanation: 'This violation is a review item: the app has no governed write lane for it. Decide it by hand in Jira.' });
      if ((await loadLink(call.deps.kv, id)) !== null) return bad(call, 'ALREADY_PROPOSED');
      const ruleId = (rec.proposal.evidence.find((x) => x.startsWith('rule:')) ?? '').slice(5);
      if ((await listExceptions(call.deps.kv, call.deps.clock.nowMs())).exceptions.some((x) => x.state === 'ACTIVE' && exceptionCovers(x.exception, ruleId, rec.proposal.subject.id))) return bad(call, 'EXCUSED_BY_ACTIVE_EXCEPTION', [], { explanation: 'An approved, unexpired exception covers this violation, so it is not proposed for change.' });
      const fieldId = String(rec.proposal.change.fieldId ?? '');
      const out = await opsJourneyModule.resolvers.ft_opsJourneyPropose_v1({ payload: { fieldId, acknowledgeEffects: str(p.acknowledgeEffects) } }, call) as { ok?: boolean; data?: { recommendation?: { recId?: string } } };
      if (out.ok !== true) return out;                                   // the journey's own refusal (candidate, dependency, effects acknowledgement, flag) is passed through unchanged
      const jr = out.data?.recommendation?.recId; if (!jr) return bad(call, 'JOURNEY_RECOMMENDATION_MISSING');
      await saveLink(call.deps.kv, { schema: 'ft.pe.link@1', violationRecId: id, journeyRecId: jr, promotedBy: actor, atUtc: nowUtc(call) });
      return ok(call, { ...(out.data as Json), policyRecId: id, journeyRecId: jr, next: 'Approve (a different administrator), execute, verify and monitor with the ft_opsJourney keys.' });
    }),
  },
  separation: {
    // APPROVE: the approver must differ from the requester of the exception; unreadable = UNKNOWN (refused). The builder enforces the same rule again.
    ft_policyEnforceExceptionApprove_v1: async ({ request, actor, deps }) => {
      const id = payloadOf(request).excId; if (typeof id !== 'string') return 'UNKNOWN';
      let l: Awaited<ReturnType<typeof loadException>>; try { l = await loadException(deps.kv, id, deps.clock.nowMs()); } catch (e) { void e; return 'UNKNOWN'; }
      if ('error' in l || actor.kind !== 'PSEUDONYM') return 'UNKNOWN';
      const who = parseActorRef(l.exception.requestedBy); if (!who.ok) return 'UNKNOWN';
      return isSameActor(actor, who.value) ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR';
    },
  },
  classification: {
    ft_policyEnforceGet_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },   // viewing policy results is free floor
    ft_policyEnforceDefine_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_policyEnforceExceptionRequest_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
    ft_policyEnforceExceptionApprove_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE' },
    ft_policyEnforcePropose_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
  },
};
/** Lapse class of every key (licence gating; pinned equal to KEY_LAPSE_CLASS by a test). */
export const POLICY_ENFORCE_LAPSE_CLASS: Readonly<Record<string, 'NEW_PAID_WORK' | 'CONTINUE_AUTHORISED_WORK' | 'FREE_FLOOR' | 'EVIDENCE_ACCESS'>> = Object.freeze({
  ft_policyEnforceGet_v1: 'EVIDENCE_ACCESS', ft_policyEnforceDefine_v1: 'NEW_PAID_WORK', ft_policyEnforceExceptionRequest_v1: 'NEW_PAID_WORK', ft_policyEnforceExceptionApprove_v1: 'CONTINUE_AUTHORISED_WORK', ft_policyEnforcePropose_v1: 'NEW_PAID_WORK',
});
