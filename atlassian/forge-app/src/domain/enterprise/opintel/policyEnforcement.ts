/**
 * Automated policy enforcement (R77 item 14). PURE: no clock, no storage, no platform call, no write port.
 *
 * ENFORCEMENT HERE MEANS DETECT + PROPOSE + GOVERNED EXECUTION. Nothing in this module (or in the pump step that calls it) changes the configuration. A violation becomes a typed
 * control-engine recommendation (kind POLICY_VIOLATION); the SAME journey path takes it from there (propose -> second-person approve -> governed execute -> independent verify -> monitor).
 *
 * Reuse (no second engine):
 *   - the administrator's policy is an immutable, hashed `PolicyVersion` (policyVersion.ts: createPolicyVersion / validatePolicyVersion, version chain, content hash);
 *   - access rules (no public / "anyone" grants) are the EXISTING risk rules (`assessRisks` over the committed-run descriptor): their NOT_EVALUATED semantics are kept as they are;
 *   - inventory rules read the stored inventory snapshot through the existing `fieldCandidates` / `diffInventory`.
 * COMPLETE-OR-UNKNOWN: a rule whose data is not complete is NOT_EVALUATED with its reason, never PASS, and never a violation. Coverage limits travel with every result.
 * MODES (per rule, hashed with the policy): EVALUATION_ONLY reports violations and creates no recommendation; ENFORCE_WITH_APPROVAL also raises recommendations (still proposals only).
 * EXCEPTIONS: per rule (and optionally per subject), with an expiry and a SECOND person's approval bound to the request hash; an expired or unapproved exception excuses nothing.
 */
import { canonicalJson, parseUtcIso, sha256Hex, type Validation } from '../canonical';
import { containsDirectIdentifier, isSameActor, type ActorRef } from '../actorRef';
import { createPolicyVersion, type PolicyVersion } from '../policyVersion';
import { diffInventory, fieldCandidates, type LoadedInventory } from '../inventory/inventory';
import { createRiskPolicy, assessRisks, assessmentOf, type RiskAssessment } from '../policy/riskRules';
import type { CommittedEvidenceDescriptor } from '../drift/comparableSubset';
import { computeDrift } from '../drift/driftEngine';
import { SEAL_SCHEMA, redactActor, sealOf, type ErasureSeal, type Json } from '../identitySeal';
import { ERASED_ACTOR_REF } from '../roleAssignments';

export const PE_POLICY_ID = 'enforce-main';
export const PE_RULE_VERSION = 1 as const;
export const PE_MODES = ['EVALUATION_ONLY', 'ENFORCE_WITH_APPROVAL'] as const;
export type PeMode = typeof PE_MODES[number];
/** Sorted: policy versions keep their rules sorted by id. */
export const PE_RULE_IDS = ['PE_BASELINE_DRIFT', 'PE_FIELD_HYGIENE', 'PE_NO_PUBLIC_GRANTS', 'PE_STALE_FIELD'] as const;
export type PeRuleId = typeof PE_RULE_IDS[number];
export const MAX_VIOLATIONS_PER_RULE = 25;
export const MAX_VIOLATIONS_RECORDED = 60;
export const MAX_EXCEPTION_DAYS = 90;
const DAY = 86_400_000;
export const EXCEPTION_REASONS = ['BUSINESS_NEED', 'MIGRATION_IN_PROGRESS', 'ACCEPTED_RISK', 'OTHER'] as const;
export type ExceptionReason = typeof EXCEPTION_REASONS[number];
const HEX64 = /^[0-9a-f]{64}$/;
const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;
const SUBJECT = /^[A-Za-z0-9_.:\- ]{1,100}$/;

export const PE_STATEMENT = 'Policy evaluation reads the stored inventory and stored access evidence only. A violation is an identification: nothing was changed, nothing is approved, and nothing counts as remediation until an independent read-back verified it. "Unowned" means observed on no screen (the platform has no field owner); a rule whose data was not complete is NOT EVALUATED, never passed.';

