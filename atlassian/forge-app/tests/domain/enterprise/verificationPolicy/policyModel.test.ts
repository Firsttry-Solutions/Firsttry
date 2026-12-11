/** R76b: control classification, policy validation (floors, mandatory classes), requirement derivation, reviewer independence and policy satisfaction (historical vs current). Pure; synthetic data. */
import { describe, it, expect } from 'vitest';
import {
  CONTROL_CLASSES, CONTROL_CLASSIFICATION, FINDING_CLASS, MANDATORY_CONTROL_CLASSES, PRODUCT_DEFAULT_POLICY, STRICTEST_POLICY, assessIndependence, controlClassOfFinding, evaluateCompliance, hasRiskAcceptance,
  involvedFromLedger, requirementOf, validateVerificationPolicy, whyRequired, type VerificationPolicyParams,
} from '../../../../src/domain/enterprise/verificationPolicy';
import { RISK_RULE_IDS } from '../../../../src/domain/enterprise/policy/riskRules';
import { DEFAULT_DECISION_CONFIG, validateDecisionConfig, verificationFingerprint, PAYLOAD_VALIDATORS, type VerificationPayload } from '../../../../src/domain/enterprise/decisions';
import { type GovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { NO_ACTOR, SYSTEM_JOB_ACTOR, derivePseudonym } from '../../../../src/domain/enterprise/actorRef';
import { ACTOR_A, ACTOR_B, ITEM_1, POLICY } from '../../../__mocks__/decisions-fixtures';

const base: VerificationPolicyParams = PRODUCT_DEFAULT_POLICY;
const over = (o: Partial<Record<keyof VerificationPolicyParams, unknown>>) => ({ ...base, ...o });
const ACTOR_C = derivePseudonym('acct-gamma', { hmacSha256Hex: (m: string) => require('node:crypto').createHash('sha256').update('k' + m).digest('hex') });

describe('control classification table', () => {
  it('derives from the rule catalogue: every risk rule id is classified, and the mandatory classes are exactly the owner-named ones', () => {
    for (const id of RISK_RULE_IDS) expect(FINDING_CLASS[id], id).toBeDefined();
    expect(Object.keys(FINDING_CLASS).sort()).toEqual([...RISK_RULE_IDS].sort());
    expect([...MANDATORY_CONTROL_CLASSES].sort()).toEqual(['INTEGRITY_OVERRIDE', 'PRIVILEGED_ACCESS', 'RISK_ACCEPTANCE', 'SECURITY_EXPOSURE']);
    expect(CONTROL_CLASSES.every((c) => ['MANDATORY_INDEPENDENT', 'DISCRETIONARY'].includes(CONTROL_CLASSIFICATION[c]))).toBe(true);
    expect(Object.isFrozen(CONTROL_CLASSIFICATION) && Object.isFrozen(FINDING_CLASS)).toBe(true);
  });
  it('synthetic item-key finding ids map by prefix; unknown ids are UNCLASSIFIED (policy-governed, never silently exempt); prototype keys are not classes', () => {
    expect(['ppb.10001', 'alb.10001', 'sag.site', 'pgg.1.ADM.abcd', 'prg.1.ADM.abcd', 'pdu.10001'].map(controlClassOfFinding)).toEqual(['SECURITY_EXPOSURE', 'SECURITY_EXPOSURE', 'PRIVILEGED_ACCESS', 'PRIVILEGED_ACCESS', 'PRIVILEGED_ACCESS', 'ACCESS_HYGIENE']);
    expect(controlClassOfFinding('SOMETHING_ELSE')).toBeNull(); expect(controlClassOfFinding('constructor')).toBeNull(); expect(controlClassOfFinding(undefined)).toBeNull();
  });
});

describe('policy validation: floors and mandatory classes can never be weakened', () => {
  it('the product default is valid and canonical', () => { expect(validateVerificationPolicy(base)).toMatchObject({ ok: true }); expect(base.humanRequiredPriorities).toEqual(['CRITICAL', 'HIGH']); expect(base.independentPriorities).toEqual(['CRITICAL', 'HIGH']); });
  it('refuses removing CRITICAL (human and independent), refuses waiving ANY mandatory class, refuses unknown keys/values and non-subset independence', () => {
    expect(validateVerificationPolicy(over({ humanRequiredPriorities: ['HIGH'] }))).toMatchObject({ ok: false, errors: expect.arrayContaining(['MANDATORY_FLOOR_CRITICAL_HUMAN']) });
    expect(validateVerificationPolicy(over({ independentPriorities: ['HIGH'] }))).toMatchObject({ ok: false, errors: expect.arrayContaining(['MANDATORY_FLOOR_CRITICAL_INDEPENDENT']) });
    for (const c of MANDATORY_CONTROL_CLASSES) expect(validateVerificationPolicy(over({ machineAllowedControlClasses: [c] })), c).toMatchObject({ ok: false, errors: [`MANDATORY_CLASS_CANNOT_BE_WEAKENED:${c}`] });
    expect(validateVerificationPolicy(over({ independentPriorities: ['CRITICAL', 'LOW'] }))).toMatchObject({ ok: false, errors: ['INDEPENDENT_PRIORITY_NOT_HUMAN_REQUIRED'] });
    for (const bad of [null, [], 'x', { ...base, extra: 1 }, over({ humanRequiredPriorities: ['CRITICAL', 'BOGUS'] }), over({ independentFindingIds: ['has space'] }), over({ independentFindingIds: ['A', 'A'] }), (({ machineAllowedControlClasses: _m, ...r }) => r)(base)]) expect(validateVerificationPolicy(bad).ok, JSON.stringify(bad)).toBe(false);
  });
  it('a discretionary class may be machine-allowed; stricter additions are accepted; the form is canonical (sorted, frozen)', () => {
    const v = validateVerificationPolicy(over({ humanRequiredPriorities: ['MEDIUM', 'CRITICAL', 'HIGH'], independentPriorities: ['HIGH', 'CRITICAL'], independentFindingIds: ['Z', 'A'], machineAllowedControlClasses: ['ACCESS_HYGIENE'] }));
    expect(v).toMatchObject({ ok: true, value: { humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'], independentPriorities: ['CRITICAL', 'HIGH'], independentFindingIds: ['A', 'Z'], machineAllowedControlClasses: ['ACCESS_HYGIENE'] } });
    expect(Object.isFrozen((v as { value: object }).value)).toBe(true);
  });
  it('the DecisionConfig carrying a policy refuses a mandatory class in machineAllowedControlClasses (same rule on the second entry point)', () => {
    expect(validateDecisionConfig({ ...DEFAULT_DECISION_CONFIG, verificationAttestation: { humanRequiredPriorities: ['CRITICAL'], machineAllowedControlClasses: ['PRIVILEGED_ACCESS'] } }).ok).toBe(false);
    expect(validateDecisionConfig({ ...DEFAULT_DECISION_CONFIG, verificationAttestation: { humanRequiredPriorities: ['CRITICAL'], machineAllowedControlClasses: ['ACCESS_HYGIENE'] } }).ok).toBe(true);
  });
});

describe('requirement derivation', () => {
  it('OWNER DEFAULT: CRITICAL and HIGH need an independent human; MEDIUM/LOW on a discretionary control do not', () => {
    for (const p of ['CRITICAL', 'HIGH'] as const) expect(requirementOf(base, { priority: p, findingId: 'DIRECT_USER_GRANTS' })).toMatchObject({ humanRequired: true, independenceRequired: true });
    for (const p of ['MEDIUM', 'LOW'] as const) expect(requirementOf(base, { priority: p, findingId: 'DIRECT_USER_GRANTS' })).toMatchObject({ humanRequired: false, independenceRequired: false, controlClass: 'ACCESS_HYGIENE' });
  });
  it('mandatory classes need an independent human at EVERY priority, whatever the policy says (even a hand-crafted weaker stored policy): the floor is applied in the evaluator', () => {
    const weakest = { humanRequiredPriorities: [], independentPriorities: [], independentFindingIds: [], machineAllowedControlClasses: ['PRIVILEGED_ACCESS', 'SECURITY_EXPOSURE', 'ACCESS_HYGIENE'] } as never;
    for (const f of ['PUBLIC_PROJECT_ACCESS', 'ANY_LOGGED_IN_BROWSE', 'GROUP_PROJECT_ADMINISTRATION', 'OPEN_PROJECT_ADMINISTRATION', 'sag.site', 'pgg.1.x.y']) for (const p of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', null] as const)
      expect(requirementOf(weakest, { priority: p, findingId: f }), `${f}/${p}`).toMatchObject({ humanRequired: true, independenceRequired: true, mandatory: true });
    expect(requirementOf(weakest, { priority: 'CRITICAL', findingId: 'DIRECT_USER_GRANTS' }), 'CRITICAL floor').toMatchObject({ humanRequired: true, independenceRequired: true });
    expect(requirementOf(weakest, { priority: 'MEDIUM', findingId: 'DIRECT_USER_GRANTS' })).toMatchObject({ humanRequired: false });
  });
  it('a risk acceptance on the record makes the item a mandatory RISK_ACCEPTANCE control; a flagged finding id and an unknown priority are on the safe side; the reasons say why', () => {
    expect(requirementOf(base, { priority: 'LOW', findingId: 'DIRECT_USER_GRANTS', riskAcceptanceOnRecord: true })).toMatchObject({ humanRequired: true, independenceRequired: true, reasons: ['MANDATORY_CONTROL_CLASS:RISK_ACCEPTANCE'] });
    expect(requirementOf(over({ independentFindingIds: ['SOX'] }), { priority: 'LOW', findingId: 'SOX' })).toMatchObject({ humanRequired: true, independenceRequired: true, reasons: ['FLAGGED_BY_CUSTOMER_POLICY'] });
    expect(requirementOf(base, { priority: null, findingId: 'X' })).toMatchObject({ humanRequired: true, independenceRequired: true, reasons: ['PRIORITY_UNKNOWN_SAFE_SIDE'] });
    expect(whyRequired(requirementOf(base, { priority: 'LOW', findingId: 'PUBLIC_PROJECT_ACCESS' }))).toMatch(/Independent review is required: it is a security exposure/);
    expect(whyRequired(requirementOf(base, { priority: 'LOW', findingId: 'DIRECT_USER_GRANTS' }))).toBe('');
  });
  it('the strictest fallback is stricter than every valid policy at every priority and class that is not mandatory-only', () => {
    for (const p of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', null] as const) expect(requirementOf(STRICTEST_POLICY, { priority: p, findingId: 'DIRECT_USER_GRANTS' })).toMatchObject({ humanRequired: true, independenceRequired: true });
  });
});

const rec = (kind: 'REMEDIATION' | 'EXCEPTION' | 'DECISION', actor: unknown, outcome?: string): GovernanceRecord => ({ schemaVersion: 1, kind, recordId: `${kind === 'REMEDIATION' ? 'rem' : kind === 'EXCEPTION' ? 'exc' : 'dec'}_${'1'.repeat(32)}`, idempotencyKey: 'k', createdAtUtc: '2026-12-01T00:00:00.000Z', supersedes: null, actor, payload: outcome ? { outcome } : {}, contentHash: 'h' } as never);
describe('reviewer independence', () => {
  it('different identifiable persons are INDEPENDENT; the same person is SELF_REVIEW (takes precedence even if another involved identity is erased)', () => {
    expect(assessIndependence(ACTOR_B, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }])).toEqual({ result: 'INDEPENDENT', reasons: [] });
    expect(assessIndependence(ACTOR_A, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }])).toEqual({ result: 'SELF_REVIEW', reasons: ['SAME_PERSON_AS_CORRECTIVE_ACTION'] });
    expect(assessIndependence(ACTOR_A, [{ role: 'RISK_ACCEPTANCE', actor: ACTOR_A }, { role: 'CORRECTIVE_ACTION', actor: NO_ACTOR }]).result).toBe('SELF_REVIEW');
    expect(assessIndependence(ACTOR_C, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }, { role: 'RISK_ACCEPTANCE', actor: ACTOR_B }]).result).toBe('INDEPENDENT');
  });
  it('UNDETERMINABLE (never independent) when the reviewer or an involved person is not identifiable, or nobody is on record; the system actor is not a person', () => {
    expect(assessIndependence(NO_ACTOR, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }])).toMatchObject({ result: 'UNDETERMINABLE', reasons: ['REVIEWER_NOT_IDENTIFIABLE'] });
    expect(assessIndependence(SYSTEM_JOB_ACTOR, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }]).result).toBe('UNDETERMINABLE');
    expect(assessIndependence(ACTOR_B, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }, { role: 'RISK_ACCEPTANCE', actor: NO_ACTOR }])).toMatchObject({ result: 'UNDETERMINABLE', reasons: ['INVOLVED_PERSON_NOT_IDENTIFIABLE'] });
    expect(assessIndependence(ACTOR_B, [])).toMatchObject({ result: 'UNDETERMINABLE', reasons: ['NO_INVOLVED_PERSON_ON_RECORD'] });
    expect(assessIndependence(ACTOR_B, [{ role: 'CORRECTIVE_ACTION', actor: SYSTEM_JOB_ACTOR }]).result).toBe('UNDETERMINABLE');
  });
  it('involvement is derived from the ledger: remediation, exception and ACCEPT_RISK decisions; verification/other decisions and system records are not; an erased actor stays visible as unidentifiable', () => {
    const rs = [rec('REMEDIATION', ACTOR_A), rec('EXCEPTION', ACTOR_B), rec('DECISION', ACTOR_C, 'ACCEPT_RISK'), rec('DECISION', ACTOR_C, 'DEFER'), rec('REMEDIATION', SYSTEM_JOB_ACTOR), rec('REMEDIATION', NO_ACTOR)];
    expect(involvedFromLedger(rs).map((i) => `${i.role}:${i.actor.kind}`)).toEqual(['CORRECTIVE_ACTION:PSEUDONYM', 'RISK_ACCEPTANCE:PSEUDONYM', 'RISK_ACCEPTANCE:PSEUDONYM', 'CORRECTIVE_ACTION:NONE']);
    expect(hasRiskAcceptance(rs)).toBe(true); expect(hasRiskAcceptance([rec('DECISION', ACTOR_A, 'DEFER')])).toBe(false);
  });
});

