import { describe, it, expect } from 'vitest';
import { derivePseudonym, SYSTEM_JOB_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { testHmac, RAW_ACCOUNT_IDS } from '../../../__mocks__/enterprise-fixtures';
import { approve, handoffOf, isFail } from '../../../../src/domain/enterprise/opintel/controlEngine';
import { recommendFromDrift, MAX_RECOMMENDATIONS } from '../../../../src/domain/enterprise/opintel/driftRecommendations';
import { analyseChangeImpact, impactToRecommendation, MAX_IMPACT_ITEMS } from '../../../../src/domain/enterprise/opintel/changeImpact';
import { proposeCleanUp, MAX_CANDIDATES } from '../../../../src/domain/enterprise/opintel/duplicateUnused';
import { proposeAccessRemediation } from '../../../../src/domain/enterprise/opintel/accessRemediation';
import { evaluateRecertification, recertToRecommendations, DEFAULT_RECERT_POLICY } from '../../../../src/domain/enterprise/opintel/recertification';
import { analyseLicenceInactivity, licenceToRecommendation } from '../../../../src/domain/enterprise/opintel/licenceInactivity';
import { evaluateConfigHealthRules, type StoredCapture } from '../../../../src/domain/enterprise/inventory/configHealthRules';

const A = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac());
const NOW = '2026-12-10T00:00:00.000Z', H = 'a'.repeat(64);
const cmp = (removed: any[] = [], changed: any[] = [], added: any[] = []) => ({ status: 'COMPARED' as const, added, removed, changed });
const nc = { status: 'NOT_COMPARABLE' as const, reason: 'FIELDS_NOT_COMPLETE_ON_TO_SIDE' };
const diff = (o: Record<string, unknown> = {}): any => ({ fromSeq: 1, toSeq: 2, accounts: { status: 'NOT_COMPARABLE', reason: 'x' }, groups: cmp(), fields: cmp(), trashedFields: cmp(), groupCatalogue: cmp(), issueTypes: cmp(), schemes: cmp(), diffHash: 'd'.repeat(64), statement: 'S', ...o });
const base = { accessDrift: null, proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW };

