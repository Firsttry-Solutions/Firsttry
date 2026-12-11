/**
 * PolicyVersion: an immutable, hashed version of a named policy, and a reproducible evaluation of an assessment against exactly one version.
 *
 *  - A policy change never edits a version: `createPolicyVersion(input, previous)` produces version N+1 that records the hash of version N, and returns a
 *    frozen object; the previous version is untouched (history is the list of versions).
 *  - `evaluateAgainstPolicy` is a pure function of (policy version, assessment, injected evaluators): no clock, no randomness, no I/O. Its result carries the
 *    policy hash and the assessment hash, so `verifyEvaluationReproducible` can prove the same inputs give the same result, and that a result produced under
 *    version N is not silently attributed to version N+1.
 *  - A rule whose dataset is not COMPLETE (or whose evidence is legacy) is NOT_EVALUATED, never PASS, and its evaluator is not called
 *    (scheduled-execution feasibility 4.2). A rule with no evaluator is NOT_EVALUATED. An evaluator that throws propagates: nothing is swallowed.
 */
import {
  HEX64, UTC_ISO_PATTERN, byteLength, canonicalJson, cloneJson, compileStrict, contentHashOf, deepFreeze, fail, isJsonSafe, parseUtcIso, visitStrings, type JsonValue, type Validation,
} from './canonical';
import { containsDirectIdentifier } from './actorRef';
import { validateEvidenceRef, type DatasetName, type EvidenceRef } from './evidenceRef';
import { KVS_VALUE_BUDGET_BYTES } from './valueBudget';

export const POLICY_VERSION_SCHEMA = 1 as const;
export interface PolicyRule { readonly ruleId: string; readonly ruleVersion: number; readonly parameters: { readonly [k: string]: JsonValue } }
export interface PolicyVersion {
  readonly schemaVersion: typeof POLICY_VERSION_SCHEMA;
  readonly policyId: string;
  readonly version: number;
  readonly previous: { readonly version: number; readonly contentHash: string } | null;
  readonly createdAtUtc: string;
  readonly rules: readonly PolicyRule[];
  readonly contentHash: string;
}

const ID = '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$';
const schema = {
  type: 'object', additionalProperties: false,
  required: ['schemaVersion', 'policyId', 'version', 'previous', 'createdAtUtc', 'rules', 'contentHash'],
  properties: {
    schemaVersion: { const: POLICY_VERSION_SCHEMA },
    policyId: { type: 'string', pattern: ID },
    version: { type: 'integer', minimum: 1, maximum: 1000000 },
    previous: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['version', 'contentHash'], properties: { version: { type: 'integer', minimum: 1 }, contentHash: { type: 'string', pattern: HEX64.source } } }] },
    createdAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    rules: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'object', additionalProperties: false, required: ['ruleId', 'ruleVersion', 'parameters'], properties: { ruleId: { type: 'string', pattern: ID }, ruleVersion: { type: 'integer', minimum: 1, maximum: 1000000 }, parameters: { type: 'object' } } } },
    contentHash: { type: 'string', pattern: HEX64.source },
  },
};
const checkSchema = compileStrict(schema);

const hashedBody = (p: Omit<PolicyVersion, 'contentHash'>) => ({ schemaVersion: p.schemaVersion, policyId: p.policyId, version: p.version, previous: p.previous, createdAtUtc: p.createdAtUtc, rules: p.rules });
const sortRules = <T extends { ruleId: string }>(rules: readonly T[]): T[] => [...rules].sort((a, b) => (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0));

