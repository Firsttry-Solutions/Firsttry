/** R76c evaluation-policy upgrade: pure domain (classification, rule-set diff by id, notice state, upgrade target, decision payload). */
import { describe, it, expect } from 'vitest';
import { createPolicyVersion } from '../../../src/domain/enterprise/policyVersion';
import { RISK_RULE_IDS, RISK_RULES, RISK_TEXT, createRiskPolicy } from '../../../src/domain/enterprise/policy/riskRules';
import { ADVISORY_LABEL, RULE_PLAIN_SUMMARY, buildDecisionPayload, buildUpgradeTarget, classifyPolicy, decisionKeyParts, describeRule, diffPolicies, noticeStateOf, sameRuleContent } from '../../../src/domain/enterprise/policyUpgrade';
import { latestDefaultPolicy } from '../../../src/infra/enterprise/evaluationPolicy';

const T = '2026-12-01T00:00:00.000Z';
const old = (ids: string[], params: Record<string, Record<string, unknown>> = {}) => { const r = createPolicyVersion({ policyId: 'cust', createdAtUtc: T, rules: ids.map((ruleId) => ({ ruleId, ruleVersion: 1, parameters: params[ruleId] ?? {} })) }, null); if (!r.ok) throw new Error(r.errors.join()); return r.value; };
const OLD_FIVE = RISK_RULE_IDS.filter((r) => r !== 'OPEN_PROJECT_ADMINISTRATION');

describe('classification: explicit selection versus default', () => {
  it('no selection is DEFAULT; a stored, resolved selection is EXPLICIT (conservative: every stored selection is explicit); an unreadable one is EXPLICIT_UNRESOLVED', () => {
    expect(classifyPolicy({ selection: 'NONE', source: 'DEFAULT' })).toBe('DEFAULT');
    expect(classifyPolicy({ selection: 'OK', source: 'AUTHORED' })).toBe('EXPLICIT');
    expect(classifyPolicy({ selection: 'OK', source: 'DEFAULT' })).toBe('EXPLICIT_UNRESOLVED');   // fell back (hash mismatch, missing version)
    expect(classifyPolicy({ selection: 'INVALID', source: 'DEFAULT' })).toBe('EXPLICIT_UNRESOLVED');
  });
});

describe('diff of rule sets by id', () => {
  const latest = latestDefaultPolicy();
  it('names exactly the missing rule with id, title, severity and a plain-language summary; severity of a rule is the catalogue severity (CRITICAL for the new one)', () => {
    const d = diffPolicies(old(OLD_FIVE), latest);
    expect(d.upgradeAvailable).toBe(true);
    expect(d.added).toHaveLength(1);
    expect(d.added[0]).toMatchObject({ ruleId: 'OPEN_PROJECT_ADMINISTRATION', severity: 'CRITICAL', title: RISK_TEXT['risk.open_project_administration.title'], indicative: false });
    expect(d.added[0].summary).toBe(RULE_PLAIN_SUMMARY.OPEN_PROJECT_ADMINISTRATION); expect(d.added[0].summary).toMatch(/Administer Projects/);
    expect(d.removed).toEqual([]); expect(d.versionChanges).toEqual([]); expect(d.severityChanges).toEqual([]);
  });
  it('a policy with every current rule has no upgrade; customised parameters are reported but are not "missing"', () => {
    const same = diffPolicies(latest, latest); expect(same.upgradeAvailable).toBe(false); expect(same.added).toEqual([]);
    const tuned = diffPolicies(old([...RISK_RULE_IDS], { DIRECT_USER_GRANTS: { minDirectGrants: 5 } }), latest);
    expect(tuned.upgradeAvailable).toBe(false); expect(tuned.customisedRuleIds).toEqual(['DIRECT_USER_GRANTS']);
  });
  it('a smaller policy lists every missing rule; severity and rule-version changes come through the injected lookup', () => {
    const d = diffPolicies(old(['PUBLIC_PROJECT_ACCESS']), latest);
    expect(d.added.map((r) => r.ruleId)).toEqual(RISK_RULE_IDS.filter((r) => r !== 'PUBLIC_PROJECT_ACCESS'));
    const sev = diffPolicies(old(['PUBLIC_PROJECT_ACCESS']), latest, (id, v) => (id === 'PUBLIC_PROJECT_ACCESS' && v === 1 ? 'HIGH' : 'CRITICAL'));
    expect(sev.severityChanges).toEqual([]);   // the same rule id at the same version: one severity
    const lat2 = createPolicyVersion({ policyId: 'x', createdAtUtc: T, rules: [{ ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 2, parameters: {} }] }, null); if (!lat2.ok) throw new Error('x');
    const vc = diffPolicies(old(['PUBLIC_PROJECT_ACCESS']), lat2.value, (_id, v) => (v === 1 ? 'HIGH' : 'CRITICAL'));
    expect(vc.versionChanges).toEqual([{ ruleId: 'PUBLIC_PROJECT_ACCESS', from: 1, to: 2 }]); expect(vc.severityChanges).toEqual([{ ruleId: 'PUBLIC_PROJECT_ACCESS', from: 'HIGH', to: 'CRITICAL' }]);
  });
  it('every catalogue rule has a plain-language summary and a title text; an unknown rule is described honestly', () => {
    for (const id of RISK_RULE_IDS) { expect(RULE_PLAIN_SUMMARY[id].length).toBeGreaterThan(20); expect(describeRule(id, 1).title).toBe(RISK_TEXT[RISK_RULES[id].titleKey]); }
    expect(describeRule('GONE', 1)).toMatchObject({ severity: null, summary: expect.stringMatching(/not part of the current catalogue/) });
  });
});