export interface PeRuleInput { readonly ruleId: PeRuleId; readonly mode: PeMode; readonly parameters?: { readonly [k: string]: unknown } }
const int = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** Parameters of one rule (the mode is part of them, so a mode change is a new, hashed policy version). Unknown keys are refused. */
export function checkRuleParameters(r: PeRuleInput): string[] {
  const p = (r.parameters ?? {}) as { [k: string]: unknown }; const errs: string[] = []; const keys = Object.keys(p);
  const allowed: string[] = r.ruleId === 'PE_FIELD_HYGIENE' ? ['maxDuplicateGroups', 'maxNoScreenFields'] : r.ruleId === 'PE_STALE_FIELD' ? ['staleDays'] : r.ruleId === 'PE_BASELINE_DRIFT' ? ['baselineContentHash', 'baselineRunId', 'baselineSubsetHash'] : [];
  if (!(PE_RULE_IDS as readonly string[]).includes(r.ruleId)) return ['RULE_UNKNOWN'];
  if (!(PE_MODES as readonly string[]).includes(r.mode)) errs.push('MODE_INVALID');
  if (keys.some((k) => !allowed.includes(k))) errs.push('PARAMETER_UNKNOWN');
  if (r.ruleId === 'PE_FIELD_HYGIENE') { if (!int(p.maxDuplicateGroups, 0, 1000)) errs.push('MAX_DUPLICATE_GROUPS_INVALID'); if (!int(p.maxNoScreenFields, 0, 1000)) errs.push('MAX_NO_SCREEN_FIELDS_INVALID'); }
  if (r.ruleId === 'PE_STALE_FIELD' && !int(p.staleDays, 30, 3650)) errs.push('STALE_DAYS_INVALID');
  if (r.ruleId === 'PE_BASELINE_DRIFT') {
    // D07 (additive): EXACTLY ONE designation. The existing inventory baseline (baselineContentHash) is unchanged; the grant baseline names one committed run (baselineRunId) bound to the digest of its comparable subset (baselineSubsetHash, set by the server at designation).
    const hasHash = p.baselineContentHash !== undefined, hasRun = p.baselineRunId !== undefined || p.baselineSubsetHash !== undefined;
    if (hasHash && hasRun) errs.push('BASELINE_DESIGNATION_AMBIGUOUS');
    else if (hasRun) { if (!(typeof p.baselineRunId === 'string' && RUN_ID.test(p.baselineRunId))) errs.push('BASELINE_RUN_ID_INVALID'); if (!(typeof p.baselineSubsetHash === 'string' && HEX64.test(p.baselineSubsetHash))) errs.push('BASELINE_SUBSET_HASH_INVALID'); }
    else if (!(typeof p.baselineContentHash === 'string' && HEX64.test(p.baselineContentHash))) errs.push('BASELINE_HASH_INVALID');
  }
  return errs;
}

/** Builds version N+1 of the enforcement policy (immutable, hash-linked to N). Refuses an empty rule set, duplicates, bad parameters and a no-op revision. */
export function buildEnforcementPolicy(rules: readonly PeRuleInput[], createdAtUtc: string, previous: PolicyVersion | null): Validation<PolicyVersion> {
  if (!Array.isArray(rules) || rules.length === 0 || rules.length > PE_RULE_IDS.length) return { ok: false, errors: ['RULES_INVALID'] } as never;
  const errs = rules.flatMap((r) => (r && typeof r === 'object' ? checkRuleParameters(r).map((e) => `${r.ruleId}:${e}`) : ['RULE_INVALID']));
  if (new Set(rules.map((r) => r.ruleId)).size !== rules.length) errs.push('DUPLICATE_RULE');
  if (errs.length > 0) return { ok: false, errors: errs } as never;
  return createPolicyVersion({ policyId: PE_POLICY_ID, createdAtUtc, rules: rules.map((r) => ({ ruleId: r.ruleId, ruleVersion: PE_RULE_VERSION, parameters: { ...(r.parameters ?? {}), mode: r.mode } as { [k: string]: unknown } })) }, previous);
}
export const modeOf = (rule: PolicyVersion['rules'][number]): PeMode => ((rule.parameters as { mode?: unknown }).mode === 'ENFORCE_WITH_APPROVAL' ? 'ENFORCE_WITH_APPROVAL' : 'EVALUATION_ONLY');

// ---- exceptions -----------------------------------------------------------------------------------------------------------------------------------
export interface PeException {
  readonly schema: 'ft.pe.exception@1'; readonly excId: string; readonly ruleId: PeRuleId; readonly subjectId: string; readonly reason: ExceptionReason;
  readonly requestedBy: ActorRef; readonly requestedAtUtc: string; readonly expiresAtUtc: string; readonly requestHash: string;
}
export interface PeExceptionApproval { readonly schema: 'ft.pe.exception-approval@1'; readonly excId: string; readonly requestHash: string; readonly approvedBy: ActorRef; readonly approvedAtUtc: string }
const bodyOf = (e: Omit<PeException, 'requestHash' | 'excId'>) => ({ schema: e.schema, ruleId: e.ruleId, subjectId: e.subjectId, reason: e.reason, requestedBy: e.requestedBy, requestedAtUtc: e.requestedAtUtc, expiresAtUtc: e.expiresAtUtc });
export const exceptionHashOf = (e: Omit<PeException, 'requestHash' | 'excId'>): string => sha256Hex(canonicalJson(bodyOf(e)));

