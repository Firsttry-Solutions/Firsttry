/**
 * policyModule (R68 E06 and E14): policy authoring and an evidence-to-objective map. Registered through registerEnterpriseModules (modules.ts).
 *
 *  ft_createPolicyVersion_v1  ADMIN_LICENSED CONFIGURE  {policyId, expectedVersion, rules:[{ruleId, ruleVersion, parameters}]}   a NEW immutable policy version (create-only key
 *                             policyVersionKey), linked to the hash of the previous one; rule ids must be known risk rules at the current rule version; a repeat of the same request
 *                             is REPLAY, a different body for the same version is CONFLICT. No actor is stored (a policy version carries none); the audit event names the capability.
 *  ft_listPolicyVersions_v1   ADMIN VIEW_EVIDENCE       {policyId}                                                                versions oldest first (hashes, rule ids; bounded).
 *  ft_getControlEvidenceMap_v1 ADMIN_LICENSED VIEW_AUDIT_HISTORY  {}                                                              which stored governance evidence exists for each review objective.
 *
 * E14 is NOT a certification and NOT a compliance rating: no framework is named, no pass/fail or score is produced, and a state is only EVIDENCE_PRESENT (records exist, with a count),
 * NO_EVIDENCE (the reader answered and found none) or NOT_AVAILABLE (the reader could not answer). Every response carries the statement below (claims guard tested).
 *  ft_selectEvaluationPolicy_v1 ADMIN_LICENSED CONFIGURE {policyId, policyVersion, expectedSelection}  selects the authored policy version the SCHEDULED evaluation of each committed run uses: a NEW immutable,
 *                             hash-linked selection entry (create-only; two concurrent selections of one sequence: one wins, the other CONFLICT; same request replays); the policy version must exist.
 *  ft_getEvaluationPolicy_v1  ADMIN VIEW_EVIDENCE       {}                                                                       the current selection, or the default; says when a fallback applies and why.
 * A scheduled evaluation resolves the selection per run (infra/enterprise/evaluationPolicy.ts) and records policySource / selection sequence / fallback reason in its POLICY_EVAL record.
 * A selection is a significant change: the response names the re-evaluation trigger POLICY_CHANGED (the next committed run is evaluated under the new policy; stored evaluations are never rewritten).
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { createPolicyVersion, validatePolicyVersion } from '../../../domain/enterprise/policyVersion';
import { VERIFICATION_POLICY_ID } from '../../../domain/enterprise/verificationPolicy';
import { RISK_RULE_IDS, RISK_RULE_VERSION } from '../../../domain/enterprise/policy/riskRules';
import { policyVersionKey, KEY_FAMILIES, ttlFor } from '../../../domain/enterprise/storageKeys';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';
import { createSelection, selectionKey, MAX_SELECTIONS } from '../../../domain/enterprise/policySelection';
import { readCurrentSelection, resolveEvaluationPolicy } from '../../../infra/enterprise/evaluationPolicy';
import { createCampaignReader, createDecisionReader } from '../../../infra/enterprise/governanceReaders';

export const CONTROL_MAP_STATEMENT = 'This map lists which stored governance records exist for each review objective. It is not a certification, not an assessment against any standard and not a compliance rating; it says nothing about the parts of the site that were not collected.';
type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const POLICY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_RULES = 50;
const auditOf = (c: EnterpriseCall, kind: string, subject: string, outcome: AuditEvent['outcome'], reason: string): AuditEvent => {
  const occurredAtUtc = at(c); const body = { kind, occurredAtUtc, subject, outcome, reason };
  return { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc, kind, actor: NO_ACTOR, capability: 'CONFIGURE', outcome, subjectRef: subject, evidenceContentHash: null, reasonCode: reason };
};
const emit = (e: AuditEvent) => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));

const create: EnterpriseHandler = async (request, call) => {
  const p = payloadOf(request);
  if (Object.keys(p).some((k) => !['policyId', 'expectedVersion', 'rules'].includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  if (typeof p.policyId !== 'string' || !POLICY_ID.test(p.policyId)) return bad(call, 'REQUEST_INVALID', ['POLICY_ID_INVALID']);
  if (p.policyId === VERIFICATION_POLICY_ID) return bad(call, 'REQUEST_INVALID', ['POLICY_ID_RESERVED']);   // R76b: the verification policy has its own resolver pair
  if (!Number.isInteger(p.expectedVersion) || (p.expectedVersion as number) < 0 || (p.expectedVersion as number) > 1_000_000) return bad(call, 'REQUEST_INVALID', ['EXPECTED_VERSION_INVALID']);
  const rules = p.rules;
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > MAX_RULES) return bad(call, 'REQUEST_INVALID', ['RULES_INVALID']);
  for (const r of rules) { const o = plain(r); if (!o || Object.keys(o).sort().join() !== 'parameters,ruleId,ruleVersion' || !(RISK_RULE_IDS as readonly string[]).includes(o.ruleId as string) || o.ruleVersion !== RISK_RULE_VERSION || !plain(o.parameters)) return bad(call, 'REQUEST_INVALID', ['RULE_UNKNOWN_OR_MALFORMED']); }
  const kv = call.deps.kv; const expected = p.expectedVersion as number;
  let previous = null;
  if (expected > 0) {
    const stored = validatePolicyVersion(await kv.get(policyVersionKey(p.policyId, expected)));
    if (!stored.ok) return bad(call, 'PREVIOUS_VERSION_NOT_FOUND');
    previous = stored.value;
  }
  const built = createPolicyVersion({ policyId: p.policyId, createdAtUtc: at(call), rules: rules as never }, previous);
  if (built.ok === false) return bad(call, 'REQUEST_REFUSED', [...built.errors]);
  const v = built.value; const key = policyVersionKey(v.policyId, v.version);
  try { await kv.set(key, v, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); } catch (e) {
    const cur = validatePolicyVersion(await kv.get(key));
    if (cur.ok && canonicalJson({ ...cur.value, createdAtUtc: '', contentHash: '' } as never) === canonicalJson({ ...v, createdAtUtc: '', contentHash: '' } as never)) return ok(call, { status: 'REPLAY', policyId: v.policyId, version: v.version, contentHash: cur.value.contentHash });
    if (cur.ok) return bad(call, 'CONFLICT', ['VERSION_ALREADY_EXISTS_WITH_OTHER_CONTENT']);
    throw e;
  }
  const event = auditOf(call, 'POLICY_VERSION_CREATED', `${v.policyId}@${v.version}`, 'ALLOWED', 'POLICY_VERSION_CREATED'); emit(event);
  return ok(call, { status: 'APPLIED', policyId: v.policyId, version: v.version, contentHash: v.contentHash, previous: v.previous, ruleIds: v.rules.map((r) => r.ruleId), auditEventIds: [event.eventId] });
};

const list: EnterpriseHandler = async (request, call) => {
  const p = payloadOf(request);
  if (Object.keys(p).some((k) => k !== 'policyId') || typeof p.policyId !== 'string' || !POLICY_ID.test(p.policyId)) return bad(call, 'REQUEST_INVALID', ['POLICY_ID_INVALID']);
  const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${p.policyId}:`;
  const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await call.deps.kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length < 200);
  const versions = [];
  for (const k of keys.sort().slice(0, 200)) { const v = validatePolicyVersion(await call.deps.kv.get(k)); if (v.ok) versions.push({ version: v.value.version, contentHash: v.value.contentHash, createdAtUtc: v.value.createdAtUtc, previous: v.value.previous, ruleIds: v.value.rules.map((r) => r.ruleId) }); else return bad(call, 'STORED_POLICY_INVALID', [k.slice(prefix.length)]); }
  return ok(call, { policyId: p.policyId, versions, truncated: cursor !== null });
};

const select: EnterpriseHandler = async (request, call) => {
  const p = payloadOf(request);
  if (Object.keys(p).some((k) => !['policyId', 'policyVersion', 'expectedSelection'].includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  if (typeof p.policyId !== 'string' || !POLICY_ID.test(p.policyId)) return bad(call, 'REQUEST_INVALID', ['POLICY_ID_INVALID']);
  if (p.policyId === VERIFICATION_POLICY_ID) return bad(call, 'REQUEST_INVALID', ['POLICY_ID_RESERVED']);   // R76b: the verification policy has its own resolver pair
  if (!Number.isInteger(p.policyVersion) || (p.policyVersion as number) < 1 || (p.policyVersion as number) > 1_000_000) return bad(call, 'REQUEST_INVALID', ['POLICY_VERSION_INVALID']);
  if (!Number.isInteger(p.expectedSelection) || (p.expectedSelection as number) < 0 || (p.expectedSelection as number) >= MAX_SELECTIONS) return bad(call, 'REQUEST_INVALID', ['EXPECTED_SELECTION_INVALID']);
  const kv = call.deps.kv; const expected = p.expectedSelection as number;
  const target = validatePolicyVersion(await kv.get(policyVersionKey(p.policyId, p.policyVersion as number)));
  if (!target.ok) return bad(call, 'POLICY_VERSION_NOT_FOUND');
  const cur = await readCurrentSelection(kv);
  if (cur.status === 'INVALID') return bad(call, 'SELECTION_STORE_INVALID');
  const currentSeq = cur.status === 'OK' ? cur.selection.seq : 0;
  const same = (s: { policyId: string; policyVersion: number; policyContentHash: string }) => s.policyId === target.value.policyId && s.policyVersion === target.value.version && s.policyContentHash === target.value.contentHash;
  if (cur.status === 'OK' && currentSeq === expected + 1 && same(cur.selection)) return ok(call, { status: 'REPLAY', seq: currentSeq, policyId: p.policyId, policyVersion: target.value.version, selectionHash: cur.selection.contentHash, reevaluationTriggers: [] });
  if (currentSeq !== expected) return bad(call, 'CONFLICT', ['SELECTION_CHANGED']);
  if (cur.status === 'OK' && same(cur.selection)) return bad(call, 'REQUEST_REFUSED', ['NO_CHANGE']);
  const built = createSelection({ seq: expected + 1, policyId: target.value.policyId, policyVersion: target.value.version, policyContentHash: target.value.contentHash, selectedAtUtc: at(call) }, cur.status === 'OK' ? cur.selection : null);
  if (built.ok === false) return bad(call, 'REQUEST_REFUSED', [...built.errors]);
  try { await kv.set(selectionKey(built.value.seq), built.value, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); } catch (e) {
    const again = await readCurrentSelection(kv);
    if (again.status === 'OK' && again.selection.seq === built.value.seq) return bad(call, 'CONFLICT', ['SELECTION_CHANGED']);
    throw e;
  }
  const event = auditOf(call, 'EVALUATION_POLICY_SELECTED', `${target.value.policyId}@${target.value.version}#${built.value.seq}`, 'ALLOWED', 'EVALUATION_POLICY_SELECTED'); emit(event);
  return ok(call, { status: 'APPLIED', seq: built.value.seq, policyId: target.value.policyId, policyVersion: target.value.version, selectionHash: built.value.contentHash, reevaluationTriggers: ['POLICY_CHANGED'], auditEventIds: [event.eventId] });
};

const getSelected: EnterpriseHandler = async (request, call) => {
  if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const r = await resolveEvaluationPolicy(call.deps.kv);
  return ok(call, { source: r.source, policyId: r.policy.policyId, policyVersion: r.policy.version, policyContentHash: r.policy.contentHash, selectionSeq: r.selectionSeq, selectionHash: r.selectionHash, fallbackReason: r.fallbackReason, ruleIds: r.policy.rules.map((x) => x.ruleId) });
};

type State = 'EVIDENCE_PRESENT' | 'NO_EVIDENCE' | 'NOT_AVAILABLE';
const controlMap: EnterpriseHandler = async (request, call) => {
  if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const d = call.deps; const rd = { governance: d.governance, campaigns: d.campaigns };
  const campaigns = await createCampaignReader(rd).campaigns();
  const dr = createDecisionReader(rd, () => d.clock.nowMs());
  const [decisions, exceptions, remediation, audit] = await Promise.all([dr.decisions(), dr.exceptions(), dr.remediation(), dr.audit()]);
  const row = (objectiveId: string, statement: string, source: string, count: number | null): { objectiveId: string; statement: string; evidenceSource: string; state: State; count: number | null } =>
    ({ objectiveId, statement, evidenceSource: source, state: count === null ? 'NOT_AVAILABLE' : count > 0 ? 'EVIDENCE_PRESENT' : 'NO_EVIDENCE', count });
  const n = <T>(a: { available: boolean; value?: T }, f: (v: T) => number): number | null => (a.available ? f(a.value as T) : null);
  const objectives = [
    row('ACCESS_REVIEW_CAMPAIGNS', 'Access review campaigns were created for a defined scope and period.', 'campaign records', n(campaigns as never, (v: { rows: unknown[] }) => v.rows.length)),
    row('REVIEW_DECISIONS', 'Review decisions were recorded with a justification bound to the evidence they were made on.', 'decision records', n(decisions as never, (v: unknown[]) => v.length)),
    row('INDEPENDENT_APPROVAL', 'Decisions that need approval were approved by a different person (separation recorded on the record).', 'approval records', n(decisions as never, (v: Array<{ approvalState: string }>) => v.filter((x) => x.approvalState === 'APPROVED').length)),
    row('TIME_BOUND_EXCEPTIONS', 'Accepted risks carry a mandatory expiry (at most 90 days) and renew only as a new record.', 'exception records', n(exceptions as never, (v: { rows: unknown[] }) => v.rows.length)),
    row('REMEDIATION_TRACKED', 'Remediation plans were recorded with an owner slot and a deadline.', 'remediation records', n(remediation as never, (v: { rows: unknown[] }) => v.rows.length)),
    row('GOVERNANCE_AUDIT_TRAIL', 'Every governance record is appended to a per-item ledger; nothing is edited in place.', 'ledger records', n(audit as never, (v: { rows: unknown[] }) => v.rows.length)),
  ];
  return ok(call, { statement: CONTROL_MAP_STATEMENT, objectives });
};

export const policyModule: EnterpriseResolverModule = {
  name: 'policy',
  resolvers: { ft_createPolicyVersion_v1: create, ft_listPolicyVersions_v1: list, ft_getControlEvidenceMap_v1: controlMap, ft_selectEvaluationPolicy_v1: select, ft_getEvaluationPolicy_v1: getSelected },
  classification: {
    ft_createPolicyVersion_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' },
    ft_listPolicyVersions_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_getControlEvidenceMap_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_AUDIT_HISTORY' },
    ft_selectEvaluationPolicy_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' },
    ft_getEvaluationPolicy_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  },
};