export function validatePolicyVersion(input: unknown): Validation<PolicyVersion> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('POLICY_INVALID_SHAPE');
  const errors = checkSchema(input);
  if (errors.length > 0) return fail(...errors);
  const rawRules = (input as { rules: Array<{ parameters: unknown }> }).rules;
  if (!rawRules.every(r => isJsonSafe(r.parameters) && !Array.isArray(r.parameters))) return fail('RULE_PARAMETERS_NOT_JSON_SAFE_OBJECT');
  const p = cloneJson(input) as PolicyVersion;
  const bad: string[] = [];
  if (parseUtcIso(p.createdAtUtc) === null) bad.push('CREATED_AT_NOT_A_UTC_TIMESTAMP');
  if (new Set(p.rules.map(r => r.ruleId)).size !== p.rules.length) bad.push('DUPLICATE_RULE_ID');
  if (p.rules.some((r, i) => i > 0 && p.rules[i - 1].ruleId > r.ruleId)) bad.push('RULES_NOT_SORTED');
  if (p.version === 1 && p.previous !== null) bad.push('VERSION_1_HAS_PREVIOUS');
  if (p.version > 1 && (p.previous === null || p.previous.version !== p.version - 1)) bad.push('PREVIOUS_VERSION_LINK_INVALID');
  if (bad.length > 0) return fail(...bad);
  let identifierFound = false;
  visitStrings(p.rules, s => { if (containsDirectIdentifier(s)) identifierFound = true; });
  if (identifierFound) return fail('RULE_PARAMETERS_CONTAIN_IDENTIFIER');
  if (p.contentHash !== contentHashOf(hashedBody(p))) return fail('CONTENT_HASH_MISMATCH');
  if (byteLength(canonicalJson(p)) > KVS_VALUE_BUDGET_BYTES) return fail('POLICY_TOO_LARGE');
  return { ok: true, value: deepFreeze(p) };
}

export interface NewPolicyInput { policyId: string; createdAtUtc: string; rules: ReadonlyArray<{ ruleId: string; ruleVersion: number; parameters: { [k: string]: unknown } }> }

/** Version 1 when `previous` is null, otherwise N+1 linked to the hash of N. Refuses a no-op revision, another policy id, and time going backwards. */
export function createPolicyVersion(input: NewPolicyInput, previous: PolicyVersion | null): Validation<PolicyVersion> {
  if (!input || typeof input !== 'object' || !Array.isArray(input.rules) || input.rules.some(r => !r || typeof r !== 'object' || typeof r.ruleId !== 'string')) return fail('POLICY_INPUT_INVALID');
  if (!isJsonSafe(input.rules)) return fail('RULE_PARAMETERS_NOT_JSON_SAFE_OBJECT');
  const rules = sortRules(cloneJson(input.rules));
  let prevLink: PolicyVersion['previous'] = null; let version = 1;
  if (previous !== null) {
    const pv = validatePolicyVersion(previous);
    if (!pv.ok) return fail('PREVIOUS_VERSION_INVALID');
    if (pv.value.policyId !== input.policyId) return fail('POLICY_ID_MISMATCH');
    const t = parseUtcIso(input.createdAtUtc), tp = parseUtcIso(pv.value.createdAtUtc);
    if (t === null || tp === null || t < tp) return fail('TIME_REGRESSION');
    if (canonicalJson(rules) === canonicalJson(pv.value.rules)) return fail('NO_CHANGE');
    prevLink = { version: pv.value.version, contentHash: pv.value.contentHash }; version = pv.value.version + 1;
  }
  const body = { schemaVersion: POLICY_VERSION_SCHEMA, policyId: input.policyId, version, previous: prevLink, createdAtUtc: input.createdAtUtc, rules };
  return validatePolicyVersion({ ...body, contentHash: contentHashOf(body) });
}

// ---- evaluation -----------------------------------------------------------------------------------------------------------------------------------

export interface Assessment { readonly evidence: EvidenceRef; readonly facts: { readonly [k: string]: JsonValue } }
export type RuleOutcome = 'PASS' | 'FAIL' | 'NOT_EVALUATED';
export interface RuleEvaluator {
  ruleId: string;
  ruleVersion: number;
  /** Datasets the rule reads. Any of them not COMPLETE (or legacy evidence) leaves the rule NOT_EVALUATED. */
  requiresDatasets: readonly DatasetName[];
  evaluate(assessment: Assessment, parameters: { readonly [k: string]: JsonValue }): { outcome: RuleOutcome; reason: string | null };
}
export interface RuleResult { ruleId: string; ruleVersion: number; outcome: RuleOutcome; reason: string | null }
export interface PolicyEvaluation { policyId: string; policyVersion: number; policyHash: string; assessmentHash: string; results: RuleResult[]; evaluationHash: string }

