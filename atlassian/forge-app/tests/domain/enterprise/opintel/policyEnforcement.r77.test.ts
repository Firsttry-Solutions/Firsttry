/** R77 item 14: automated policy enforcement, PURE model: versioned policy, complete-or-UNKNOWN evaluation, modes, exceptions (expiry + second person), typed recommendations. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import {
  buildApproval, buildEnforcementPolicy, buildException, checkRuleParameters, evaluateEnforcementPolicy, exceptionState, modeOf, recommendViolations, verifyException, PE_RULE_IDS,
  type PeException, type RuleReport,
} from '../../../../src/domain/enterprise/opintel/policyEnforcement';
import { RECOMMENDATION_KINDS, SOURCES, buildRecommendation, isFail } from '../../../../src/domain/enterprise/opintel/controlEngine';
import { validatePolicyVersion } from '../../../../src/domain/enterprise/policyVersion';
import { derivePseudonym } from '../../../../src/domain/enterprise/actorRef';
import { buildInventoryPayload, type FieldEntry, type LoadedInventory } from '../../../../src/domain/enterprise/inventory/inventory';
import { createRiskPolicy, assessRisks, assessmentOf } from '../../../../src/domain/enterprise/policy/riskRules';
import { buildComparableSubset, buildDescriptor, comparableSubsetHash } from '../../../../src/domain/enterprise/drift/comparableSubset';
import { buildProjectAccess } from '../../../../src/resolvers/accessGrants';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';
import { testHmac, RAW_ACCOUNT_IDS } from '../../../__mocks__/enterprise-fixtures';
import { fe } from '../../../support/r77/policySnap.mts';

const T0 = '2026-12-01T00:00:00.000Z', NOW = Date.parse('2026-12-10T00:00:00.000Z');
const A = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac()), B = derivePseudonym(RAW_ACCOUNT_IDS[1], testHmac());
const inv = (fields: FieldEntry[], state: 'COMPLETE' | 'PARTIAL' = 'COMPLETE', listsState: LoadedInventory['listsState'] = 'LOADED', schemes?: Array<{ i: string; n: string; p: number }>): LoadedInventory => ({
  payload: buildInventoryPayload({ seq: 1, runId: null, runContentHash: null, accounts: null, groupNames: null, ...(schemes ? { catalogs: { groups: null, issueTypes: null, schemes: { complete: true, reason: null, items: schemes } } } : {}), fields: { complete: state === 'COMPLETE', reason: null, unreadable: 0, readCount: fields.length, dataset: null }, trashed: null }),
  fields, trashed: null, listsState });
const pol = (rules: Parameters<typeof buildEnforcementPolicy>[0], prev = null as any) => { const p = buildEnforcementPolicy(rules, T0, prev); if (!p.ok) throw new Error(p.errors.join()); return p.value; };
const run = (policy: ReturnType<typeof pol>, current: LoadedInventory, over: Partial<Parameters<typeof evaluateEnforcementPolicy>[0]> = {}) => evaluateEnforcementPolicy({ policy, current, baseline: null, access: null, nowMs: NOW, ...over });
const HYG = { ruleId: 'PE_FIELD_HYGIENE' as const, mode: 'ENFORCE_WITH_APPROVAL' as const, parameters: { maxDuplicateGroups: 0, maxNoScreenFields: 0 } };

describe('policy versions (reused policyVersion.ts)', () => {
  it('immutable, hashed, hash-linked versions; a mode change is a new version; a no-op, an unknown rule, bad parameters and duplicates are refused', () => {
    const v1 = pol([HYG]); expect(v1.version).toBe(1); expect(validatePolicyVersion(v1).ok).toBe(true); expect(modeOf(v1.rules[0])).toBe('ENFORCE_WITH_APPROVAL');
    const v2 = pol([{ ...HYG, mode: 'EVALUATION_ONLY' }], v1); expect(v2.version).toBe(2); expect(v2.previous).toEqual({ version: 1, contentHash: v1.contentHash }); expect(v2.contentHash).not.toBe(v1.contentHash);
    const same = buildEnforcementPolicy([HYG], '2026-12-02T00:00:00.000Z', v1); expect(same.ok).toBe(false); expect(same.errors).toContain('NO_CHANGE');
    expect(buildEnforcementPolicy([{ ruleId: 'NOPE' as never, mode: 'EVALUATION_ONLY' }], T0, null).ok).toBe(false);
    expect(buildEnforcementPolicy([{ ...HYG, mode: 'AUTO_FIX' as never }], T0, null).errors).toContain('PE_FIELD_HYGIENE:MODE_INVALID');
    expect(checkRuleParameters({ ruleId: 'PE_STALE_FIELD', mode: 'EVALUATION_ONLY', parameters: { staleDays: 3 } })).toContain('STALE_DAYS_INVALID');
    expect(checkRuleParameters({ ruleId: 'PE_BASELINE_DRIFT', mode: 'EVALUATION_ONLY', parameters: { baselineContentHash: 'xyz' } })).toContain('BASELINE_HASH_INVALID');
    expect(checkRuleParameters({ ruleId: 'PE_NO_PUBLIC_GRANTS', mode: 'EVALUATION_ONLY', parameters: { extra: 1 } })).toContain('PARAMETER_UNKNOWN');
    expect(buildEnforcementPolicy([HYG, HYG], T0, null).errors).toContain('DUPLICATE_RULE');
    expect(buildEnforcementPolicy([], T0, null).ok).toBe(false);
    const tampered = JSON.parse(JSON.stringify(v1)); tampered.rules[0].parameters.maxNoScreenFields = 99; expect(validatePolicyVersion(tampered).ok).toBe(false);
  });
  it('the control engine knows the new kind and source, with no free intent', () => {
    expect(RECOMMENDATION_KINDS).toContain('POLICY_VIOLATION'); expect(SOURCES).toContain('POLICY_ENFORCEMENT');
    const base = { kind: 'POLICY_VIOLATION' as const, subject: { section: 'custom_field', id: 'customfield_1', name: null }, basis: { source: 'POLICY_ENFORCEMENT' as const, evidenceHash: 'a'.repeat(64), fromRef: null, toRef: null }, rationale: 'r', evidence: [], limitations: [], proposedBy: A, nowUtc: T0 };
    expect(isFail(buildRecommendation({ ...base, intent: 'CLEAN_UP', change: { operation: 'TRASH_FIELD', fieldId: 'customfield_1' } }))).toBe(false);
    expect(isFail(buildRecommendation({ ...base, intent: 'REVOKE_ACCESS' }))).toBe(true);
    expect(isFail(buildRecommendation({ ...base, intent: 'REVIEW_ONLY', basis: { ...base.basis, source: 'DUPLICATE_UNUSED' } }))).toBe(true);
  });
});

describe('evaluation is complete-or-UNKNOWN', () => {
  const fields = [fe('customfield_1', 'Budget', { s: 0, x: 0 }), fe('customfield_2', 'Team'), fe('customfield_3', 'Region', { s: 0 }), fe('customfield_4', 'Region'), fe('customfield_5', 'Odd', { s: null })];
  it('FIELD_HYGIENE over a complete list: no-screen fields beyond the threshold are CLEAN_UP violations; duplicate groups are review only; unreadable screen counts are a coverage limit', () => {
    const [r] = run(pol([HYG]), inv(fields)); expect(r.outcome).toBe('FAIL');
    const byId = Object.fromEntries(r.violations.map((v) => [v.subjectId, v])); expect(byId.customfield_1.remediation).toBe('CLEAN_UP'); expect(byId.customfield_1.executable).toBe(true); expect(byId.customfield_3.executable).toBe(true);
    const dup = r.violations.find((v) => v.remediation === 'REVIEW_FIELD')!; expect(dup.executable).toBe(false); expect(dup.subjectName).toBe('Region');
    expect(r.coverageLimits.join(' ')).toMatch(/1 custom field\(s\) have no screen count/); expect(r.coverageLimits.join(' ')).toMatch(/lead, not proof/);
  });
  it('a threshold that is not exceeded is a PASS with the limits still attached; exceeding only one limit raises only that limit', () => {
    expect(run(pol([{ ...HYG, parameters: { maxDuplicateGroups: 5, maxNoScreenFields: 5 } }]), inv(fields))[0].outcome).toBe('PASS');
    const [r] = run(pol([{ ...HYG, parameters: { maxDuplicateGroups: 0, maxNoScreenFields: 9 } }]), inv(fields)); expect(r.violations.every((v) => v.remediation === 'REVIEW_FIELD')).toBe(true);
  });
  it('NEGATIVE: a PARTIAL, unloaded or expired field list is NOT_EVALUATED with the reason: never PASS, never a violation', () => {
    for (const [i, why] of [[inv(fields, 'PARTIAL'), 'FIELDS_PARTIAL'], [inv(fields, 'COMPLETE', 'RAW_EXPIRED'), 'FIELD_LIST_RAW_EXPIRED'], [inv(fields, 'COMPLETE', 'INTEGRITY_FAILED'), 'FIELD_LIST_INTEGRITY_FAILED']] as const) {
      const rs = run(pol([HYG, { ruleId: 'PE_STALE_FIELD', mode: 'ENFORCE_WITH_APPROVAL', parameters: { staleDays: 90 } }]), i); expect(rs.map((r) => r.outcome)).toEqual(['NOT_EVALUATED', 'NOT_EVALUATED']); expect(rs[0].reason).toBe(why); expect(rs.every((r) => r.violations.length === 0)).toBe(true);
    }
  });
  it('STALE_FIELD: tracked last use older than the limit; CLEAN_UP only when the field is also on no screen; untracked fields are a limit, not stale; locked fields are ignored', () => {
    const fs = [fe('customfield_1', 'A', { u: 'TRACKED', d: '2025-01-01', s: 0 }), fe('customfield_2', 'B', { u: 'TRACKED', d: '2025-01-01', s: 2 }), fe('customfield_3', 'C', { u: 'TRACKED', d: '2026-12-01' }), fe('customfield_4', 'D'), fe('customfield_5', 'E', { u: 'TRACKED', d: '2024-01-01', r: true })];
    const [r] = run(pol([{ ruleId: 'PE_STALE_FIELD', mode: 'ENFORCE_WITH_APPROVAL', parameters: { staleDays: 365 } }]), inv(fs));
    expect(r.violations.map((v) => [v.subjectId, v.remediation])).toEqual([['customfield_1', 'CLEAN_UP'], ['customfield_2', 'REVIEW_FIELD']]); expect(r.coverageLimits[0]).toMatch(/1 custom field\(s\) have no recorded last use/);
  });
  it('BASELINE_DRIFT: differences from the designated baseline are review items; a missing baseline is NOT_EVALUATED; sections that cannot be compared are listed, and an apparently clean result over them is NOT_EVALUATED', () => {
    const rule = { ruleId: 'PE_BASELINE_DRIFT' as const, mode: 'ENFORCE_WITH_APPROVAL' as const, parameters: { baselineContentHash: 'b'.repeat(64) } }; const p = pol([rule]);
    const base = inv([fe('customfield_1', 'A'), fe('customfield_2', 'B')], 'COMPLETE', 'LOADED', [{ i: '1', n: 'Default', p: 2 }]);
    expect(run(p, base, { baseline: 'NOT_FOUND' })[0]).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'BASELINE_SNAPSHOT_NOT_AVAILABLE' });
    const cur = inv([fe('customfield_1', 'A renamed'), fe('customfield_3', 'New')], 'COMPLETE', 'LOADED', [{ i: '1', n: 'Default', p: 9 }]);
    const [r] = run(p, cur, { baseline: base }); expect(r.outcome).toBe('FAIL'); expect(r.violations.map((v) => `${v.section}:${v.subjectId}`).sort()).toEqual(['fields:customfield_1', 'fields:customfield_2', 'fields:customfield_3', 'schemes:1']);
    expect(r.violations.every((v) => v.executable === false && v.remediation === 'REVERT_TO_BASELINE')).toBe(true); expect(r.coverageLimits.join(' ')).toMatch(/groupCatalogue: GROUP_CATALOGUE_NOT_COMPLETE_ON_BOTH_SIDES/);
    const quiet = run(p, inv([fe('customfield_1', 'A'), fe('customfield_2', 'B')]), { baseline: inv([fe('customfield_1', 'A'), fe('customfield_2', 'B')]) })[0]; expect(quiet.outcome).toBe('NOT_EVALUATED'); expect(quiet.reason).toBe('SECTIONS_NOT_COMPARABLE');
    const partialBase = run(p, cur, { baseline: inv([fe('customfield_1', 'A')], 'PARTIAL') })[0]; expect(partialBase.violations.some((v) => v.section === 'fields')).toBe(false);
  });
  it('NO_PUBLIC_GRANTS reuses the EXISTING risk rules: no stored access evidence is NOT_EVALUATED; an "anyone" grant is a FAIL (review item); data that is not complete is NOT_EVALUATED', () => {
    const p = pol([{ ruleId: 'PE_NO_PUBLIC_GRANTS', mode: 'ENFORCE_WITH_APPROVAL' }]); const cur = inv([]);
    expect(run(p, cur)[0]).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'NO_STORED_ACCESS_EVIDENCE' });
    const roles = new Map<string, { name: string; groups: string[]; userCount: number }>([['10003', { name: 'Developers', groups: ['devs'], userCount: 4 }]]);
    const acc = [['100', 'PUB', [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }]], ['101', 'OK', [{ permission: 'BROWSE_PROJECTS', holder: { type: 'projectRole', parameter: '10003' } }]]] as const;
    const access = acc.map(([id, key, perms]) => ({ id, key, a: buildProjectAccess({ key, name: `P ${key}`, style: 'classic' }, { id: '1', name: 's', permissions: perms as any }, roles) }));
    const sub = buildComparableSubset({ inventory: access.map((x) => ({ id: x.id, key: x.key, name: `P ${x.key}`, style: 'classic' })), access: access.map((x) => ({ projectId: x.id, browse: x.a.browse as any, administer: x.a.administer as any })), adminGroups: [], totals: { accounts: 1, globalAdmins: 1, accountsByType: { atlassian: 1 } } }); if (!sub.ok) throw new Error('subset');
    const desc = (state: string) => { const datasets = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, { state, freshness: 'FRESH', readAtUtc: T0 }])) as any; const states = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, state]));
      const d = buildDescriptor({ ref: { snapshotId: 'run-1', contentHash: comparableSubsetHash(sub.value), hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: T0, coverage: { legacy: false, overall: state, datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } } as any, datasets, subset: sub.value }); if (!d.ok) throw new Error('descriptor'); return d.value; };
    const hit = run(p, cur, { access: desc('COMPLETE') })[0]; expect(hit.outcome).toBe('FAIL'); expect(hit.violations).toHaveLength(1); expect(hit.violations[0]).toMatchObject({ subjectId: 'PUBLIC_PROJECT_ACCESS:100', subjectName: 'PUB', remediation: 'NARROW_ACCESS', executable: false });
    const unk = run(p, cur, { access: desc('PARTIAL') })[0]; expect(unk.outcome).toBe('NOT_EVALUATED'); expect(unk.violations).toEqual([]); expect(unk.reason).toMatch(/ACCESS_RULES_NOT_EVALUATED:DATASET_NOT_COMPLETE/);
    const direct = assessRisks(createRiskPolicy({ policyId: 'x', createdAtUtc: T0 }, null).value!, assessmentOf(desc('COMPLETE'))); expect(direct.findings.some((f) => f.ruleId === 'PUBLIC_PROJECT_ACCESS' && f.projectId === '100')).toBe(true);   // same engine, same finding
  });
});

describe('exceptions: per rule or subject, expiry, a DIFFERENT person approves, bound to the request hash', () => {
  const mk = (over: Record<string, unknown> = {}) => { const b = buildException({ ruleId: 'PE_FIELD_HYGIENE', subjectId: 'customfield_1', reason: 'BUSINESS_NEED', requestedBy: A, nowUtc: '2026-12-10T00:00:00.000Z', expiresAtUtc: '2026-12-20T00:00:00.000Z', ...over } as never); if (!('exception' in b)) throw new Error(b.code); return b.exception; };
  it('request validation: unknown rule, identifier-shaped subject, bad reason, past or >90-day expiry, a non-person requester', () => {
    const base = { ruleId: 'PE_FIELD_HYGIENE', subjectId: '*', reason: 'OTHER', requestedBy: A, nowUtc: '2026-12-10T00:00:00.000Z', expiresAtUtc: '2026-12-20T00:00:00.000Z' };
    expect(buildException({ ...base, ruleId: 'X' })).toEqual({ ok: false, code: 'RULE_UNKNOWN' }); expect(buildException({ ...base, subjectId: 'a@b.example' })).toEqual({ ok: false, code: 'SUBJECT_INVALID' }); expect(buildException({ ...base, reason: 'BECAUSE' })).toEqual({ ok: false, code: 'REASON_INVALID' });
    expect(buildException({ ...base, expiresAtUtc: '2026-12-09T00:00:00.000Z' })).toEqual({ ok: false, code: 'EXPIRY_NOT_IN_THE_FUTURE' }); expect(buildException({ ...base, expiresAtUtc: '2027-06-01T00:00:00.000Z' })).toEqual({ ok: false, code: 'EXPIRY_TOO_FAR' });
    expect(buildException({ ...base, requestedBy: { kind: 'SYSTEM_JOB', ref: null } as never })).toEqual({ ok: false, code: 'REQUESTER_NOT_A_PERSON' });
  });
  it('lifecycle: pending excuses nothing; self-approval refused; the other person activates it; it expires; an altered request or approval is INVALID', () => {
    const e = mk(); const now = Date.parse('2026-12-11T00:00:00.000Z'); expect(exceptionState(e, null, now)).toBe('PENDING_APPROVAL');
    expect(buildApproval(e, A, '2026-12-11T00:00:00.000Z')).toEqual({ ok: false, code: 'SELF_APPROVAL_REFUSED' }); expect(buildApproval(e, { kind: 'SYSTEM_JOB', ref: null } as never, '2026-12-11T00:00:00.000Z')).toEqual({ ok: false, code: 'APPROVER_NOT_A_PERSON' });
    expect(buildApproval(e, B, '2026-12-21T00:00:00.000Z')).toEqual({ ok: false, code: 'EXCEPTION_EXPIRED' });
    const ok = buildApproval(e, B, '2026-12-11T00:00:00.000Z'); if (!('approval' in ok)) throw new Error('approval'); expect(exceptionState(e, ok.approval, now)).toBe('ACTIVE'); expect(exceptionState(e, ok.approval, Date.parse('2026-12-20T00:00:00.000Z'))).toBe('EXPIRED');
    expect(exceptionState(e, { ...ok.approval, requestHash: 'c'.repeat(64) }, now)).toBe('INVALID'); expect(exceptionState(e, { ...ok.approval, approvedBy: A }, now)).toBe('INVALID');
    const t = { ...e, expiresAtUtc: '2027-03-01T00:00:00.000Z' }; expect(verifyException(t)).toBe(false); expect(exceptionState(t, ok.approval, now)).toBe('INVALID');
    expect(buildApproval(t, B, '2026-12-11T00:00:00.000Z')).toEqual({ ok: false, code: 'EXCEPTION_TAMPERED' });
  });
  it('recommendations: only ENFORCE_WITH_APPROVAL rules raise them; an ACTIVE exception (rule-wide or per subject) excuses; EVALUATION_ONLY raises nothing; every record is a PROPOSED POLICY_VIOLATION by the system job', () => {
    const fields = [fe('customfield_1', 'Budget', { s: 0 }), fe('customfield_3', 'Region', { s: 0 }), fe('customfield_4', 'Region')];
    const enforce = pol([HYG]); const reports = run(enforce, inv(fields)); const args = { policy: enforce, reports, inventoryHash: 'd'.repeat(64), nowUtc: '2026-12-02T00:00:00.000Z' };
    const r0 = recommendViolations({ ...args, activeExceptions: [] }); expect(r0.recommendations.length).toBe(3); expect(r0.recommendations.every((r) => r.proposal.kind === 'POLICY_VIOLATION' && r.lifecycle.state === 'PROPOSED' && r.lifecycle.proposedBy.kind === 'SYSTEM_JOB')).toBe(true);
    const cleanUp = r0.recommendations.filter((r) => r.proposal.intent === 'CLEAN_UP'); expect(cleanUp.map((r) => r.proposal.change?.fieldId).sort()).toEqual(['customfield_1', 'customfield_3']); expect(r0.recommendations.filter((r) => !r.proposal.executable).every((r) => r.proposal.change === null)).toBe(true);
    expect(r0.recommendations[0].proposal.limitations.join(' ')).toMatch(/identification/); expect(r0.recommendations[0].proposal.evidence).toContain('mode:ENFORCE_WITH_APPROVAL');
    const ex1 = mk({ subjectId: 'customfield_1' }); expect(recommendViolations({ ...args, activeExceptions: [ex1] }).recommendations.map((r) => r.proposal.subject.id)).not.toContain('customfield_1');
    const wide = mk({ subjectId: '*' }); const rw = recommendViolations({ ...args, activeExceptions: [wide] }); expect(rw.recommendations).toHaveLength(0); expect(rw.excepted).toHaveLength(3);
    const other = mk({ ruleId: 'PE_STALE_FIELD', subjectId: '*' }); expect(recommendViolations({ ...args, activeExceptions: [other] }).recommendations).toHaveLength(3);   // an exception for another rule excuses nothing
    const evalOnly = pol([{ ...HYG, mode: 'EVALUATION_ONLY' }]); const ro = recommendViolations({ policy: evalOnly, reports: run(evalOnly, inv(fields)), inventoryHash: 'd'.repeat(64), nowUtc: '2026-12-02T00:00:00.000Z', activeExceptions: [] }); expect(ro.recommendations).toEqual([]); expect(ro.evaluationOnly).toBe(3);
  });
  it('NEGATIVE: a NOT_EVALUATED rule raises nothing, and person-shaped text never enters a recommendation', () => {
    const p = pol([HYG]); const ne: RuleReport[] = [{ ruleId: 'PE_FIELD_HYGIENE', mode: 'ENFORCE_WITH_APPROVAL', outcome: 'NOT_EVALUATED', reason: 'FIELDS_PARTIAL', violations: [], violationTotal: 0, coverageLimits: [] }];
    expect(recommendViolations({ policy: p, reports: ne, activeExceptions: [], inventoryHash: 'd'.repeat(64), nowUtc: T0 }).recommendations).toEqual([]);
    const bad = run(p, inv([fe('customfield_1', 'ok', { s: 0 })])); const withEmail: RuleReport[] = [{ ...bad[0], violations: [{ ...bad[0].violations[0], subjectName: 'owner@example.com' }] }];
    const r = recommendViolations({ policy: p, reports: withEmail, activeExceptions: [], inventoryHash: 'd'.repeat(64), nowUtc: T0 }); expect(r.recommendations).toEqual([]); expect(r.refused[0].code).toBe('PERSON_DATA_REFUSED');
    expect(PE_RULE_IDS).toEqual([...PE_RULE_IDS].sort());
  });
});