describe('drift -> recommendations (reuses diffInventory / computeDrift output; no second diff engine)', () => {
  it('removed -> RESTORE, changed -> REVERT, added -> review only; a purged trashed field is review only; every one is identification, none counts as remediation', () => {
    const r = recommendFromDrift({ ...base, inventoryDiff: diff({ fields: cmp([{ id: 'customfield_1', name: 'Budget' }], [{ id: 'customfield_2', changes: ['name'] }], [{ id: 'customfield_3', name: 'New' }]), trashedFields: cmp([{ id: 'customfield_9', name: 'Gone' }]) }) });
    expect(r.status).toBe('RECOMMENDED'); const by = (k: string) => r.recommendations.filter((x) => x.proposal.kind === k);
    expect(by('DRIFT_RESTORE')).toHaveLength(1); expect(by('DRIFT_REVERT')).toHaveLength(1); expect(by('DRIFT_REVIEW')).toHaveLength(2);
    expect(by('DRIFT_RESTORE')[0].proposal).toMatchObject({ intent: 'RESTORE', executable: true, scopeClass: 'WRITE_CONFIGURATION' }); expect(by('DRIFT_REVIEW').every((x) => x.proposal.executable === false)).toBe(true);
    expect(r.recommendations.every((x) => x.lifecycle.state === 'PROPOSED' && x.lifecycle.remediation.claimed === false)).toBe(true); expect(r.statement).toMatch(/no recommendation counts as remediation/);
  });
  it('NEGATIVE: a section that could not be compared yields NO recommendation and is listed, never read as unchanged; no snapshot pair is NOT_COMPARABLE', () => {
    const r = recommendFromDrift({ ...base, inventoryDiff: diff({ fields: nc }) }); expect(r.status).toBe('NOTHING_TO_RECOMMEND'); expect(r.notCompared).toEqual([{ scope: 'fields', reason: 'FIELDS_NOT_COMPLETE_ON_TO_SIDE' }, { scope: 'access', reason: 'TWO_COMMITTED_RUNS_NEEDED' }]);
    const none = recommendFromDrift({ ...base, inventoryDiff: null }); expect(none).toMatchObject({ status: 'NOT_COMPARABLE', recommendations: [] });
    const allNc = recommendFromDrift({ ...base, inventoryDiff: diff({ fields: nc, trashedFields: nc, groupCatalogue: nc, issueTypes: nc, schemes: nc }) }); expect(allNc.status).toBe('NOT_COMPARABLE');
  });
  it('access drift: only WIDENED grant items become NARROW_ACCESS; narrowed, neutral and undetermined produce nothing; NOT_COMPARABLE access is reported', () => {
    const it = (id: string, direction: string, entity = 'GROUP_GRANT') => ({ id, change: 'ADDED', entity, direction, projectId: 'P1', permission: 'ADMINISTER_PROJECTS', subject: 'Admins', before: null, after: null, limitation: null });
    const a: any = { status: 'COMPARED', items: [it('i1', 'WIDENED'), it('i2', 'NARROWED'), it('i3', 'UNDETERMINED'), it('i4', 'NEUTRAL'), it('i5', 'WIDENED', 'PROJECT_NAME')], driftHash: 'e'.repeat(64) };
    const r = recommendFromDrift({ ...base, inventoryDiff: null, accessDrift: a }); expect(r.recommendations).toHaveLength(1); expect(r.recommendations[0].proposal).toMatchObject({ kind: 'DRIFT_ACCESS_NARROW', intent: 'NARROW_ACCESS' });
    const bad = recommendFromDrift({ ...base, inventoryDiff: null, accessDrift: { ...a, status: 'NOT_COMPARABLE' } }); expect(bad.status).toBe('NOT_COMPARABLE'); expect(bad.notCompared.some((n) => n.reason === 'ACCESS_RUNS_NOT_COMPARABLE')).toBe(true);
  });
  it('bounded: at most MAX_RECOMMENDATIONS with the exact omitted count; identical input is byte-identical; an identifier-shaped name is refused and counted, not silently dropped', () => {
    const many = Array.from({ length: MAX_RECOMMENDATIONS + 7 }, (_, i) => ({ id: `customfield_${1000 + i}`, name: `F${i}` }));
    const r = recommendFromDrift({ ...base, inventoryDiff: diff({ fields: cmp(many) }) }); expect(r.recommendations).toHaveLength(MAX_RECOMMENDATIONS); expect(r.omitted).toBe(7);
    expect(JSON.stringify(recommendFromDrift({ ...base, inventoryDiff: diff({ fields: cmp(many) }) }))).toBe(JSON.stringify(r));
    const p = recommendFromDrift({ ...base, inventoryDiff: diff({ fields: cmp([{ id: 'customfield_1', name: 'jane.doe@example.com' }]) }) }); expect(p).toMatchObject({ recommendations: [], refusedTotal: 1 }); expect(p.refused[0].code).toBe('PERSON_DATA_REFUSED');
  });
  it('the output feeds the governed lane only through approval by a different person (handoff carries target and change, not authority)', () => {
    const r = recommendFromDrift({ ...base, inventoryDiff: diff({ fields: cmp([{ id: 'customfield_1', name: 'Budget' }]) }) }).recommendations[0];
    const ap = approve(r, A, NOW); if (isFail(ap)) throw new Error(ap.code); const h = handoffOf(ap.rec, NOW); if (isFail(h)) throw new Error(h.code);
    expect(h.handoff).toMatchObject({ intent: 'RESTORE', target: { section: 'fields', id: 'customfield_1' }, requiresIndependentApproval: true });
  });
});

const cap = (items: unknown[], state: any = 'COMPLETE'): any => ({ collectedAtUtc: NOW, state, reason: state === 'COMPLETE' ? null : 'X', items });
const e = (i: string, n: string, a: number | null = null, b: number | null = null, c: string | null = null) => ({ i, n, a, b, c });
const perm = (o: Record<string, unknown> = {}) => ({ anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [], ...o }) as any;
const proj = (key: string, schemeId: string, browse: any = perm(), administer: any = perm()) => ({ key, name: `Name ${key}`, style: 'classic', schemeId, schemeName: `Scheme ${schemeId}`, browse, administer }) as any;

