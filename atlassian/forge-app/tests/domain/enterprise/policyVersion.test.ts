/**
 * Lane 1 / PolicyVersion: immutable, hashed policy versions; a change creates a new version and never mutates history; evaluating an
 * assessment against version N is reproducible.
 */
import { describe, it, expect } from 'vitest';
import {
  createPolicyVersion, validatePolicyVersion, evaluateAgainstPolicy, verifyEvaluationReproducible, type RuleEvaluator, type Assessment, type PolicyVersion,
} from '../../../src/domain/enterprise/policyVersion';
import { canonicalJson } from '../../../src/domain/enterprise/canonical';
import { mkRef, coverageWith, completeCoverage } from '../../__mocks__/enterprise-fixtures';

const T0 = '2026-12-01T10:00:00.000Z', T1 = '2026-12-05T10:00:00.000Z';
const rules1 = [
  { ruleId: 'ADMIN_GROUP_SIZE', ruleVersion: 1, parameters: { max: 5 } },
  { ruleId: 'ANYONE_BROWSE', ruleVersion: 1, parameters: { allow: false } },
];
const mkV1 = (): PolicyVersion => { const r = createPolicyVersion({ policyId: 'access-baseline', createdAtUtc: T0, rules: rules1 }, null); if (!r.ok) throw new Error(r.errors.join()); return r.value; };

const evaluators = (): Record<string, RuleEvaluator> => ({
  'ADMIN_GROUP_SIZE@1': { ruleId: 'ADMIN_GROUP_SIZE', ruleVersion: 1, requiresDatasets: ['permissionSchemes'], evaluate: (a, p) => ({ outcome: Number(a.facts.adminCount) <= Number(p.max) ? 'PASS' : 'FAIL', reason: null }) },
  'ANYONE_BROWSE@1': { ruleId: 'ANYONE_BROWSE', ruleVersion: 1, requiresDatasets: ['projects', 'permissionSchemes'], evaluate: (a, p) => ({ outcome: a.facts.anyoneBrowse === true && p.allow === false ? 'FAIL' : 'PASS', reason: null }) },
});
const assessment = (facts: Record<string, any> = { adminCount: 3, anyoneBrowse: false }, ref = mkRef()): Assessment => ({ evidence: ref, facts });

describe('creation and immutability', () => {
  it('creates version 1 with a canonical hash, sorted rules and a frozen structure', () => {
    const v = mkV1();
    expect(v.version).toBe(1);
    expect(v.previous).toBeNull();
    expect(v.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(v.rules.map(r => r.ruleId)).toEqual(['ADMIN_GROUP_SIZE', 'ANYONE_BROWSE']);
    expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen(v.rules[0].parameters)).toBe(true);
    expect(() => { (v.rules[0].parameters as any).max = 99; }).toThrow();
  });
  it('rule order in the input does not change the hash', () => {
    const a = createPolicyVersion({ policyId: 'p-1', createdAtUtc: T0, rules: rules1 }, null);
    const b = createPolicyVersion({ policyId: 'p-1', createdAtUtc: T0, rules: [...rules1].reverse() }, null);
    expect(a.ok && b.ok && a.value.contentHash === b.value.contentHash).toBe(true);
  });
  it('does not alias caller input', () => {
    const input = JSON.parse(JSON.stringify(rules1));
    const r = createPolicyVersion({ policyId: 'p-1', createdAtUtc: T0, rules: input }, null);
    input[0].parameters.max = 999;
    expect(r.ok && r.value.rules[0].parameters.max).toBe(5);
  });
  it('a change creates version N+1 linked to the hash of N, and version N is byte-identical afterwards', () => {
    const v1 = mkV1(); const before = canonicalJson(v1);
    const r = createPolicyVersion({ policyId: 'access-baseline', createdAtUtc: T1, rules: [{ ...rules1[0], parameters: { max: 3 } }, rules1[1]] }, v1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.version).toBe(2);
    expect(r.value.previous).toEqual({ version: 1, contentHash: v1.contentHash });
    expect(r.value.contentHash).not.toBe(v1.contentHash);
    expect(canonicalJson(v1)).toBe(before);
    expect(v1.rules[0].parameters.max).toBe(5);
  });
  it('refuses a no-op revision, a different policy id, time going backwards, and an invalid previous version', () => {
    const v1 = mkV1();
    expect(createPolicyVersion({ policyId: 'access-baseline', createdAtUtc: T1, rules: rules1 }, v1)).toMatchObject({ ok: false });
    expect(createPolicyVersion({ policyId: 'other', createdAtUtc: T1, rules: [rules1[0]] }, v1)).toMatchObject({ ok: false });
    expect(createPolicyVersion({ policyId: 'access-baseline', createdAtUtc: '2026-11-01T00:00:00.000Z', rules: [rules1[0]] }, v1)).toMatchObject({ ok: false });
    expect(createPolicyVersion({ policyId: 'access-baseline', createdAtUtc: T1, rules: [rules1[0]] }, { ...v1, contentHash: 'f'.repeat(64) } as any)).toMatchObject({ ok: false });
  });
  it('bumping only ruleVersion is a real change', () => {
    const v1 = mkV1();
    expect(createPolicyVersion({ policyId: 'access-baseline', createdAtUtc: T1, rules: [{ ...rules1[0], ruleVersion: 2 }, rules1[1]] }, v1).ok).toBe(true);
  });
});

