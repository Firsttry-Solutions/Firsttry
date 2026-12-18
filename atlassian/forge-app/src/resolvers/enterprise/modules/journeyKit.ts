/**
 * Journey kit (R77 OPS-RESTORE / OPS-ACCESS / OPS-RECERT): the ten administrator keys of one customer journey over EXISTING engines (no new engine), parameterised by a small driver:
 *   collect (read; finding + coverage limits)  ->  propose (hash-sealed governed plan bound to a typed recommendation)  ->  approve (a DIFFERENT administrator, bound to the plan hash)  ->  execute (dry run by default; a real run needs
 *   the explicit confirmation; kill switch before every write)  ->  verify (an INDEPENDENT fresh read; for recertification also a LATER COMPLETE observation)  ->  monitor (recurrence).  Plus cancel, get, enable, disable (the kill switch).
 * The control engine (opintel/controlEngine.ts) holds the recommendation lifecycle; the governed engine of the driver holds the plan, approval, execution, per-item read-back and audit chain. Remediation or restoration is counted
 * ONLY after an APPLIED execution AND an independent read that shows the condition. DEFAULT OFF and NOT WIRED in production: the wiring (`deps.<slot>`) is never set by the Forge shell, so every key answers
 * ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read or written. The driver's flag (exact `true`) and the installation kill switch are checked by the engine on every call; the central guard has already decided administrator,
 * licence class and persistable attribution, and this kit re-checks them.
 */
import { isSameActor } from '../../../domain/enterprise/actorRef';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import type { ChangeRecord, GovernedEngine, PlanView, Refusal } from '../../../domain/enterprise/writes/governedWriteEngine';
import { writeFlagEnabled, type WriteChangeStore, type WriteContext } from '../../../domain/enterprise/writes/writePort';
import { approve, countsAsRemediation, expireIfDue, handoffOf, isFail, markHandedOff, recordExecution, recordMonitoring, recordProof, recordVerification, reject, summarise, type Recommendation, type RecommendationKind } from '../../../domain/enterprise/opintel/controlEngine';
import { itemOfRecommendation, itemOk, readPresence, type EngineItem, type ItemOutcome, type PresencePort } from '../../../domain/enterprise/opintel/journeyItems';
import { listRecommendations, loadRecommendation, saveRecommendationVersion } from '../../../infra/enterprise/opintelStore';

export type Json = Record<string, unknown>;
export interface JourneyWiring<P> {
  readonly store: WriteChangeStore<ChangeRecord>; readonly port: () => P; readonly killSwitchAllows: () => Promise<boolean>; readonly setSwitch: (on: boolean) => Promise<boolean>;
  readonly proposerOf: (changeId: string) => Promise<{ readonly kind: string; readonly ref?: string } | null>;
}
export type Fail = { readonly out: ReturnType<typeof bad> };
export type LapseClass = 'NEW_PAID_WORK' | 'CONTINUE_AUTHORISED_WORK' | 'FREE_FLOOR' | 'EVIDENCE_ACCESS';
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
export const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const nowUtc = (c: EnterpriseCall): string => new Date(c.deps.clock.nowMs()).toISOString();
export const bad = (c: EnterpriseCall, code: string, reasons: string[] = [], extra: Json = {}) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: nowUtc(c), ...extra });
export const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: nowUtc(c), data });
const refusal = (c: EnterpriseCall, f: Refusal) => ({ ok: false as const, code: f.code, message: f.code, reasons: f.detail ? [String(f.detail).slice(0, 80)] : [], licenceCode: f.licenceCode, retryAfterSeconds: f.retryAfterSec, generatedAtUtc: nowUtc(c) });
const CHANGE_ID = /^wc_[0-9a-f]{32}$/; const REC_ID = /^rec_[0-9a-f]{32}$/;