function checkAssessment(a: unknown): Assessment {
  const bad = !a || typeof a !== 'object' || Array.isArray(a) || !isJsonSafe((a as Assessment).facts) || Array.isArray((a as Assessment).facts);
  const ev = bad ? null : validateEvidenceRef((a as Assessment).evidence);
  if (bad || !ev || !ev.ok) throw new Error('ASSESSMENT_INVALID');
  return { evidence: ev.value, facts: (a as Assessment).facts };
}
const assessmentHashOf = (a: Assessment): string => contentHashOf({ evidence: a.evidence, facts: a.facts });
const evalHashOf = (e: Omit<PolicyEvaluation, 'evaluationHash'>): string => contentHashOf({ policyId: e.policyId, policyVersion: e.policyVersion, policyHash: e.policyHash, assessmentHash: e.assessmentHash, results: e.results });

export function evaluateAgainstPolicy(policy: PolicyVersion, assessment: Assessment, evaluators: { readonly [idAtVersion: string]: RuleEvaluator }): PolicyEvaluation {
  const pv = validatePolicyVersion(policy);
  if (!pv.ok) throw new Error('POLICY_INVALID');
  const a = checkAssessment(assessment);
  const cov = a.evidence.coverage;
  const results: RuleResult[] = pv.value.rules.map(rule => {
    const base = { ruleId: rule.ruleId, ruleVersion: rule.ruleVersion };
    const ev = evaluators[`${rule.ruleId}@${rule.ruleVersion}`];
    if (!ev || ev.ruleId !== rule.ruleId || ev.ruleVersion !== rule.ruleVersion) return { ...base, outcome: 'NOT_EVALUATED' as const, reason: 'NO_EVALUATOR' };
    if (cov.legacy) return { ...base, outcome: 'NOT_EVALUATED' as const, reason: 'LEGACY_EVIDENCE' };
    const missing = ev.requiresDatasets.find(d => cov.datasets[d] !== 'COMPLETE');
    if (missing) return { ...base, outcome: 'NOT_EVALUATED' as const, reason: `DATASET_NOT_COMPLETE:${missing}` };
    const out = ev.evaluate(a, rule.parameters);
    return { ...base, outcome: out.outcome, reason: out.reason ?? null };
  });
  const partial = { policyId: pv.value.policyId, policyVersion: pv.value.version, policyHash: pv.value.contentHash, assessmentHash: assessmentHashOf(a), results };
  return { ...partial, evaluationHash: evalHashOf(partial) };
}

/** Re-run the evaluation and compare. Reasons: POLICY_MISMATCH, ASSESSMENT_MISMATCH, EVALUATION_HASH_MISMATCH (stored result altered), RESULT_MISMATCH (evaluators now behave differently). */
export function verifyEvaluationReproducible(stored: PolicyEvaluation, policy: PolicyVersion, assessment: Assessment, evaluators: { readonly [idAtVersion: string]: RuleEvaluator }): { reproducible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!stored || stored.policyHash !== policy.contentHash || stored.policyVersion !== policy.version || stored.policyId !== policy.policyId) return { reproducible: false, reasons: ['POLICY_MISMATCH'] };
  if (stored.evaluationHash !== evalHashOf(stored)) reasons.push('EVALUATION_HASH_MISMATCH');
  const fresh = evaluateAgainstPolicy(policy, assessment, evaluators);
  if (fresh.assessmentHash !== stored.assessmentHash) reasons.push('ASSESSMENT_MISMATCH');
  else if (canonicalJson(fresh.results) !== canonicalJson(stored.results)) reasons.push('RESULT_MISMATCH');
  return { reproducible: reasons.length === 0, reasons };
}