describe('change impact (field, screen, workflow, permission scheme)', () => {
  const fields = [{ i: 'customfield_1', n: 'Budget', t: 'number', c: false, s: 3, x: 2, u: 'TRACKED', d: null, r: false }, { i: 'customfield_2', n: 'Locked', t: 'text', c: true, s: null, x: null, u: 'UNKNOWN', d: null, r: false }] as any;
  it('FIELD: counts are UPPER_BOUND (not attributed), lock and tracked usage are observed; not-read surfaces are always listed; no safety wording', () => {
    const r = analyseChangeImpact({ target: { kind: 'FIELD', id: 'customfield_1' }, fields, fieldsComplete: true, datasets: {}, projects: null });
    expect(r.status).toBe('ANALYSED'); expect(r.items.map((x) => x.relation).sort()).toEqual(['FIELD_CONTEXTS', 'FIELD_USAGE', 'ON_SCREENS']); expect(r.items.find((x) => x.relation === 'ON_SCREENS')!.basis).toBe('UPPER_BOUND_UNATTRIBUTED');
    expect(r.notRead.join(' ')).toMatch(/Automation/); expect(JSON.stringify(r)).not.toMatch(/\bsafe to\b|risk score|rating/i);
    expect(analyseChangeImpact({ target: { kind: 'FIELD', id: 'customfield_2' }, fields, fieldsComplete: true, datasets: {}, projects: null }).items[0]).toMatchObject({ relation: 'LOCKED', basis: 'OBSERVED' });
  });
  it('NEGATIVE: incomplete or missing data is INSUFFICIENT_DATA (never zero dependents); unknown target is TARGET_NOT_FOUND; hostile target is INPUT_INVALID', () => {
    expect(analyseChangeImpact({ target: { kind: 'FIELD', id: 'customfield_1' }, fields, fieldsComplete: false, datasets: {}, projects: null })).toMatchObject({ status: 'INSUFFICIENT_DATA', observedDependents: 0 });
    expect(analyseChangeImpact({ target: { kind: 'FIELD', id: 'nope' }, fields, fieldsComplete: true, datasets: {}, projects: null }).status).toBe('TARGET_NOT_FOUND');
    expect(analyseChangeImpact({ target: { kind: 'SCREEN', id: 's1' }, fields: null, fieldsComplete: false, datasets: { screens: cap([e('s1', 'S')], 'PARTIAL') }, projects: null })).toMatchObject({ status: 'INSUFFICIENT_DATA', reason: 'SCREENS_NOT_COMPLETE' });
    expect(analyseChangeImpact({ target: { kind: 'WORKFLOW', id: 'w1' }, fields: null, fieldsComplete: false, datasets: { workflows: cap([e('w1', 'W')]), workflowSchemes: null }, projects: null })).toMatchObject({ status: 'INSUFFICIENT_DATA', reason: 'WORKFLOW_SCHEMES_NOT_COMPLETE' });
    expect(analyseChangeImpact({ target: { kind: 'PERMISSION_SCHEME', id: '1' }, fields: null, fieldsComplete: false, datasets: {}, projects: null })).toMatchObject({ status: 'INSUFFICIENT_DATA', reason: 'NO_COMMITTED_GRANT_ANALYSIS' });
    expect(analyseChangeImpact({ target: { kind: 'FIELD', id: '../x' }, fields, fieldsComplete: true, datasets: {}, projects: null }).status).toBe('INPUT_INVALID'); expect(analyseChangeImpact({ target: { kind: 'NOPE' as any, id: 'x' }, fields, fieldsComplete: true, datasets: {}, projects: null }).status).toBe('INPUT_INVALID');
  });
  it('SCREEN: screen schemes that may reference it are UPPER_BOUND only (which screens a scheme holds is not stored), so no observed dependent is claimed', () => {
    const r = analyseChangeImpact({ target: { kind: 'SCREEN', id: 's1' }, fields: null, fieldsComplete: false, datasets: { screens: cap([e('s1', 'Main')]), screenSchemes: cap([e('ss1', 'SS', 2, 1), e('ss2', 'Empty', 0, 0)]) }, projects: null });
    expect(r).toMatchObject({ status: 'ANALYSED', observedDependents: 0 }); expect(r.items).toHaveLength(1); expect(r.items[0].basis).toBe('UPPER_BOUND_UNATTRIBUTED');
  });
  it('WORKFLOW: a scheme whose default workflow is this one is an OBSERVED dependent; schemes with mappings are only upper bounds', () => {
    const r = analyseChangeImpact({ target: { kind: 'WORKFLOW', id: 'w1' }, fields: null, fieldsComplete: false, datasets: { workflows: cap([e('w1', 'Bug flow', 3, 4)]), workflowSchemes: cap([e('a', 'A', 0, null, 'Bug flow'), e('b', 'B', 2, null, 'Other')]) }, projects: null });
    expect(r.items.filter((x) => x.basis === 'OBSERVED').map((x) => x.relation).sort()).toEqual(['DEFAULT_WORKFLOW_OF_SCHEME', 'TRANSITIONS']); expect(r.items.find((x) => x.ref === 'b')!.basis).toBe('UPPER_BOUND_UNATTRIBUTED');
  });
  it('PERMISSION_SCHEME: projects using it, exposure and group holders are observed; individuals are counted, never named; item list is bounded with an exact omitted count', () => {
    const ps = [proj('AAA', '7', perm({ anyone: true, groups: [{ name: 'Devs', via: 'direct' }], directUserGrants: 2 })), proj('BBB', '7'), proj('CCC', '8')];
    const r = analyseChangeImpact({ target: { kind: 'PERMISSION_SCHEME', id: '7' }, fields: null, fieldsComplete: false, datasets: {}, projects: ps });
    expect(r.status).toBe('ANALYSED'); expect(r.items.filter((x) => x.relation === 'PROJECT_USES_SCHEME').map((x) => x.ref)).toEqual(['AAA', 'BBB']); expect(r.items.some((x) => x.relation === 'BROWSE_PROJECTS_HELD_BY_ANYONE')).toBe(true);
    expect(r.items.find((x) => x.relation.endsWith('HELD_BY_INDIVIDUALS'))!.detail).toMatch(/counted not named/); expect(analyseChangeImpact({ target: { kind: 'PERMISSION_SCHEME', id: '99' }, fields: null, fieldsComplete: false, datasets: {}, projects: ps }).status).toBe('TARGET_NOT_FOUND');
    const big = Array.from({ length: MAX_IMPACT_ITEMS + 5 }, (_, i) => proj(`P${String(i).padStart(3, '0')}`, '7')); const rb = analyseChangeImpact({ target: { kind: 'PERMISSION_SCHEME', id: '7' }, fields: null, fieldsComplete: false, datasets: {}, projects: big });
    expect(rb.items).toHaveLength(MAX_IMPACT_ITEMS); expect(rb.omitted).toBe(5); expect(rb.impactHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('hold recommendation: review only, only when dependents were observed; none for INSUFFICIENT_DATA or zero observed (and zero is not worded as safe)', () => {
    const ps = [proj('AAA', '7')]; const r = analyseChangeImpact({ target: { kind: 'PERMISSION_SCHEME', id: '7' }, fields: null, fieldsComplete: false, datasets: {}, projects: ps });
    const rec = impactToRecommendation(r, SYSTEM_JOB_ACTOR, NOW); if (isFail(rec)) throw new Error(rec.code); expect(rec.rec.proposal).toMatchObject({ kind: 'CHANGE_IMPACT_HOLD', intent: 'REVIEW_ONLY', executable: false });
    expect(impactToRecommendation(analyseChangeImpact({ target: { kind: 'FIELD', id: 'customfield_1' }, fields, fieldsComplete: false, datasets: {}, projects: null }), SYSTEM_JOB_ACTOR, NOW)).toMatchObject({ code: 'ANALYSIS_NOT_COMPLETE' });
    const zero = impactToRecommendation(analyseChangeImpact({ target: { kind: 'SCREEN', id: 's1' }, fields: null, fieldsComplete: false, datasets: { screens: cap([e('s1', 'S')]), screenSchemes: cap([]) }, projects: null }), SYSTEM_JOB_ACTOR, NOW); expect(zero).toMatchObject({ code: 'NO_OBSERVED_DEPENDENT' }); expect(JSON.stringify(zero)).toMatch(/not a safety statement/);
  });
});

describe('duplicate / unused candidates with an explicit approvable proposal object', () => {
  const ds = (screenSchemes: unknown[], workflows: unknown[] = [e('w1', 'Flow')]): Record<string, StoredCapture> => ({ screenSchemes: cap(screenSchemes), workflows: cap(workflows), workflowSchemes: cap([e('s1', 'S', 0, null, 'Flow')]), screens: cap([e('c1', 'Dup Screen'), e('c2', 'dup screen')]), issueTypeSchemes: cap([]), notificationSchemes: cap([]), fieldContexts: cap([]), licence: cap([]), groupMemberCounts: cap([]), auditLogSummary: cap([]) });
  const rep = (screenSchemes: unknown[], workflows?: unknown[]) => evaluateConfigHealthRules({ current: ds(screenSchemes, workflows) as any, comparison: null });
  it('unused lead seen in TWO captures and unprotected passes every gate: executable CLEAN_UP proposal that is approvable, inert, no saving claimed', () => {
    const r = proposeCleanUp({ current: rep([e('ss1', 'Old SS', 1, 0)]), previous: rep([e('ss1', 'Old SS', 1, 0)]), proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW });
    const p = r.proposals.find((x) => x.target.id === 'ss1')!; expect(p).toMatchObject({ schema: 'ft.opintel.cleanup-proposal@1', candidateClass: 'UNUSED_LEAD', requiresApproval: true, executes: 'NEVER_BY_THIS_MODULE', savingClaimed: false, safetyGate: { passed: true, failed: [] } });
    expect(p.recommendation.proposal).toMatchObject({ kind: 'CLEAN_UP_CANDIDATE', intent: 'CLEAN_UP', executable: true }); expect(p.recommendation.proposal.limitations.join(' ')).toMatch(/automation rules, filters, boards/);
    const ap = approve(p.recommendation, A, NOW); if (isFail(ap)) throw new Error(ap.code); expect(ap.rec.lifecycle.state).toBe('APPROVED'); expect(r.statement).toMatch(/Nothing was deleted/);
  });
  it('NEGATIVE: a one-off finding (not in the previous capture), no previous capture, a protected id and a platform-default name are REVIEW_ONLY with the failed check named', () => {
    const cur = rep([e('ss1', 'Old SS', 1, 0), e('ss2', 'Default Screen Scheme', 1, 0), e('ss3', 'Keep SS', 1, 0)]);
    const r = proposeCleanUp({ current: cur, previous: rep([e('ss3', 'Keep SS', 1, 0), e('ss2', 'Default Screen Scheme', 1, 0)]), protectedIds: ['ss3'], proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW });
    const get = (id: string) => r.proposals.find((x) => x.target.id === id)!;
    expect(get('ss1').safetyGate.failed).toEqual(['FINDING_IN_PREVIOUS']); expect(get('ss2').safetyGate.failed).toEqual(['NOT_PROTECTED']); expect(get('ss3').safetyGate.failed).toEqual(['NOT_PROTECTED']);
    for (const id of ['ss1', 'ss2', 'ss3']) expect(get(id).recommendation.proposal).toMatchObject({ intent: 'REVIEW_ONLY', executable: false });
    const noPrev = proposeCleanUp({ current: cur, previous: null, proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW }); expect(noPrev.executableCount).toBe(0);
  });
  it('NEGATIVE: duplicate-name leads are NEVER executable (equal names do not prove equal configuration), even when seen twice', () => {
    const r = proposeCleanUp({ current: rep([]), previous: rep([]), proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW }); const d = r.proposals.filter((x) => x.candidateClass === 'DUPLICATE_NAME_LEAD');
    expect(d.length).toBe(2); expect(d.every((x) => x.safetyGate.failed.includes('RULE_IS_USAGE_RULE') && x.recommendation.proposal.executable === false)).toBe(true);
  });
  it('NEGATIVE: rules that could not be evaluated are reported (NOT_EVALUATED), never read as "no candidates"; no current report is NOT_EVALUATED; bounded with exact omitted', () => {
    const unk = evaluateConfigHealthRules({ current: { ...ds([]), screenSchemes: cap([], 'NOT_PERMITTED'), workflows: cap([], 'NOT_PERMITTED'), screens: cap([], 'NOT_PERMITTED') } as any, comparison: null });
    const r = proposeCleanUp({ current: unk, previous: null, proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW }); expect(r.status).toBe('NOT_EVALUATED'); expect(r.unevaluatedRules.length).toBeGreaterThan(0);
    expect(proposeCleanUp({ current: null, previous: null, proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW }).status).toBe('NOT_EVALUATED');
    const many = Array.from({ length: 60 }, (_, i) => e(`ss${i}`, `S ${i}`, 1, 0)); const big = proposeCleanUp({ current: rep(many), previous: rep(many), proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW });
    expect(big.proposals.length).toBeLessThanOrEqual(MAX_CANDIDATES); expect(JSON.stringify(big)).not.toMatch(/saving":\s*[1-9]/);
  });
});

describe('effective-access remediation proposals', () => {
  const ps = [proj('AAA', '7', perm({ anyone: true }), perm({ anyLoggedIn: true, groups: [{ name: 'Admins', via: 'direct' }], directUserGrants: 2 })), proj('BBB', '8', perm({ anyLoggedIn: true, groups: [{ name: 'Devs', via: 'direct' }], dynamicHolders: ['reporter'], roles: ['Developers'], applicationRoles: ['jira-software'] }))];
  const run = (projects: any, hash: any = H) => proposeAccessRemediation({ projects, runContentHash: hash, projectsNotEvaluated: 3, proposedBy: SYSTEM_JOB_ACTOR, nowUtc: NOW });
  it('anyone and any-logged-in administer/browse-anyone narrow; any-logged-in browse, group administer and user grants are review only; dynamic/role/app-role holders produce nothing', () => {
    const r = run(ps); const by = (t: string) => r.recommendations.filter((x) => x.proposal.rationale.includes(t));
    expect(r.status).toBe('PROPOSED'); expect(r.recommendations.filter((x) => x.proposal.intent === 'NARROW_ACCESS')).toHaveLength(2); expect(r.recommendations.filter((x) => x.proposal.intent === 'REVIEW_ONLY')).toHaveLength(3);
    expect(by('Administer projects granted to any logged-in user')[0].proposal.change).toMatchObject({ op: 'REMOVE_GRANT', schemeId: '7', permission: 'ADMINISTER_PROJECTS', holderType: 'applicationRole' });
    expect(r.recommendations.every((x) => !/reporter|Developers|jira-software/.test(x.proposal.rationale))).toBe(true); expect(r.recommendations.find((x) => x.proposal.rationale.includes('individual users'))!.proposal.rationale).not.toMatch(/ap1_|@/);
  });
  it('NEGATIVE: never claims effective access is complete or an all-clear; lists what is not evaluated; no committed run is NOT_AVAILABLE; clean data is NO_PROPOSAL_IN_READ_DATA', () => {
    const r = run(ps); expect(r.effectiveAccessComplete).toBe(false); expect(r.notEvaluated.map((n) => n.layer)).toEqual(expect.arrayContaining(['Group membership', 'Nested groups', 'Issue-level security'])); expect(r.projectsNotEvaluated).toBe(3);
    expect(run(null)).toMatchObject({ status: 'NOT_AVAILABLE', recommendations: [] }); expect(run(ps, null).status).toBe('NOT_AVAILABLE');
    const clean = run([proj('CCC', '9')]); expect(clean).toMatchObject({ status: 'NO_PROPOSAL_IN_READ_DATA', effectiveAccessComplete: false }); expect(JSON.stringify(clean)).not.toMatch(/no exposure|all.clear":\s*true/i);
  });
  it('NEGATIVE: an identifier-shaped group name is refused and counted (no person data enters a proposal); output is bounded and deterministic', () => {
    const r = run([proj('AAA', '7', perm(), perm({ groups: [{ name: 'jane.doe@example.com', via: 'direct' }] }))]); expect(r.recommendations).toEqual([]); expect(r.refused[0]).toMatchObject({ code: 'PERSON_DATA_REFUSED' });
    const many = Array.from({ length: 40 }, (_, i) => proj(`P${i}`, '7', perm({ anyone: true }))); const b = run(many); expect(b.recommendations).toHaveLength(25); expect(b.omitted).toBe(15); expect(JSON.stringify(run(many))).toBe(JSON.stringify(b));
  });
});

describe('access recertification state machine', () => {
  const ent = (k: string, change: any = null) => ({ key: k, label: null, change });
  const day = (n: number) => new Date(Date.parse('2026-01-01T00:00:00.000Z') + n * 86_400_000).toISOString();
  const run = (events: any[], observations: any[] = [], keys = ['k1'], nowDay = 10, policy = DEFAULT_RECERT_POLICY) => evaluateRecertification({ entitlements: keys.map((k) => ent(k)), events, observations, policy, nowUtc: day(nowDay) });
  const st = (r: ReturnType<typeof run>, k = 'k1') => r.rows.find((x) => x.key === k)!.state;
  it('no decision is NEVER_CERTIFIED and a next-cycle candidate; CONFIRM_ACCESS certifies until validity, then DUE inside the window and OVERDUE after expiry', () => {
    expect(st(run([], []))).toBe('NEVER_CERTIFIED'); expect(run([], []).nextCycleCandidates).toEqual(['k1']);
    const ev = [{ key: 'k1', outcome: 'CONFIRM_ACCESS', decidedAtUtc: day(0), approved: false }];
    expect(st(run(ev, [], ['k1'], 10))).toBe('CERTIFIED'); expect(st(run(ev, [], ['k1'], 80))).toBe('DUE'); expect(st(run(ev, [], ['k1'], 91))).toBe('OVERDUE'); expect(run(ev, [], ['k1'], 10).nextCycleDueUtc).toBe(day(90));
  });
  it('REVOKE_REQUESTED: PENDING until a LATER COMPLETE observation shows it absent (VERIFIED); still present after grace is NOT_EFFECTIVE and escalates as a recommendation', () => {
    const ev = [{ key: 'k1', outcome: 'REVOKE_REQUESTED', decidedAtUtc: day(0), approved: false }];
    expect(st(run(ev, [], ['k1'], 5))).toBe('REVOKE_PENDING'); expect(st(run(ev, [{ key: 'k1', present: false, observedAtUtc: day(3) }], ['k1'], 5))).toBe('REVOKE_VERIFIED');
    expect(run(ev, [{ key: 'k1', present: false, observedAtUtc: day(3) }], ['k1'], 5).revokeVerified).toBe(1);
    const stuck = run(ev, [{ key: 'k1', present: true, observedAtUtc: day(5) }], ['k1'], 20); expect(st(stuck)).toBe('REVOKE_NOT_EFFECTIVE'); expect(stuck.nextCycleCandidates).toEqual(['k1']);
    const out = recertToRecommendations(stuck, [ent('k1', { op: 'REMOVE_GRANT', schemeId: '7' }), ent('k2')], H, SYSTEM_JOB_ACTOR, day(20)); expect(out.recommendations).toHaveLength(1); expect(out.recommendations[0].proposal).toMatchObject({ kind: 'RECERT_REVOKE', intent: 'REVOKE_ACCESS', executable: true });
    expect(recertToRecommendations(stuck, [ent('k1')], H, SYSTEM_JOB_ACTOR, day(20)).recommendations[0].proposal.intent).toBe('REVIEW_ONLY');
  });
  it('NEGATIVE: an absence that was NOT evaluated (present null), observed BEFORE the decision, or only for a different key never verifies a revocation; a request alone is never revoked', () => {
    const ev = [{ key: 'k1', outcome: 'REVOKE_REQUESTED', decidedAtUtc: day(5), approved: true }];
    expect(st(run(ev, [{ key: 'k1', present: null, observedAtUtc: day(8) }], ['k1'], 9))).toBe('REVOKE_PENDING'); expect(run(ev, [{ key: 'k1', present: null, observedAtUtc: day(8) }], ['k1'], 9).rows[0].reasons).toContain('LATER_OBSERVATION_NOT_EVALUATED');
    expect(st(run(ev, [{ key: 'k1', present: false, observedAtUtc: day(2) }], ['k1'], 9))).toBe('REVOKE_PENDING'); expect(st(run(ev, [{ key: 'k2', present: false, observedAtUtc: day(8) }], ['k1'], 9))).toBe('REVOKE_PENDING');
    expect(run(ev, [], ['k1'], 9).revokeVerified).toBe(0);
  });
  it('DEFER lapses to OVERDUE; ACCEPT_RISK needs approval (unapproved stays DUE); other outcomes, malformed and future-dated events are counted, not applied', () => {
    expect(st(run([{ key: 'k1', outcome: 'DEFER', decidedAtUtc: day(0), approved: false }], [], ['k1'], 10))).toBe('DEFERRED'); expect(st(run([{ key: 'k1', outcome: 'DEFER', decidedAtUtc: day(0), approved: false }], [], ['k1'], 40))).toBe('OVERDUE');
    expect(st(run([{ key: 'k1', outcome: 'ACCEPT_RISK', decidedAtUtc: day(0), approved: false }]))).toBe('DUE'); expect(st(run([{ key: 'k1', outcome: 'ACCEPT_RISK', decidedAtUtc: day(0), approved: true }]))).toBe('RISK_ACCEPTED');
    const r = run([{ key: 'k1', outcome: 'FALSE_POSITIVE', decidedAtUtc: day(0), approved: true }, { key: 'k1', outcome: 'CONFIRM_ACCESS', decidedAtUtc: 'junk', approved: false }, { key: 'k1', outcome: 'CONFIRM_ACCESS', decidedAtUtc: day(99), approved: false }]);
    expect(r).toMatchObject({ ignoredEvents: 2, futureDatedEvents: 1 }); expect(st(r)).toBe('NEVER_CERTIFIED');
  });
  it('NEGATIVE: invalid policy or time is refused (no rows); an event for an entitlement that no longer exists is NO_LONGER_PRESENT, not CERTIFIED; later decision wins', () => {
    expect(run([], [], ['k1'], 1, { ...DEFAULT_RECERT_POLICY, dueWindowDays: 90 })).toMatchObject({ status: 'POLICY_INVALID', rows: [] }); expect(evaluateRecertification({ entitlements: [], events: [], observations: [], nowUtc: 'x' }).status).toBe('TIME_INVALID');
    expect(st(run([{ key: 'gone', outcome: 'CONFIRM_ACCESS', decidedAtUtc: day(0), approved: false }], [], ['k1']), 'gone')).toBe('NO_LONGER_PRESENT');
    expect(st(run([{ key: 'k1', outcome: 'REVOKE_REQUESTED', decidedAtUtc: day(0), approved: false }, { key: 'k1', outcome: 'CONFIRM_ACCESS', decidedAtUtc: day(2), approved: false }], [], ['k1'], 5))).toBe('CERTIFIED');
  });
});

describe('licence utilisation: measured inactive accounts, NO savings claim', () => {
  const counts = (o: any = {}) => ({ total: 10, active: 7, inactive: 3, byType: { atlassian: 6, customer: 3, app: 1, other: 0 }, activeByType: { atlassian: 4, customer: 2, app: 1, other: 0 }, ...o });
  const pt = (runId: string, at: string, c: any = counts(), state: any = 'COMPLETE') => ({ runId, collectedAtUtc: at, state, counts: c });
  const series = [pt('r1', '2026-11-01T00:00:00.000Z', counts({ inactive: 1, active: 9, activeByType: { atlassian: 6, customer: 2, app: 1, other: 0 } })), pt('r2', '2026-12-01T00:00:00.000Z')];
  it('reports measured inactive accounts by type with the change, seat figures only from a COMPLETE licence dataset, and literal no-savings fields', () => {
    const r = analyseLicenceInactivity({ series, licence: { state: 'COMPLETE', items: [{ i: 'jira-software', n: 'Jira', a: 8, b: 10, c: null }, { i: 'jira-core', n: 'Core', a: 3, b: null, c: 'UNLIMITED' }] }, activity: null });
    expect(r).toMatchObject({ status: 'MEASURED', accounts: { basis: 'ACCOUNT_STATE', inactive: 3, total: 10, inactiveByType: { atlassian: 2, customer: 1, app: 0, other: 0 } }, trend: { inactiveChange: 2 }, savings: { realised: 'NONE_CLAIMED', potential: 'NOT_COMPUTED' } });
    expect(r.seats.roles).toEqual([{ role: 'jira-core', users: 3, seats: null, unlimited: true, unassignedSeats: null }, { role: 'jira-software', users: 8, seats: 10, unlimited: false, unassignedSeats: 2 }]);
    expect(r.activity).toMatchObject({ state: 'UNKNOWN' }); expect(JSON.stringify(r)).not.toMatch(/currency|price":|amountMinor|saved|saving":\s*[0-9]/); expect(r.statement).toMatch(/not savings/);
  });
  it('NEGATIVE: incomplete/inconsistent counts are never reported as measured; an incomplete licence dataset gives no seat figures; partial activity coverage or a short window is UNKNOWN', () => {
    expect(analyseLicenceInactivity({ series: [pt('r1', '2026-12-01T00:00:00.000Z', counts(), 'PARTIAL')], licence: null, activity: null })).toMatchObject({ status: 'NOT_AVAILABLE', accounts: null });
    expect(analyseLicenceInactivity({ series: [pt('r1', '2026-12-01T00:00:00.000Z', counts({ inactive: 9 }))], licence: null, activity: null })).toMatchObject({ status: 'COUNTS_INCONSISTENT', accounts: null });
    expect(analyseLicenceInactivity({ series, licence: { state: 'PARTIAL', items: [{ i: 'x', n: 'x', a: 1, b: 2 }] }, activity: null }).seats).toMatchObject({ state: 'NOT_AVAILABLE', roles: [] });
    const act = (o: any) => analyseLicenceInactivity({ series, licence: null, activity: { windowDays: 90, thresholdDays: 60, holdersCovered: 10, holdersTotal: 10, inactiveHolders: 4, ...o } }).activity;
    expect(act({})).toMatchObject({ state: 'MEASURED', inactiveHolders: 4, thresholdDays: 60 }); expect(act({ holdersCovered: 9 })).toMatchObject({ state: 'UNKNOWN', reason: 'ACTIVITY_SOURCE_DOES_NOT_COVER_EVERY_HOLDER' });
    expect(act({ windowDays: 30 })).toMatchObject({ state: 'UNKNOWN', reason: 'REPORT_WINDOW_SHORTER_THAN_THRESHOLD' }); expect(act({ inactiveHolders: 11 })).toMatchObject({ state: 'UNKNOWN', reason: 'ACTIVITY_INPUT_INVALID' });
  });
  it('recommendation is review only (never handed to a governed lane), only for a MEASURED report with inactive accounts; identification is not remediation', () => {
    const r = analyseLicenceInactivity({ series, licence: null, activity: null }); const rec = licenceToRecommendation(r, SYSTEM_JOB_ACTOR, NOW); if (isFail(rec)) throw new Error(rec.code);
    expect(rec.rec.proposal).toMatchObject({ kind: 'LICENCE_INACTIVE_REVIEW', intent: 'REVIEW_ONLY', executable: false, change: null }); expect(rec.rec.lifecycle.remediation.claimed).toBe(false);
    const ap = approve(rec.rec, A, NOW); if (isFail(ap)) throw new Error(ap.code); expect(handoffOf(ap.rec, NOW)).toMatchObject({ ok: false, code: 'NOT_EXECUTABLE' });
    expect(licenceToRecommendation(analyseLicenceInactivity({ series: [], licence: null, activity: null }), SYSTEM_JOB_ACTOR, NOW)).toMatchObject({ code: 'NOT_MEASURED' });
    expect(licenceToRecommendation(analyseLicenceInactivity({ series: [pt('r', NOW, counts({ inactive: 0, active: 10, activeByType: { atlassian: 6, customer: 3, app: 1, other: 0 } }))], licence: null, activity: null }), SYSTEM_JOB_ACTOR, NOW)).toMatchObject({ code: 'NO_INACTIVE_ACCOUNTS_MEASURED' });
  });
});