describe('notice state: decline persists, newer offer re-notifies', () => {
  const d = diffPolicies(old(OLD_FIVE), latestDefaultPolicy());
  it('NONE for DEFAULT, unresolved and up-to-date; AVAILABLE; DECLINED only for the declined offer', () => {
    expect(noticeStateOf({ classification: 'DEFAULT', diff: d, declinedThisOffer: false })).toBe('NONE');
    expect(noticeStateOf({ classification: 'EXPLICIT_UNRESOLVED', diff: d, declinedThisOffer: false })).toBe('NONE');
    expect(noticeStateOf({ classification: 'EXPLICIT', diff: diffPolicies(latestDefaultPolicy(), latestDefaultPolicy()), declinedThisOffer: false })).toBe('NONE');
    expect(noticeStateOf({ classification: 'EXPLICIT', diff: d, declinedThisOffer: false })).toBe('AVAILABLE');
    expect(noticeStateOf({ classification: 'EXPLICIT', diff: d, declinedThisOffer: true })).toBe('DECLINED');
  });
  it('the decision key binds (decision, selection entry, offered digest): a different offered digest or selection is a different key; keys fit the idempotency limit', () => {
    const a = decisionKeyParts('DECLINE', 'a'.repeat(64), 'b'.repeat(64)), b = decisionKeyParts('DECLINE', 'a'.repeat(64), 'c'.repeat(64)), c = decisionKeyParts('DECLINE', 'd'.repeat(64), 'b'.repeat(64));
    expect(new Set([a.join(), b.join(), c.join(), decisionKeyParts('ACCEPT', 'a'.repeat(64), 'b'.repeat(64)).join()]).size).toBe(4);
    expect(`policy_eval:${a.join(':')}`.length).toBeLessThanOrEqual(128);
  });
});

describe('upgrade target: a NEW version of the customer policy; customer parameters kept', () => {
  it('adds the missing rule at default parameters, keeps tuned parameters, links to the previous version, never edits the selected one', () => {
    const sel = old(OLD_FIVE, { DIRECT_USER_GRANTS: { minDirectGrants: 7 } });
    const before = JSON.stringify(sel);
    const t = buildUpgradeTarget(sel, latestDefaultPolicy(), sel, '2026-12-08T10:00:00.000Z');
    if (!t.ok) throw new Error(t.errors.join());
    expect(t.value.version).toBe(2); expect(t.value.policyId).toBe('cust'); expect(t.value.previous).toEqual({ version: 1, contentHash: sel.contentHash });
    expect(t.value.rules.map((r) => r.ruleId)).toEqual([...RISK_RULE_IDS]);
    expect(t.value.rules.find((r) => r.ruleId === 'DIRECT_USER_GRANTS')!.parameters).toEqual({ minDirectGrants: 7 });
    expect(JSON.stringify(sel)).toBe(before);   // the selected version is untouched (frozen)
    expect(sameRuleContent(t.value, t.value)).toBe(true); expect(sameRuleContent(t.value, sel)).toBe(false);
    expect(buildUpgradeTarget(sel, latestDefaultPolicy(), createRiskPolicy({ policyId: 'other', createdAtUtc: T }, null).value!, T).ok).toBe(false);   // previous of another policy id
  });
  it('the decision payload carries exact versions AND digests of the from, offered and target policies and the missing rule ids', () => {
    const sel = old(OLD_FIVE), latest = latestDefaultPolicy(); const t = buildUpgradeTarget(sel, latest, sel, T); if (!t.ok) throw new Error('t');
    const p = buildDecisionPayload({ decision: 'ACCEPT', selectionSeq: 1, selectionHash: 'e'.repeat(64), from: sel, offered: latest, target: t.value, diff: diffPolicies(sel, latest), resultingSelectionSeq: 2 });
    expect(p).toMatchObject({ event: 'POLICY_UPGRADE_DECISION', decision: 'ACCEPT', fromPolicy: { policyId: 'cust', version: 1, contentHash: sel.contentHash }, offeredPolicy: { contentHash: latest.contentHash }, targetPolicy: { version: 2, contentHash: t.value.contentHash }, addedRuleIds: ['OPEN_PROJECT_ADMINISTRATION'], resultingSelectionSeq: 2 });
  });
  it('the advisory label is the owner-mandated wording', () => { expect(ADVISORY_LABEL).toBe('ADVISORY: not part of your selected policy version'); });
});