export function buildException(i: { ruleId: string; subjectId: string; reason: string; requestedBy: ActorRef; nowUtc: string; expiresAtUtc: string }): { ok: true; exception: PeException } | { ok: false; code: string } {
  if (!(PE_RULE_IDS as readonly string[]).includes(i.ruleId)) return { ok: false, code: 'RULE_UNKNOWN' };
  if (typeof i.subjectId !== 'string' || (i.subjectId !== '*' && !SUBJECT.test(i.subjectId)) || containsDirectIdentifier(i.subjectId)) return { ok: false, code: 'SUBJECT_INVALID' };
  if (!(EXCEPTION_REASONS as readonly string[]).includes(i.reason)) return { ok: false, code: 'REASON_INVALID' };
  if (i.requestedBy.kind !== 'PSEUDONYM') return { ok: false, code: 'REQUESTER_NOT_A_PERSON' };
  const now = parseUtcIso(i.nowUtc), exp = parseUtcIso(i.expiresAtUtc);
  if (now === null || exp === null) return { ok: false, code: 'TIME_INVALID' };
  if (exp <= now) return { ok: false, code: 'EXPIRY_NOT_IN_THE_FUTURE' };
  if (exp - now > MAX_EXCEPTION_DAYS * DAY) return { ok: false, code: 'EXPIRY_TOO_FAR' };
  const body = { schema: 'ft.pe.exception@1' as const, ruleId: i.ruleId as PeRuleId, subjectId: i.subjectId, reason: i.reason as ExceptionReason, requestedBy: i.requestedBy, requestedAtUtc: new Date(now).toISOString(), expiresAtUtc: new Date(exp).toISOString() };
  const requestHash = exceptionHashOf(body);
  return { ok: true, exception: { ...body, excId: `pex_${requestHash.slice(0, 32)}`, requestHash } };
}
const isErased = (a: ActorRef | null | undefined): boolean => !!a && a.kind === 'PSEUDONYM' && a.ref === ERASED_ACTOR_REF;
/** A sealed (person-erased) exception: requestedBy is the erased pseudonym, the ORIGINAL request hash (the id other records bind to) is retained, and the seal holds the hash of the redacted content. */
const sealedHolds = (e: PeException): boolean => { const seal = sealOf(e); return seal !== null && isErased(e.requestedBy) && seal.originalHash === e.requestHash && seal.redactedSha256 === exceptionHashOf(e); };
export const verifyException = (e: PeException): boolean => !!e && e.schema === 'ft.pe.exception@1' && /^pex_[0-9a-f]{32}$/.test(e.excId) && e.excId === `pex_${e.requestHash.slice(0, 32)}` && (sealOf(e) !== null ? sealedHolds(e) : (e as { erasure?: unknown }).erasure === undefined && e.requestHash === exceptionHashOf(e));
/** Person erasure (sealed redaction, domain/enterprise/identitySeal.ts). null ref = every person. requestedBy is INSIDE the request hash: the original hash is retained and a seal over the redacted content is added. */
export function redactPolicyException(rec: Json, ref: string | null): { value: Json; changed: number } {
  const r = redactActor(rec.requestedBy, ref); if (r.changed === 0) return { value: rec, changed: 0 };
  const { erasure, ...rest } = rec; void erasure; const redacted = { ...rest, requestedBy: r.value } as Json;
  const seal: ErasureSeal = { schema: SEAL_SCHEMA, originalHash: String(rec.requestHash), redactedSha256: exceptionHashOf(redacted as never) };
  return { value: { ...redacted, erasure: seal }, changed: 1 };
}
/** approvedBy sits OUTSIDE every hash (the approval binds excId and requestHash only): replaced in place, nothing else changes. */
export function redactPolicyApproval(rec: Json, ref: string | null): { value: Json; changed: number } { const r = redactActor(rec.approvedBy, ref); return r.changed === 0 ? { value: rec, changed: 0 } : { value: { ...rec, approvedBy: r.value }, changed: 1 }; }
/** definedBy sits OUTSIDE the policy content hash: replaced in place. */
export function redactPolicyDefinition(rec: Json, ref: string | null): { value: Json; changed: number } { const r = redactActor(rec.definedBy, ref); return r.changed === 0 ? { value: rec, changed: 0 } : { value: { ...rec, definedBy: r.value }, changed: 1 }; }
/** promotedBy of the violation -> journey link: replaced in place. */
export function redactPolicyLink(rec: Json, ref: string | null): { value: Json; changed: number } { const r = redactActor(rec.promotedBy, ref); return r.changed === 0 ? { value: rec, changed: 0 } : { value: { ...rec, promotedBy: r.value }, changed: 1 }; }
/** Approval by a DIFFERENT person than the requester, before the expiry, bound to the request hash. */
export function buildApproval(e: PeException, approver: ActorRef, nowUtc: string): { ok: true; approval: PeExceptionApproval } | { ok: false; code: string } {
  if (!verifyException(e)) return { ok: false, code: 'EXCEPTION_TAMPERED' };
  if (approver.kind !== 'PSEUDONYM') return { ok: false, code: 'APPROVER_NOT_A_PERSON' };
  if (isSameActor(approver, e.requestedBy)) return { ok: false, code: 'SELF_APPROVAL_REFUSED' };
  const now = parseUtcIso(nowUtc), exp = parseUtcIso(e.expiresAtUtc);
  if (now === null || exp === null) return { ok: false, code: 'TIME_INVALID' };
  if (now >= exp) return { ok: false, code: 'EXCEPTION_EXPIRED' };
  return { ok: true, approval: { schema: 'ft.pe.exception-approval@1', excId: e.excId, requestHash: e.requestHash, approvedBy: approver, approvedAtUtc: new Date(now).toISOString() } };
}
export type ExceptionState = 'PENDING_APPROVAL' | 'ACTIVE' | 'EXPIRED' | 'INVALID';
export function exceptionState(e: PeException, a: PeExceptionApproval | null, nowMs: number): ExceptionState {
  if (!verifyException(e)) return 'INVALID';
  const exp = parseUtcIso(e.expiresAtUtc); if (exp === null) return 'INVALID';
  if (a === null) return nowMs >= exp ? 'EXPIRED' : 'PENDING_APPROVAL';
  const at = parseUtcIso(a.approvedAtUtc);
  if (a.schema !== 'ft.pe.exception-approval@1' || a.excId !== e.excId || a.requestHash !== e.requestHash || a.approvedBy.kind !== 'PSEUDONYM' || (!isErased(a.approvedBy) && !isErased(e.requestedBy) && isSameActor(a.approvedBy, e.requestedBy)) || at === null || at >= exp) return 'INVALID';
  return nowMs >= exp ? 'EXPIRED' : 'ACTIVE';
}
export const exceptionCovers = (e: PeException, ruleId: string, subjectId: string): boolean => e.ruleId === ruleId && (e.subjectId === '*' || e.subjectId === subjectId);