describe('validation: hostile input', () => {
  const base = () => JSON.parse(JSON.stringify(mkV1()));
  it('accepts a stored version and recomputes the hash', () => expect(validatePolicyVersion(base()).ok).toBe(true));
  it.each([
    ['unknown field', (v: any) => { v.extra = 1; }],
    ['unknown rule field', (v: any) => { v.rules[0].extra = 1; }],
    ['tampered parameter', (v: any) => { v.rules[0].parameters.max = 500; }],
    ['tampered hash', (v: any) => { v.contentHash = '1'.repeat(64); }],
    ['duplicate rule id', (v: any) => { v.rules[1].ruleId = v.rules[0].ruleId; }],
    ['empty rules', (v: any) => { v.rules = []; }],
    ['version 0', (v: any) => { v.version = 0; }],
    ['fractional version', (v: any) => { v.version = 1.5; }],
    ['version 2 without previous', (v: any) => { v.version = 2; }],
    ['version 1 with previous', (v: any) => { v.previous = { version: 0, contentHash: 'a'.repeat(64) }; }],
    ['bad rule id characters', (v: any) => { v.rules[0].ruleId = 'a b'; }],
    ['ruleVersion 0', (v: any) => { v.rules[0].ruleVersion = 0; }],
    ['non-JSON parameter', (v: any) => { v.rules[0].parameters = { f: 'x', d: undefined }; }],
    ['bad time', (v: any) => { v.createdAtUtc = 'yesterday'; }],
  ])('rejects %s', (_n, mutate) => { const v = base(); mutate(v); expect(validatePolicyVersion(v).ok).toBe(false); });
  it('rejects rules that carry identifiers in parameters', () => {
    expect(createPolicyVersion({ policyId: 'p-1', createdAtUtc: T0, rules: [{ ruleId: 'R1', ruleVersion: 1, parameters: { owner: 'jane.doe@example.com' } }] }, null).ok).toBe(false);
  });
  it('rejects non-object input', () => { for (const x of [null, 1, 'x', []]) expect(validatePolicyVersion(x as any).ok).toBe(false); });
});