export function contextOf(call: EnterpriseCall): WriteContext | null {
  const tenantId = call.auth?.tenantId; const attr = call.attribution;
  if (!tenantId || !attr || !attr.persistable || attr.storedActor.kind !== 'PSEUDONYM' || !call.authz) return null;
  return { tenantId, actor: attr.storedActor, administrator: call.authz.adminCheck === 'VERIFIED_ADMIN', entitlement: { state: 'LICENSED', reason: 'ACTIVE' } };
}
export const recSummary = (r: Recommendation) => ({ recId: r.recId, proposalHash: r.proposalHash, state: r.lifecycle.state, version: r.lifecycle.version, kind: r.proposal.kind, subject: r.proposal.subject, change: r.proposal.change, limitations: r.proposal.limitations, expiresAtUtc: r.proposal.expiresAtUtc,
  executedOutcome: r.lifecycle.execution?.outcome ?? null, verification: r.lifecycle.verification?.outcome ?? null, proofRef: r.lifecycle.proofRef, countsAsRemediation: countsAsRemediation(r), history: r.lifecycle.history.slice(-8) });
export async function save(call: EnterpriseCall, r: Recommendation): Promise<string | null> { const s = await saveRecommendationVersion(call.deps.kv, r); return s.status === 'REFUSED' ? s.code ?? 'REC_STORE_REFUSED' : null; }
export async function loadRec(call: EnterpriseCall, id: string): Promise<{ rec: Recommendation } | Fail> {
  if (!REC_ID.test(id)) return { out: bad(call, 'REQUEST_INVALID', ['RECOMMENDATION_ID_INVALID']) };
  const l = await loadRecommendation(call.deps.kv, id);
  if (l.status === 'FOUND') return { rec: l.rec }; return { out: bad(call, l.status === 'NOT_FOUND' ? 'RECOMMENDATION_NOT_FOUND' : 'RECOMMENDATION_INVALID', [l.status === 'INVALID' ? l.code : 'NOT_FOUND']) };
}

export interface Prepared { readonly rec: Recommendation; readonly isNew: boolean; readonly items: readonly EngineItem[]; readonly context?: unknown; readonly extra?: Json }
export interface JourneyDriver<P extends PresencePort> {
  readonly name: string; readonly prefix: string; readonly slot: 'opsRestore' | 'opsAccess' | 'opsRecert' | 'opsDeploy'; readonly flag: string; readonly engine: GovernedEngine<any>; readonly kinds: readonly RecommendationKind[]; /** recommendations of OTHER kinds this journey also takes (a policy access violation) */ readonly alsoAccepts?: (r: Recommendation) => boolean;
  readonly allowedOps: readonly string[]; readonly confirmAction: string; readonly statement: string; readonly proposeFields: readonly string[];
  /** true: the journey wants the item PRESENT after execution (restore); false: ABSENT (removal) */
  readonly wantPresent: boolean;
  /** extra payload fields the collect step accepts (default none) */
  readonly collectFields?: readonly string[];
  /** how a recommendation maps to its engine item (default: the same-site ADD/REMOVE glue limited to `allowedOps`) */
  readonly itemOf?: (r: Recommendation) => ItemOutcome;
  collect(call: EnterpriseCall, w: JourneyWiring<P>, ctx: WriteContext, p: Json): Promise<Fail | { readonly data: Json }>;
  /** Builds or loads the recommendation and the engine items of a proposal; refuses with an explicit failure. Nothing is stored or written here. */
  prepare(p: Json, ctx: WriteContext, w: JourneyWiring<P>, call: EnterpriseCall): Promise<Fail | Prepared>;
  /** Extra evidence required BEFORE a verification is recorded (recertification: a later complete observation). A failure here records nothing. */
  extraVerify?(rec: Recommendation, item: EngineItem, w: JourneyWiring<P>, call: EnterpriseCall): Promise<Fail | { readonly evidence: Json; readonly holds?: boolean }>;
}

export function lapseClassTable(prefix: string): Readonly<Record<string, LapseClass>> {
  return Object.freeze({ [`${prefix}Collect_v1`]: 'FREE_FLOOR', [`${prefix}Get_v1`]: 'EVIDENCE_ACCESS', [`${prefix}Propose_v1`]: 'NEW_PAID_WORK', [`${prefix}Approve_v1`]: 'CONTINUE_AUTHORISED_WORK', [`${prefix}Execute_v1`]: 'NEW_PAID_WORK',
    [`${prefix}Verify_v1`]: 'CONTINUE_AUTHORISED_WORK', [`${prefix}Monitor_v1`]: 'NEW_PAID_WORK', [`${prefix}Enable_v1`]: 'NEW_PAID_WORK', [`${prefix}Disable_v1`]: 'FREE_FLOOR', [`${prefix}Cancel_v1`]: 'FREE_FLOOR' });
}