// ---- evaluation -----------------------------------------------------------------------------------------------------------------------------------
export type Remediation = 'CLEAN_UP' | 'REVIEW_FIELD' | 'REVERT_TO_BASELINE' | 'NARROW_ACCESS';
/** The exact permission holder an access violation concerns, read from the stored evidence. Only a group, project role or named application role can be removed by the governed access lane; "anyone" and any-logged-in cannot. */
export interface AccessHolder { readonly schemeId: string; readonly permission: string; readonly holderType: string; readonly holderParameter: string; /** impact from the stored evidence of the same run: projects read that use this scheme (the rest are unknown) */ readonly projectsOnScheme?: number; readonly projectsRead?: number }
export interface Violation {
  readonly ruleId: PeRuleId; readonly section: string; readonly subjectId: string; readonly subjectName: string | null; readonly detail: string;
  /** The kind of remediation the administrator would plan. Only CLEAN_UP has a governed execution lane (trash a custom field); the others are review-only items. */
  readonly remediation: Remediation; readonly executable: boolean; readonly fieldType: string | null;
  /** Access violations only (PE_NO_PUBLIC_GRANTS): the holder, so the access journey can be asked for ONE exact removal, or refused with the reason. */
  readonly accessHolder?: AccessHolder;
}
export type RuleOutcome = 'PASS' | 'FAIL' | 'NOT_EVALUATED';
export interface RuleReport { readonly ruleId: PeRuleId; readonly mode: PeMode; readonly outcome: RuleOutcome; readonly reason: string | null; readonly violations: readonly Violation[]; readonly violationTotal: number; readonly coverageLimits: readonly string[] }
export interface EvaluationInput {
  readonly policy: PolicyVersion; readonly current: LoadedInventory; readonly baseline: LoadedInventory | null | 'NOT_FOUND'; readonly access: CommittedEvidenceDescriptor | null; readonly nowMs: number;
  /** D07: the designated baseline run's stored access descriptor (only when the rule designates baselineRunId). 'NOT_FOUND' = the run is gone, unreadable, from another installation or its digest no longer matches the designated one. */
  readonly baselineAccess?: CommittedEvidenceDescriptor | 'NOT_FOUND' | null;
}
const sortV = (a: Violation, b: Violation): number => (a.subjectId < b.subjectId ? -1 : a.subjectId > b.subjectId ? 1 : 0);
const cap = (vs: Violation[]): { violations: Violation[]; total: number } => ({ violations: vs.sort(sortV).slice(0, MAX_VIOLATIONS_PER_RULE), total: vs.length });
const fieldsComplete = (c: LoadedInventory): string | null => (c.payload.fields.state !== 'COMPLETE' ? `FIELDS_${c.payload.fields.state}` : c.fields === null || c.listsState !== 'LOADED' ? `FIELD_LIST_${c.listsState}` : null);
const notEval = (ruleId: PeRuleId, mode: PeMode, reason: string, limits: string[] = []): RuleReport => ({ ruleId, mode, outcome: 'NOT_EVALUATED', reason, violations: [], violationTotal: 0, coverageLimits: limits });
const finish = (ruleId: PeRuleId, mode: PeMode, vs: Violation[], limits: string[]): RuleReport => { const c = cap(vs); return { ruleId, mode, outcome: c.total > 0 ? 'FAIL' : 'PASS', reason: null, violations: c.violations, violationTotal: c.total, coverageLimits: limits }; };