describe('evaluation is reproducible against version N and tied to the exact policy hash', () => {
  it('same policy + same assessment + same evaluators produce an identical evaluation (no clock, no randomness)', () => {
    const v1 = mkV1();
    const e1 = evaluateAgainstPolicy(v1, assessment(), evaluators());
    const e2 = evaluateAgainstPolicy(v1, assessment(), evaluators());
    expect(canonicalJson(e1)).toBe(canonicalJson(e2));
    expect(e1.policyVersion).toBe(1);
    expect(e1.policyHash).toBe(v1.contentHash);
    expect(e1.results.map(r => [r.ruleId, r.outcome])).toEqual([['ADMIN_GROUP_SIZE', 'PASS'], ['ANYONE_BROWSE', 'PASS']]);
    expect(verifyEvaluationReproducible(e1, v1, assessment(), evaluators())).toEqual({ reproducible: true, reasons: [] });
  });
  it('a policy change creates a new version; the old evaluation still reproduces against v1 and is refused against v2', () => {
    const v1 = mkV1();
    const a = assessment({ adminCount: 4, anyoneBrowse: false });
    const e1 = evaluateAgainstPolicy(v1, a, evaluators());
    expect(e1.results[0].outcome).toBe('PASS');   // max 5
    const r2 = createPolicyVersion({ policyId: 'access-baseline', createdAtUtc: T1, rules: [{ ...rules1[0], parameters: { max: 3 } }, rules1[1]] }, v1);
    if (!r2.ok) throw new Error('v2');
    const v2 = r2.value;
    const e2 = evaluateAgainstPolicy(v2, a, evaluators());
    expect(e2.results[0].outcome).toBe('FAIL');   // max 3
    expect(e2.policyVersion).toBe(2);
    // history is not rewritten: v1 still yields the original result
    expect(verifyEvaluationReproducible(e1, v1, a, evaluators()).reproducible).toBe(true);
    expect(verifyEvaluationReproducible(e1, v2, a, evaluators())).toEqual({ reproducible: false, reasons: ['POLICY_MISMATCH'] });
    expect(evaluateAgainstPolicy(v1, a, evaluators()).evaluationHash).toBe(e1.evaluationHash);
  });
  it('detects a changed assessment, a tampered stored evaluation, and an evaluator that behaves differently', () => {
    const v1 = mkV1(); const a = assessment();
    const e = evaluateAgainstPolicy(v1, a, evaluators());
    expect(verifyEvaluationReproducible(e, v1, assessment({ adminCount: 99, anyoneBrowse: false }), evaluators()).reasons).toContain('ASSESSMENT_MISMATCH');
    const tampered = { ...e, results: e.results.map((r, i) => (i === 0 ? { ...r, outcome: 'FAIL' as const } : r)) };
    expect(verifyEvaluationReproducible(tampered, v1, a, evaluators()).reasons).toContain('EVALUATION_HASH_MISMATCH');
    const drifted = evaluators(); drifted['ADMIN_GROUP_SIZE@1'] = { ...drifted['ADMIN_GROUP_SIZE@1'], evaluate: () => ({ outcome: 'FAIL', reason: null }) };
    expect(verifyEvaluationReproducible(e, v1, a, drifted).reasons).toContain('RESULT_MISMATCH');
  });
  it('a rule over a dataset that is not COMPLETE is NOT_EVALUATED (never a pass), and the evaluator is not called', () => {
    const v1 = mkV1(); let calls = 0;
    const ev = evaluators(); ev['ANYONE_BROWSE@1'] = { ...ev['ANYONE_BROWSE@1'], evaluate: () => { calls++; return { outcome: 'PASS', reason: null }; } };
    const e = evaluateAgainstPolicy(v1, assessment(undefined, mkRef({ coverage: coverageWith('projects', 'PARTIAL') })), ev);
    const r = e.results.find(x => x.ruleId === 'ANYONE_BROWSE')!;
    expect(r).toEqual({ ruleId: 'ANYONE_BROWSE', ruleVersion: 1, outcome: 'NOT_EVALUATED', reason: 'DATASET_NOT_COMPLETE:projects' });
    expect(calls).toBe(0);
    expect(e.results.find(x => x.ruleId === 'ADMIN_GROUP_SIZE')!.outcome).toBe('PASS');
  });
  it('legacy evidence leaves every rule NOT_EVALUATED', () => {
    const legacy = { ...completeCoverage({ legacy: true, overall: 'UNKNOWN', projectIdentityPresent: false }), datasets: { accounts: 'UNKNOWN', projects: 'UNKNOWN', projectSchemeMapping: 'UNKNOWN', projectRoles: 'UNKNOWN', permissionSchemes: 'UNKNOWN' } };
    const e = evaluateAgainstPolicy(mkV1(), assessment(undefined, mkRef({ coverage: legacy })), evaluators());
    expect(e.results.every(r => r.outcome === 'NOT_EVALUATED' && r.reason === 'LEGACY_EVIDENCE')).toBe(true);
  });
  it('a rule with no registered evaluator is NOT_EVALUATED, not PASS', () => {
    const ev = evaluators(); delete ev['ANYONE_BROWSE@1'];
    const e = evaluateAgainstPolicy(mkV1(), assessment(), ev);
    expect(e.results.find(r => r.ruleId === 'ANYONE_BROWSE')).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'NO_EVALUATOR' });
  });
  it('an evaluator registered under the wrong id/version is not used', () => {
    const ev = evaluators(); ev['ANYONE_BROWSE@1'] = { ...ev['ANYONE_BROWSE@1'], ruleVersion: 2 };
    expect(evaluateAgainstPolicy(mkV1(), assessment(), ev).results.find(r => r.ruleId === 'ANYONE_BROWSE')).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'NO_EVALUATOR' });
  });
  it('an evaluator that throws propagates (fail closed, nothing swallowed)', () => {
    const ev = evaluators(); ev['ADMIN_GROUP_SIZE@1'] = { ...ev['ADMIN_GROUP_SIZE@1'], evaluate: () => { throw new Error('boom'); } };
    expect(() => evaluateAgainstPolicy(mkV1(), assessment(), ev)).toThrow('boom');
  });
  it('refuses an invalid policy or an invalid assessment', () => {
    expect(() => evaluateAgainstPolicy({ ...mkV1(), contentHash: 'f'.repeat(64) } as any, assessment(), evaluators())).toThrow(/POLICY_INVALID/);
    expect(() => evaluateAgainstPolicy(mkV1(), { evidence: { bad: true }, facts: {} } as any, evaluators())).toThrow(/ASSESSMENT_INVALID/);
    expect(() => evaluateAgainstPolicy(mkV1(), { evidence: mkRef(), facts: { f: () => 1 } } as any, evaluators())).toThrow(/ASSESSMENT_INVALID/);
  });
  it('the evaluation contains no timestamp and no assessment facts (hash only)', () => {
    const e = evaluateAgainstPolicy(mkV1(), assessment(), evaluators());
    expect(Object.keys(e).sort()).toEqual(['assessmentHash', 'evaluationHash', 'policyHash', 'policyId', 'policyVersion', 'results']);
  });
});