function ver(actor: unknown, extra: Partial<VerificationPayload> & { outcome?: string } = {}, mode: 'HUMAN_ATTESTED' | 'MACHINE_OBSERVED' | undefined = 'HUMAN_ATTESTED'): GovernanceRecord {
  const payload = { payloadVersion: 1, reviewItemId: ITEM_1, findingId: 'DIRECT_USER_GRANTS', projectId: '1', candidateSnapshotId: 'snap-2', outcome: 'VERIFIED', reasonCodes: [], lifecycleState: 'RESOLVED_VERIFIED',
    observedIn: { snapshotId: 'snap-1', contentHash: 'a'.repeat(64), collectedAtUtc: '2026-12-01T10:00:00.000Z' }, evidence: { snapshotId: 'snap-2', contentHash: 'b'.repeat(64), collectedAtUtc: '2026-12-02T10:00:00.000Z' }, policyVersion: POLICY, priorVerification: null, remediation: null,
    requestFingerprint: verificationFingerprint({ reviewItemId: ITEM_1, candidateSnapshotId: 'snap-2' }), ...(mode ? { verificationMode: mode } : {}), ...extra };
  return { schemaVersion: 1, kind: 'VERIFICATION', recordId: 'ver_' + '2'.repeat(32), idempotencyKey: 'k', createdAtUtc: '2026-12-03T00:00:00.000Z', supersedes: null, actor, payload, contentHash: 'h' } as never;
}
const attrib = (humanRequired: boolean, independenceRequired: boolean) => ({ source: 'DEFAULT' as const, policyId: 'ft.verification-policy', version: null, contentHash: null, humanRequired, independenceRequired, controlClass: 'ACCESS_HYGIENE' });
describe('policy satisfaction is DERIVED over separate facts', () => {
  const strict = requirementOf(base, { priority: 'HIGH', findingId: 'DIRECT_USER_GRANTS' }); const lax = requirementOf(base, { priority: 'LOW', findingId: 'DIRECT_USER_GRANTS' });
  it('a machine observation never satisfies a human-required policy; it satisfies a machine-allowed one', () => {
    const m = ver(SYSTEM_JOB_ACTOR, {}, 'MACHINE_OBSERVED');
    expect(evaluateCompliance(m, strict).current).toMatchObject({ satisfied: false, unmet: ['HUMAN_ATTESTATION_REQUIRED', 'INDEPENDENT_REVIEW_REQUIRED:UNDETERMINABLE'] });
    expect(evaluateCompliance(m, lax).current).toMatchObject({ satisfied: true, unmet: [] });
  });
  it('an independent, identifiable person satisfies; self-review and not-assessed do not; erasure of the person makes independence UNDETERMINABLE (does not count) while the human attestation still counts as human', () => {
    expect(evaluateCompliance(ver(ACTOR_B, { reviewerIndependence: 'INDEPENDENT' }), strict).current.satisfied).toBe(true);
    expect(evaluateCompliance(ver(ACTOR_B, { reviewerIndependence: 'SELF_REVIEW' }), strict).current).toMatchObject({ satisfied: false, unmet: ['INDEPENDENT_REVIEW_REQUIRED:SELF_REVIEW'] });
    expect(evaluateCompliance(ver(ACTOR_B), strict).current).toMatchObject({ satisfied: false, unmet: ['INDEPENDENT_REVIEW_REQUIRED:UNDETERMINABLE'] });   // written before R76b: NOT_ASSESSED
    const erased = evaluateCompliance(ver(NO_ACTOR, { reviewerIndependence: 'INDEPENDENT' }), strict);
    expect(erased).toMatchObject({ humanAttestation: true, identifiableAttribution: false, recordedIndependence: 'INDEPENDENT', currentIndependence: 'UNDETERMINABLE', current: { satisfied: false, unmet: ['INDEPENDENT_REVIEW_REQUIRED:UNDETERMINABLE'] } });
    expect(evaluateCompliance(ver(NO_ACTOR, { reviewerIndependence: 'INDEPENDENT' }), lax).current.satisfied, 'a policy that does not need independence is still met by a human attestation').toBe(true);
  });
  it('HISTORICAL vs CURRENT: an attestation valid under the policy it was evaluated under fails a stricter current policy; both are returned; no recorded policy = NOT_RECORDED (null)', () => {
    const r = ver(ACTOR_B, { verificationPolicy: attrib(true, false), reviewerIndependence: 'SELF_REVIEW' });
    const c = evaluateCompliance(r, strict);
    expect(c.historical).toMatchObject({ satisfied: true, unmet: [], policy: { source: 'DEFAULT' } }); expect(c.current.satisfied).toBe(false); expect(c.diverges).toBe(true);
    expect(evaluateCompliance(r, lax)).toMatchObject({ diverges: false, current: { satisfied: true } });
    expect(evaluateCompliance(ver(ACTOR_B, { reviewerIndependence: 'INDEPENDENT' }), strict).historical).toBeNull();
  });
  it('the payload schema accepts the new hashed fields and rejects malformed ones (strict)', () => {
    const v = PAYLOAD_VALIDATORS.VERIFICATION!; const ok = ver(ACTOR_B, { outcome: 'NOT_VERIFIABLE', reasonCodes: ['EVIDENCE_STALE'], lifecycleState: null, evidence: null, reviewerIndependence: 'INDEPENDENT', verificationPolicy: attrib(true, true) } as never).payload as never;
    expect(v(ok)).toEqual([]);
    expect(v({ ...(ok as object), reviewerIndependence: 'MAYBE' } as never).length).toBeGreaterThan(0);
    expect(v({ ...(ok as object), verificationPolicy: { ...attrib(true, true), extra: 1 } } as never).length).toBeGreaterThan(0);
  });
});