function fieldHygiene(i: EvaluationInput, params: { [k: string]: unknown }, mode: PeMode): RuleReport {
  const bad = fieldsComplete(i.current); if (bad) return notEval('PE_FIELD_HYGIENE', mode, bad);
  const fields = i.current.fields ?? []; const c = fieldCandidates(fields, i.nowMs);
  const maxDup = Number(params.maxDuplicateGroups), maxNone = Number(params.maxNoScreenFields);
  const limits = [`${c.usageUnknown} custom field(s) have no screen count and cannot be judged`, 'No screen is observed; saved filters, automation, boards, apps and issue data are not read, so a field on no screen is a lead, not proof it is unused.'];
  const vs: Violation[] = [];
  if (c.duplicateNameCandidates.length > maxDup) for (const g of c.duplicateNameCandidates) vs.push({ ruleId: 'PE_FIELD_HYGIENE', section: 'custom_field', subjectId: g.fieldIds[0], subjectName: g.name, detail: `${g.fieldIds.length} custom fields share the name and type of this field (group limit ${maxDup} exceeded)`, remediation: 'REVIEW_FIELD', executable: false, fieldType: null });
  if (c.noScreenCandidates.length > maxNone) for (const n of c.noScreenCandidates) vs.push({ ruleId: 'PE_FIELD_HYGIENE', section: 'custom_field', subjectId: n.id, subjectName: n.name, detail: `observed on no screen (limit ${maxNone} exceeded)`, remediation: 'CLEAN_UP', executable: true, fieldType: fields.find((f) => f.i === n.id)?.t ?? null });
  return finish('PE_FIELD_HYGIENE', mode, vs, limits);
}
function staleField(i: EvaluationInput, params: { [k: string]: unknown }, mode: PeMode): RuleReport {
  const bad = fieldsComplete(i.current); if (bad) return notEval('PE_STALE_FIELD', mode, bad);
  const days = Number(params.staleDays); const custom = (i.current.fields ?? []).filter((f) => f.c && !f.r);
  const noInfo = custom.filter((f) => f.u !== 'TRACKED' || f.d === null).length; const vs: Violation[] = [];
  for (const f of custom) {
    if (f.u !== 'TRACKED' || f.d === null) continue; const t = Date.parse(f.d); if (!Number.isFinite(t) || i.nowMs - t <= days * DAY) continue;
    const onNone = f.s === 0 && !f.r;
    vs.push({ ruleId: 'PE_STALE_FIELD', section: 'custom_field', subjectId: f.i, subjectName: f.n, detail: `last used ${f.d} (more than ${days} days ago)${onNone ? ' and on no screen' : ''}`, remediation: onNone ? 'CLEAN_UP' : 'REVIEW_FIELD', executable: onNone, fieldType: f.t });
  }
  return finish('PE_STALE_FIELD', mode, vs, [`${noInfo} custom field(s) have no recorded last use and cannot be judged stale`, 'Last use is an estimate reported by the platform; a stale field may still be referenced by filters, automation or apps (not read).']);
}
function grantBaselineDrift(i: EvaluationInput, params: { [k: string]: unknown }, mode: PeMode): RuleReport {
  const R = 'PE_BASELINE_DRIFT' as const;
  if (i.baselineAccess === undefined || i.baselineAccess === null || i.baselineAccess === 'NOT_FOUND') return notEval(R, mode, 'BASELINE_RUN_NOT_AVAILABLE');
  if (i.access === null) return notEval(R, mode, 'NO_STORED_ACCESS_EVIDENCE');
  if (i.baselineAccess.subsetHash !== params.baselineSubsetHash) return notEval(R, mode, 'BASELINE_DIGEST_MISMATCH');   // the designated baseline is immutable: any other content is refused, never compared
  const d = computeDrift(i.baselineAccess, i.access);
  if (d.status !== 'COMPARED') return notEval(R, mode, 'BASELINE_NOT_COMPARABLE', d.notices.slice(0, 10).map((n) => `${n.category}:${n.code}${n.dataset ? `:${n.dataset}` : ''}`));
  const vs: Violation[] = d.items.map((x) => ({ ruleId: R, section: 'permission_grants', subjectId: x.id, subjectName: null, detail: `${x.entity} ${x.change}${x.permission ? ` (${x.permission})` : ''}${x.projectId ? ` on project ${x.projectId}` : ''} differs from the designated baseline run`, remediation: 'REVERT_TO_BASELINE' as const, executable: false, fieldType: null }));
  const limits = [...d.limitations, ...(d.itemsTruncated ? [`${d.omittedItems} further difference(s) were omitted by the drift engine's item cap`] : []), 'Compares stored project and permission-grant evidence of two committed runs with the existing drift engine; nothing is changed, and a difference is an identification, not proof of who changed it or when.'];
  return finish(R, mode, vs, limits);
}
function baselineDrift(i: EvaluationInput, params: { [k: string]: unknown }, mode: PeMode): RuleReport {
  if (typeof params.baselineRunId === 'string') return grantBaselineDrift(i, params, mode);
  if (i.baseline === 'NOT_FOUND' || i.baseline === null) return notEval('PE_BASELINE_DRIFT', mode, 'BASELINE_SNAPSHOT_NOT_AVAILABLE');
  const d = diffInventory(i.baseline, i.current); const vs: Violation[] = []; const limits: string[] = []; let compared = 0;
  const secs = [['fields', d.fields], ['schemes', d.schemes], ['groupCatalogue', d.groupCatalogue], ['issueTypes', d.issueTypes]] as const;
  for (const [sec, s] of secs) {
    if (s.status !== 'COMPARED') { limits.push(`${sec}: ${s.reason}`); continue; } compared++;
    for (const x of s.added) vs.push({ ruleId: 'PE_BASELINE_DRIFT', section: sec, subjectId: x.id, subjectName: x.name, detail: `${sec} entry added since the designated baseline`, remediation: 'REVERT_TO_BASELINE', executable: false, fieldType: null });
    for (const x of s.removed) vs.push({ ruleId: 'PE_BASELINE_DRIFT', section: sec, subjectId: x.id, subjectName: x.name, detail: `${sec} entry present in the baseline is absent now`, remediation: 'REVERT_TO_BASELINE', executable: false, fieldType: null });
    for (const x of s.changed) vs.push({ ruleId: 'PE_BASELINE_DRIFT', section: sec, subjectId: x.id, subjectName: null, detail: `${sec} entry differs from the baseline in: ${x.changes.join(', ') || 'unspecified attribute'}`, remediation: 'REVERT_TO_BASELINE', executable: false, fieldType: null });
  }
  if (compared === 0) return notEval('PE_BASELINE_DRIFT', mode, 'NO_SECTION_COMPARABLE', limits);
  if (vs.length === 0 && limits.length > 0) return notEval('PE_BASELINE_DRIFT', mode, 'SECTIONS_NOT_COMPARABLE', limits);
  void params; return finish('PE_BASELINE_DRIFT', mode, vs, [...limits, 'Permission-scheme GRANTS are not part of the stored inventory (only scheme names and project counts), so this compares the inventory baseline, not who may do what.']);
}
/** The holder a public-grant finding concerns, from the stored comparable subset of the same run (no second read). Absent when the project's scheme is unknown. */
function holderOf(a: CommittedEvidenceDescriptor, ruleId: string, projectId: string): { accessHolder?: AccessHolder } {
  const proj = a.subset.projects.find((p) => p.projectId === projectId); const acc = a.subset.projectAccess.find((p) => p.projectId === projectId);
  if (!proj || proj.schemeId === null || !acc) return {};
  const admin = ruleId === 'OPEN_PROJECT_ADMINISTRATION'; const facts = admin ? acc.administer : acc.browse; const anyone = ruleId === 'PUBLIC_PROJECT_ACCESS' || (admin && facts.anyone);
  return { accessHolder: { schemeId: proj.schemeId, permission: admin ? 'ADMINISTER_PROJECTS' : 'BROWSE_PROJECTS', holderType: anyone ? 'anyone' : 'anyLoggedIn', holderParameter: '-', projectsOnScheme: a.subset.projects.filter((p) => p.schemeId === proj.schemeId).length, projectsRead: a.subset.projectAccess.length } };
}
const PUBLIC_RULES = ['PUBLIC_PROJECT_ACCESS', 'ANY_LOGGED_IN_BROWSE', 'OPEN_PROJECT_ADMINISTRATION'] as const;
function noPublicGrants(i: EvaluationInput, mode: PeMode): RuleReport {
  if (i.access === null) return notEval('PE_NO_PUBLIC_GRANTS', mode, 'NO_STORED_ACCESS_EVIDENCE');
  const pol = createRiskPolicy({ policyId: 'pe-access', createdAtUtc: '2026-12-01T00:00:00.000Z' }, null); if (!pol.ok) return notEval('PE_NO_PUBLIC_GRANTS', mode, 'ACCESS_POLICY_INVALID');
  const risk: RiskAssessment = assessRisks(pol.value, assessmentOf(i.access));
  const ne = risk.notEvaluated.filter((n) => (PUBLIC_RULES as readonly string[]).includes(n.ruleId));
  const limits = [...ne.map((n) => `${n.ruleId}: ${n.reason}`), ...(risk.projectsNotEvaluated.length > 0 ? [`${risk.projectsNotEvaluated.length} project(s) whose permissions were not read`] : []), 'Only grants visible in stored evidence are judged; the app has no governed write lane for access, so a violation is a review item.'];
  const vs: Violation[] = risk.findings.filter((f) => (PUBLIC_RULES as readonly string[]).includes(f.ruleId)).map((f) => ({ ruleId: 'PE_NO_PUBLIC_GRANTS' as const, section: 'project', subjectId: `${f.ruleId}:${f.projectId}`, subjectName: f.keyLabel, detail: `${f.ruleId} on project ${f.keyLabel ?? f.projectId}`, remediation: 'NARROW_ACCESS' as const, executable: false, fieldType: null, ...holderOf(i.access, f.ruleId, f.projectId) }));
  if (vs.length === 0 && limits.length > 1) return notEval('PE_NO_PUBLIC_GRANTS', mode, ne.length > 0 ? `ACCESS_RULES_NOT_EVALUATED:${ne[0].reason}` : 'PROJECT_PERMISSIONS_NOT_READ', limits);
  return finish('PE_NO_PUBLIC_GRANTS', mode, vs, limits);
}