export function buildJourneyModule<P extends PresencePort>(d: JourneyDriver<P>): EnterpriseResolverModule {
  const K = (v: string): string => `${d.prefix}${v}_v1`;
  const wiring = (call: EnterpriseCall): JourneyWiring<P> | undefined => (call.deps as unknown as Record<string, JourneyWiring<P> | undefined>)[d.slot];
  /** A recommendation is usable by THIS journey only when its kind is one the journey takes: another journey's recommendation (same engine or not) is refused at every step, so one journey's switch and approval cannot be bypassed through a sibling journey. */
  const loadRecOf = async (call: EnterpriseCall, id: string): Promise<{ rec: Recommendation } | Fail> => { const l = await loadRec(call, id); return 'rec' in l && !(d.kinds.includes(l.rec.proposal.kind) || d.alsoAccepts?.(l.rec) === true) ? { out: bad(call, 'RECOMMENDATION_KIND_MISMATCH') } : l; };
  const depsOf = (w: JourneyWiring<P>, call: EnterpriseCall) => ({
    store: w.store, port: w.port(), audit: { append: async (i: Parameters<NonNullable<EnterpriseCall['deps']['audit']>['append']>[0]) => { if (!call.deps.audit) throw new Error('AUDIT_UNAVAILABLE'); await call.deps.audit.append(i); } },
    nowMs: () => call.deps.clock.nowMs(), env: () => call.deps.flagEnv?.() ?? {}, killSwitchAllows: w.killSwitchAllows,
  });
  const run = (allowed: readonly string[], fn: (p: Json, ctx: WriteContext, w: JourneyWiring<P>, call: EnterpriseCall) => Promise<unknown>): EnterpriseHandler => async (request, call) => {
    const w = wiring(call); if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
    const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
    try { return await fn(p, ctx, w, call); } catch (e) { void e; return bad(call, 'JOURNEY_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }   // reported as a value: never "done"
  };
  /** the plan reference the engine gives the item this recommendation asks for (binds a plan to its recommendation) */
  const itemOf = (r: Recommendation): ItemOutcome => (d.itemOf ? d.itemOf(r) : itemOfRecommendation(r, d.allowedOps));
  const expectedRef = (r: Recommendation): string | null => { const o = itemOf(r); return itemOk(o) ? o.ref : null; };
  const refOk = (r: Recommendation, v: PlanView): boolean => { const e = expectedRef(r); return e !== null && v.items.length === 1 && v.items[0].ref === e; };
  const statusOf = async (w: JourneyWiring<P>, call: EnterpriseCall) => {
    const flagOn = writeFlagEnabled(call.deps.flagEnv?.() ?? {}, d.flag); const switchOn = flagOn ? await w.killSwitchAllows() : false;
    return { status: !flagOn ? 'DISABLED_BY_DEPLOYMENT' : !switchOn ? 'SWITCHED_OFF' : 'AVAILABLE', flagEnabled: flagOn, switchOn, effects: d.engine.spec.effects, effectsHash: d.engine.effectsHash, scopes: d.engine.spec.scopes, disclosure: d.engine.disclosure, caps: { perChange: 1, perDay: d.engine.spec.capPerDay }, statement: d.statement };
  };
  const switchHandler = (enable: boolean): EnterpriseHandler => run([], async (_p, _ctx, w, call) => { if (!writeFlagEnabled(call.deps.flagEnv?.() ?? {}, d.flag)) return bad(call, 'WRITE_DISABLED'); return ok(call, { switchOn: await w.setSwitch(enable) }); });

  const resolvers: Record<string, EnterpriseHandler> = {
    [K('Collect')]: run([...(d.collectFields ?? [])], async (p, ctx, w, call) => { const c = await d.collect(call, w, ctx, p); return 'out' in c ? c.out : ok(call, c.data); }),
    [K('Propose')]: run([...d.proposeFields, 'acknowledgeEffects'], async (p, ctx, w, call) => {
      const prep = await d.prepare(p, ctx, w, call); if ('out' in prep) return prep.out;
      const due = expireIfDue(prep.rec, nowUtc(call)); if (isFail(due)) return bad(call, due.code); if (due.changed) { await save(call, due.rec); return bad(call, 'RECOMMENDATION_EXPIRED'); }
      if (prep.rec.lifecycle.state !== 'PROPOSED') return bad(call, 'RECOMMENDATION_NOT_PROPOSED', [prep.rec.lifecycle.state]);
      const r = await d.engine.propose(depsOf(w, call), ctx, { items: prep.items, ...(prep.context === undefined ? {} : { context: prep.context }), acknowledgeEffects: str(p.acknowledgeEffects) }); if (r.ok !== true) return refusal(call, r as Refusal);
      const view = r.view; if (!refOk(prep.rec, view)) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH', [], { view, note: 'The plan exists (nothing was changed); cancel it.' });
      if (prep.isNew) { const e = await save(call, prep.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e], { view, note: 'The plan exists (nothing was changed); cancel it or re-propose.' }); }
      return ok(call, { view, recommendation: recSummary(prep.rec), created: r.created, ...(prep.extra ?? {}) });
    }),
    [K('Approve')]: run(['changeId', 'planHash', 'recId'], async (p, ctx, w, call) => {
      const deps = depsOf(w, call); const l = await loadRecOf(call, str(p.recId)); if ('out' in l) return l.out;
      const g = await d.engine.get(deps, ctx, { changeId: str(p.changeId) }); if (g.ok !== true) return refusal(call, g as Refusal);
      if (!refOk(l.rec, g.view)) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH');
      const ap = approve(l.rec, ctx.actor, nowUtc(call)); if (isFail(ap)) return bad(call, ap.code, [ap.detail.slice(0, 80)]);   // control-engine separation + expiry
      const a = await d.engine.approve(deps, ctx, { changeId: str(p.changeId), planHash: str(p.planHash) }); if (a.ok !== true) return refusal(call, a as Refusal);
      const e = await save(call, ap.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e], { view: a.view });
      return ok(call, { view: a.view, recommendation: recSummary(ap.rec) });
    }),
    [K('Execute')]: run(['changeId', 'recId', 'mode', 'confirm'], async (p, ctx, w, call) => {
      const deps = depsOf(w, call); const mode = p.mode === 'EXECUTE' ? 'EXECUTE' : p.mode === undefined || p.mode === 'DRY_RUN' ? 'DRY_RUN' : null; if (!mode) return bad(call, 'MODE_INVALID');
      const l = await loadRecOf(call, str(p.recId)); if ('out' in l) return l.out;
      if (mode === 'DRY_RUN') { const x = await d.engine.execute(deps, ctx, { changeId: str(p.changeId) }); return x.ok === true ? ok(call, { ...x, recommendation: recSummary(l.rec) }) : refusal(call, x as Refusal); }
      if (l.rec.lifecycle.state !== 'APPROVED') return bad(call, 'RECOMMENDATION_NOT_APPROVED', [l.rec.lifecycle.state]);
      const cf = plain(p.confirm); if (!cf) return bad(call, 'CONFIRMATION_MISSING');
      const ho = handoffOf(l.rec, nowUtc(call)); if (isFail(ho)) return bad(call, ho.code, [ho.detail.slice(0, 80)]);
      const pre = await d.engine.get(deps, ctx, { changeId: str(p.changeId) }); if (pre.ok !== true) return refusal(call, pre as Refusal); if (!refOk(l.rec, pre.view)) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH');   // checked BEFORE any write
      const r = await d.engine.execute(deps, ctx, { changeId: str(p.changeId), mode: 'EXECUTE', confirm: { planHash: str(cf.planHash), effectsHash: str(cf.effectsHash), actions: Array.isArray(cf.actions) ? (cf.actions as unknown[]).map(String) : [], itemCount: Number(cf.itemCount), refs: Array.isArray(cf.refs) ? (cf.refs as unknown[]).map(String) : [] } });
      if (r.ok !== true) return refusal(call, r as Refusal);   // refused before any write: the recommendation stays APPROVED
      const view = (r as { view: PlanView }).view;
      if (!['COMPLETED', 'PARTIAL', 'FAILED', 'STOPPED'].includes(view.state)) return ok(call, { ...r, recommendation: recSummary(l.rec), statement: `The run is ${view.state}; nothing was recorded as executed. Run it again to resume.` });
      const h = markHandedOff(l.rec, nowUtc(call)); if (isFail(h)) return bad(call, h.code, [], { view });
      const ex = recordExecution(h.rec, { proposalHash: l.rec.proposalHash, outcome: view.state === 'COMPLETED' ? 'APPLIED' : view.state === 'PARTIAL' ? 'PARTIAL' : 'FAILED', receiptRef: view.changeId, executedAtUtc: nowUtc(call) }, nowUtc(call)); if (isFail(ex)) return bad(call, ex.code, [], { view });
      const e1 = await save(call, h.rec); const e2 = e1 ? null : await save(call, ex.rec); if (e1 || e2) return bad(call, 'RECOMMENDATION_NOT_STORED', [String(e1 ?? e2)], { view });
      return ok(call, { ...r, recommendation: recSummary(ex.rec), statement: 'Executed, NOT yet verified. Run the independent verification to learn whether the platform now shows the change.' });
    }),
    // VERIFY + PROVE: an independent fresh read after execution (and, where the driver requires it, a later complete observation). A successful write call is never proof.
    [K('Verify')]: run(['recId', 'changeId'], async (p, ctx, w, call) => {
      const deps = depsOf(w, call); const l = await loadRecOf(call, str(p.recId)); if ('out' in l) return l.out;
      const g = await d.engine.get(deps, ctx, { changeId: str(p.changeId) }); if (g.ok !== true) return refusal(call, g as Refusal);
      if (!refOk(l.rec, g.view)) return bad(call, 'RECOMMENDATION_PLAN_MISMATCH');
      const io = itemOf(l.rec); if (!itemOk(io)) return bad(call, io.code);
      const rb = await readPresence(deps.port as P, io.readItem ?? io.engineItem); if (rb.status !== 'OK') return bad(call, 'READ_BACK_UNAVAILABLE', [rb.status], { note: 'Nothing was verified. Try again.' });
      let extra: Json = {}; let extraHolds = true; if (d.extraVerify && l.rec.lifecycle.state === 'EXECUTED_UNVERIFIED') { const x = await d.extraVerify(l.rec, io.readItem ?? io.engineItem, w, call); if ('out' in x) return x.out; extra = x.evidence; extraHolds = x.holds !== false; }
      const v = recordVerification(l.rec, { observedEvidenceHash: rb.value.evidenceHash, observedAtUtc: nowUtc(call), independent: true, conditionHolds: rb.value.present === d.wantPresent && extraHolds }, nowUtc(call)); if (isFail(v)) return bad(call, v.code, [v.detail.slice(0, 80)]);
      let rec = v.rec; const errs: (string | null)[] = [await save(call, rec)];
      if (rec.lifecycle.state === 'VERIFIED') { const pr = recordProof(rec, g.view.changeId, nowUtc(call)); if (!isFail(pr)) { rec = pr.rec; errs.push(await save(call, rec)); } }
      if (errs.some((x) => x)) return bad(call, 'RECOMMENDATION_NOT_STORED', errs.filter((x): x is string => !!x));
      return ok(call, { recommendation: recSummary(rec), evidence: { ref: io.ref, observedPresent: rb.value.present, readBackHash: rb.value.evidenceHash, planHash: g.view.planHash, changeId: g.view.changeId, auditChainRef: g.view.changeId, rollback: g.view.rollback, ...extra }, verified: rec.lifecycle.state === 'PROVEN',
        statement: rec.lifecycle.state === 'PROVEN' ? 'Verified by a separate read. The reversal is described, never automated, and is not a universal rollback.' : 'NOT verified: the platform does not show the expected state, or the execution was not fully applied. This is not counted.' });
    }),
    // MONITOR: recurrence. A later read; the condition no longer holding regresses the record.
    [K('Monitor')]: run(['recId'], async (p, _ctx, w, call) => {
      const l = await loadRecOf(call, str(p.recId)); if ('out' in l) return l.out; const io = itemOf(l.rec); if (!itemOk(io)) return bad(call, io.code);
      const rb = await readPresence(w.port(), io.readItem ?? io.engineItem); if (rb.status !== 'OK') return bad(call, 'READ_BACK_UNAVAILABLE', [rb.status]);
      const holds = rb.value.present === d.wantPresent;
      const m = recordMonitoring(l.rec, { conditionStillHolds: holds, observedAtUtc: nowUtc(call) }, nowUtc(call)); if (isFail(m)) return bad(call, m.code, [m.detail.slice(0, 80)]);
      const e = await save(call, m.rec); if (e) return bad(call, 'RECOMMENDATION_NOT_STORED', [e]);
      return ok(call, { recommendation: recSummary(m.rec), recurrence: { ref: io.ref, conditionStillHolds: holds, status: holds ? 'HOLDS' : 'REGRESSED', observedPresent: rb.value.present }, statement: holds ? 'The change still holds.' : 'The change no longer holds: the record is regressed and no longer counts. Nothing was changed automatically.' });
    }),
    [K('Cancel')]: run(['changeId', 'recId'], async (p, ctx, w, call) => {
      const r = await d.engine.cancel(depsOf(w, call), ctx, { changeId: str(p.changeId) }); if (r.ok !== true) return refusal(call, r as Refusal);
      let recOut: unknown = null; if (p.recId !== undefined) { const l = await loadRecOf(call, str(p.recId)); if ('rec' in l && l.rec.lifecycle.state === 'PROPOSED') { const rj = reject(l.rec, ctx.actor, nowUtc(call), 'CANCELLED_BY_ADMIN'); if (!isFail(rj)) { await save(call, rj.rec); recOut = recSummary(rj.rec); } } }
      return ok(call, { view: r.view, recommendation: recOut });
    }),
    [K('Get')]: async (request, call) => {
      const w = wiring(call); if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
      const p = payloadOf(request); if (Object.keys(p).some((k) => k !== 'changeId' && k !== 'recId')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
      if (p.changeId === undefined && p.recId === undefined) {
        const ls = await listRecommendations(call.deps.kv); const mine = ls.recommendations.filter((r) => d.kinds.includes(r.proposal.kind) || d.alsoAccepts?.(r) === true);
        return ok(call, { ...(await statusOf(w, call)), recommendations: mine.map(recSummary), summary: summarise(mine), invalidRecords: ls.invalid.length, truncated: ls.truncated });
      }
      return run(['changeId', 'recId'], async (q, ctx, w2, c) => {
        const out: Json = {}; if (q.recId !== undefined) { const l = await loadRecOf(c, str(q.recId)); if ('out' in l) return l.out; out.recommendation = recSummary(l.rec); }
        if (q.changeId !== undefined) { const g = await d.engine.get(depsOf(w2, c), ctx, { changeId: str(q.changeId) }); if (g.ok !== true) return refusal(c, g as Refusal); out.view = g.view; }
        return ok(c, out);
      })(request, call);
    },
    [K('Enable')]: switchHandler(true), [K('Disable')]: switchHandler(false),
  };
  return {
    name: d.name, resolvers,
    separation: {
      [K('Approve')]: async ({ request, actor, deps }) => {
        const id = payloadOf(request).changeId; const w = (deps as unknown as Record<string, JourneyWiring<P> | undefined>)[d.slot]; if (!w || typeof id !== 'string' || !CHANGE_ID.test(id)) return 'UNKNOWN';
        let proposer: Awaited<ReturnType<typeof w.proposerOf>>; try { proposer = await w.proposerOf(id); } catch (e) { void e; return 'UNKNOWN'; }
        if (!proposer || proposer.kind !== 'PSEUDONYM' || actor.kind !== 'PSEUDONYM') return 'UNKNOWN';
        return isSameActor(actor, proposer as never) ? 'SAME_ACTOR' : 'DIFFERENT_ACTOR';
      },
    },
    classification: {
      [K('Collect')]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, [K('Get')]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      [K('Propose')]: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' }, [K('Approve')]: { class: 'ADMIN_LICENSED', capability: 'APPROVE' }, [K('Execute')]: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
      [K('Verify')]: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' }, [K('Monitor')]: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' }, [K('Enable')]: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
      [K('Disable')]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, [K('Cancel')]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    },
  };
}