export function evaluateEnforcementPolicy(i: EvaluationInput): RuleReport[] {
  return i.policy.rules.map((r) => {
    const mode = modeOf(r); const p = r.parameters as { [k: string]: unknown };
    switch (r.ruleId) {
      case 'PE_FIELD_HYGIENE': return fieldHygiene(i, p, mode);
      case 'PE_STALE_FIELD': return staleField(i, p, mode);
      case 'PE_BASELINE_DRIFT': return baselineDrift(i, p, mode);
      case 'PE_NO_PUBLIC_GRANTS': return noPublicGrants(i, mode);
      default: return notEval(r.ruleId as PeRuleId, mode, 'NO_EVALUATOR');
    }
  });
}
export const violationKey = (v: { ruleId: string; subjectId: string }): string => `${v.ruleId}|${v.subjectId}`;

// ---- recommendations ------------------------------------------------------------------------------------------------------------------------------
import { buildRecommendation, isFail, type Recommendation } from './controlEngine';
import { SYSTEM_JOB_ACTOR } from '../actorRef';
export interface ViolationRecResult { readonly recommendations: readonly Recommendation[]; readonly excepted: ReadonlyArray<{ readonly key: string; readonly excId: string }>; readonly evaluationOnly: number; readonly refused: ReadonlyArray<{ readonly key: string; readonly code: string }> }
/**
 * Typed recommendations for the violations of rules in ENFORCE_WITH_APPROVAL mode that no ACTIVE exception covers. A rule in EVALUATION_ONLY mode raises nothing (its violations are only reported).
 * Violations are bounded per rule by the evaluator. The proposer is the system job, so any administrator may be the second person who approves (the journey path then enforces approver != proposer).
 */
export function recommendViolations(i: { policy: PolicyVersion; reports: readonly RuleReport[]; activeExceptions: readonly PeException[]; inventoryHash: string; nowUtc: string }): ViolationRecResult {
  const recs: Recommendation[] = []; const excepted: Array<{ key: string; excId: string }> = []; const refused: Array<{ key: string; code: string }> = []; let evaluationOnly = 0;
  for (const r of i.reports) {
    if (r.outcome !== 'FAIL') continue;
    for (const v of r.violations) {
      const ex = i.activeExceptions.find((e) => exceptionCovers(e, v.ruleId, v.subjectId));
      if (ex) { excepted.push({ key: violationKey(v), excId: ex.excId }); continue; }
      if (r.mode === 'EVALUATION_ONLY') { evaluationOnly++; continue; }
      const sub = SUBJECT.test(v.subjectId) ? v.subjectId : `v_${sha256Hex(v.subjectId).slice(0, 20)}`;
      const executable = v.executable && v.remediation === 'CLEAN_UP';
      // Access violation: executable ONLY when the holder is one the governed access lane can remove (group, project role or a NAMED application role). Never auto-executed: this is a proposal for the journey.
      const h = v.accessHolder; const addressable = h !== undefined && h.schemeId !== '' && h.permission !== '' && h.holderParameter !== '' && ['group', 'projectRole', 'applicationRole', 'anyone', 'anyLoggedIn'].includes(h.holderType) && (['anyone', 'anyLoggedIn'].includes(h.holderType) ? h.holderParameter === '-' : true);
      const accessChange = addressable && h ? { op: 'REMOVE_GRANT', schemeId: h.schemeId, permission: h.permission, holderType: h.holderType, holderParameter: h.holderParameter } : null;
      const impact = h !== undefined && addressable && h.projectsOnScheme !== undefined ? [`impact:projects-on-scheme=${h.projectsOnScheme};projects-read=${h.projectsRead ?? 0};unread-projects-unknown`] : [];
      const notAddressable = h !== undefined && !addressable ? [`ACCESS_HOLDER_NOT_ADDRESSABLE: a holder of type ${h.holderType}${h.holderParameter === '' ? ' without a name' : ''} cannot be removed by the governed access lane; decide it by hand in the platform.`] : [];
      const built = buildRecommendation({
        kind: 'POLICY_VIOLATION', intent: executable ? 'CLEAN_UP' : accessChange ? 'NARROW_ACCESS' : 'REVIEW_ONLY', subject: { section: v.section, id: sub, name: v.subjectName },
        basis: { source: 'POLICY_ENFORCEMENT', evidenceHash: sha256Hex(canonicalJson({ policyHash: i.policy.contentHash, rule: v.ruleId, subject: v.subjectId, section: v.section })), fromRef: `policy:${i.policy.policyId}@${i.policy.version}`, toRef: `inventory:${i.inventoryHash.slice(0, 16)}` },
        rationale: `Policy rule ${v.ruleId}: ${v.detail}.`, evidence: [`rule:${v.ruleId}`, ...impact, `policy:${i.policy.policyId}@${i.policy.version}`, `mode:${r.mode}`, `remediation:${v.remediation}`, `inventory:${i.inventoryHash.slice(0, 16)}`],
        limitations: [...r.coverageLimits, ...notAddressable, PE_STATEMENT], ...(executable ? { change: { operation: 'TRASH_FIELD', fieldId: v.subjectId, fieldType: v.fieldType ?? 'unknown' } } : accessChange ? { change: accessChange } : {}),
        proposedBy: SYSTEM_JOB_ACTOR, nowUtc: i.nowUtc,
      });
      if (isFail(built)) refused.push({ key: violationKey(v), code: built.code }); else recs.push(built.rec);
    }
  }
  return { recommendations: recs, excepted, evaluationOnly, refused };
}
