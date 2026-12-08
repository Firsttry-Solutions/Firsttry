/**
 * R76c severity integrity: ONE shared severity module; every severity (CRITICAL, HIGH, MEDIUM, LOW, INFO) is enumerated through every hop and asserted identical; an UNKNOWN or MALFORMED severity
 * never silently becomes INFO (rejected at write boundaries; at read boundaries it is the explicit UNKNOWN_SEVERITY marker, ordered as MEDIUM and flagged as a data-quality issue);
 * the ANY_LOGGED_IN_BROWSE ordering hint follows the catalogue (MEDIUM) while stored items keep the severity they were assessed with.
 */
import { describe, it, expect } from 'vitest';
import { SEVERITIES, UNKNOWN_SEVERITY, classifySeverity, compareSeverity, isSeverity, maxSeverity, parseSeverity, requireSeverity, severityOrderIndex, severityRank } from '../../../../src/domain/enterprise/severity';
import { RISK_RULES, prioritise } from '../../../../src/domain/enterprise/policy/riskRules';
import { applyObservation, emptyLedger } from '../../../../src/domain/enterprise/exceptions/findingLedger';
import { buildExceptionsView } from '../../../../src/domain/enterprise/exceptions/exceptionsView';
import { pageRisks, type RiskRowDto } from '../../../../src/domain/enterprise/reporting/pagination';
import { healthQueue } from '../../../../src/domain/enterprise/inventory/health';
import { REMEDIATION_SEVERITIES } from '../../../../src/domain/enterprise/policyDefaults';
import { ITEM_TYPE_SEVERITY, LEGACY_ITEM_TYPE_SEVERITY, buildShard, parseShard, priorityEntryOf } from '../../../../src/domain/enterprise/campaigns/priorityIndex';
import { validateDescriptor } from '../../../../src/domain/enterprise/campaigns/evidenceDescriptor';
import { buildEvidenceDocument } from '../../../../src/export/evidencePack';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';
import { listWorld } from '../../../support/enterprise/remediationListWorld.mts';
import { mkDescriptor, mkProject } from '../../../__mocks__/campaign-fixtures';

const T0 = '2026-12-06T10:00:00.000Z';
const BAD: unknown[] = [undefined, null, '', 'critical', 'INFO ', 'WARNING', 'NONE', 'constructor', '__proto__', 'toString', 7, {}, ['HIGH']];
const cid = `cmp_${'a'.repeat(32)}`;

describe('shared severity module', () => {
  it('has exactly the five severities in descending order and each is the identity through parse/classify/require', () => {
    expect([...SEVERITIES]).toEqual(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);
    for (const s of SEVERITIES) { expect(isSeverity(s)).toBe(true); expect(parseSeverity(s)).toBe(s); expect(classifySeverity(s)).toBe(s); expect(requireSeverity(s)).toBe(s); }
    expect(SEVERITIES.map(severityRank)).toEqual([4, 3, 2, 1, 0]);
    expect(SEVERITIES.map(severityOrderIndex)).toEqual([0, 1, 2, 3, 4]);
    expect([...SEVERITIES].reverse().sort(compareSeverity)).toEqual([...SEVERITIES]);
    expect(maxSeverity('LOW', 'HIGH')).toBe('HIGH');
  });
  it('an unknown or malformed value is never INFO: rejected by requireSeverity, the UNKNOWN_SEVERITY marker by classify, ordered as MEDIUM', () => {
    for (const b of BAD) {
      expect(isSeverity(b)).toBe(false); expect(parseSeverity(b)).toBeNull(); expect(classifySeverity(b)).toBe(UNKNOWN_SEVERITY);
      expect(() => requireSeverity(b)).toThrow('SEVERITY_INVALID');
      expect(severityRank(b)).toBe(severityRank('MEDIUM')); expect(severityRank(b)).toBeGreaterThan(severityRank('LOW')); expect(severityRank(b)).toBeLessThan(severityRank('HIGH'));
    }
  });
});

describe('every severity through every hop (identity)', () => {
  it('rule catalogue / prioritise: the severity of each rule survives and ordering follows the shared rank', () => {
    const fs = SEVERITIES.map((s, i) => ({ fingerprint: `fp${i}`, ruleId: 'X', severity: s })) as never[];
    expect(prioritise([...fs].reverse()).map((f: { severity: string }) => f.severity)).toEqual([...SEVERITIES]);
    for (const r of Object.values(RISK_RULES)) expect(isSeverity(r.severity)).toBe(true);
  });
  it('policy vocabulary equals the shared vocabulary', () => { expect([...REMEDIATION_SEVERITIES]).toEqual([...SEVERITIES]); });
  it('campaign descriptor schema accepts each severity and refuses an unknown one', () => {
    for (const s of SEVERITIES) expect(validateDescriptor(mkDescriptor({ projects: [mkProject('10001')], findings: [{ findingId: 'FND_0001', type: 'PUBLIC_PROJECT_ACCESS', severity: s, projectIds: ['10001'] }], siteAdministrators: null } as never) as never).ok).toBe(true);
    for (const b of ['INFORMATIONAL', 'critical', '', 'WARNING']) expect(validateDescriptor(mkDescriptor({ projects: [mkProject('10001')], findings: [{ findingId: 'FND_0001', type: 'PUBLIC_PROJECT_ACCESS', severity: b, projectIds: ['10001'] }], siteAdministrators: null } as never) as never).ok).toBe(false);
  });
  it('priority index entry and shard: identity per severity; an invalid stored value is the UNKNOWN marker and a shard with a foreign severity is refused (reader falls back to the records)', () => {
    for (const s of SEVERITIES) {
      const e = priorityEntryOf({ rootRecordId: 'rvw_x', itemKey: 'fnd:F:1', itemType: 'FINDING_ON_PROJECT', projectId: '1', reviewable: true, notReviewableReasons: [], evidenceSupport: { findingId: 'F', severity: s } });
      expect(e.severity).toBe(s);
      const text = buildShard(cid, 'h'.repeat(64), 0, [e]);
      expect(parseShard(text, cid, 'h'.repeat(64), 0, ['rvw_x'])?.[0].severity).toBe(s);
    }
    for (const b of BAD.filter(x => x !== undefined)) {
      const e = priorityEntryOf({ rootRecordId: 'rvw_x', itemKey: 'fnd:F:1', itemType: 'FINDING_ON_PROJECT', projectId: '1', reviewable: true, notReviewableReasons: [], evidenceSupport: { findingId: 'F', severity: b as never } });
      expect(e.severity).toBe(UNKNOWN_SEVERITY);
      expect(parseShard(buildShard(cid, 'h'.repeat(64), 0, [e]), cid, 'h'.repeat(64), 0, ['rvw_x'])?.[0].severity).toBe(UNKNOWN_SEVERITY);
    }
    const foreign = buildShard(cid, 'h'.repeat(64), 0, [{ reviewItemId: 'rvw_x', findingId: 'F', projectId: '1', severity: 'WARNING', exposure: 0, reviewable: true, notReviewableReasons: [] }]);
    expect(parseShard(foreign, cid, 'h'.repeat(64), 0, ['rvw_x'])).toBeNull();
  });
  it('ANY_LOGGED_IN_BROWSE: new items are MEDIUM (catalogue), items created earlier keep the frozen legacy HIGH, a stamped value wins over the table', () => {
    expect(ITEM_TYPE_SEVERITY.PROJECT_ANY_LOGGED_IN_BROWSE).toBe('MEDIUM'); expect(LEGACY_ITEM_TYPE_SEVERITY.PROJECT_ANY_LOGGED_IN_BROWSE).toBe('HIGH'); expect(ITEM_TYPE_SEVERITY.PROJECT_PUBLIC_BROWSE).toBe('HIGH');
    const base = { rootRecordId: 'rvw_x', itemKey: 'alb:1', itemType: 'PROJECT_ANY_LOGGED_IN_BROWSE', projectId: '1', reviewable: true, notReviewableReasons: [], evidenceSupport: {} };
    expect(priorityEntryOf(base).severity).toBe('HIGH');                                             // stored item without a stamp: historical classification preserved
    expect(priorityEntryOf({ ...base, assessedSeverity: 'MEDIUM' }).severity).toBe('MEDIUM');         // new item
    expect(priorityEntryOf({ ...base, assessedSeverity: 'MEDIUM' }).exposure).toBe(3);                // exposure (the priority tiebreaker) is unchanged and separate from severity
  });
  it('exceptions ledger and view: each severity is stored identically; an unknown severity is REJECTED (INVALID), never ledgered as INFO', () => {
    const ref = { snapshotId: 's1', contentHash: 'c'.repeat(64), hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: T0, coverage: { legacy: false, overall: 'COMPLETE', datasets: Object.fromEntries(COVERAGE_DATASETS.map(d => [d, 'COMPLETE'])), projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } } as never;
    const obs = (sev: unknown) => ({ runId: 'r1', observedAtUtc: T0, evidence: ref, comparison: 'NOT_COMPARABLE', coverage: { state: 'COMPLETE', unknownScopes: [] }, evaluatedScopes: [], passingCount: 0,
      findings: [{ findingId: 'FND_X', projectId: '200', severity: sev, exposure: 1, facts: {}, deadlineUtc: null, limitationKeys: [] }] }) as never;
    for (const s of SEVERITIES) {
      const r = applyObservation(emptyLedger(), obs(s)); expect([r.status, ...r.reasons]).toEqual(['APPLIED']);
      { expect(Object.values(r.ledger.entries).map((e: { severity: string }) => e.severity)).toEqual([s]); expect(buildExceptionsView(r.ledger).actionable.every(i => i.severity === s)).toBe(true); }
    }
    for (const b of BAD) { const r = applyObservation(emptyLedger(), obs(b)); expect(r.status).toBe('INVALID'); expect(Object.keys(r.ledger.entries)).toEqual([]); }
  });
  it('reporting: risk pages order every severity by the shared rank and put an unknown severity with MEDIUM (never last as INFO, never first)', () => {
    const mk = (s: string, i: number): RiskRowDto => ({ riskId: `r${i}`, findingId: `F${i}`, projectId: '1', severity: s as never, status: 'RISK_OPEN', firstSeenUtc: T0, lastSeenUtc: T0, snapshotsPresent: 1, evidence: { snapshotId: 's', contentHash: 'c'.repeat(64) } as never });
    const rows = [...SEVERITIES, 'BOGUS'].reverse().map(mk);
    const p = pageRisks(rows, { limit: 20 }); expect(p.ok).toBe(true);
    const order = (p as { page: { items: RiskRowDto[] } }).page.items.map(r => r.severity);
    expect(order.slice(0, 2)).toEqual(['CRITICAL', 'HIGH']); expect(order.slice(2, 4).sort()).toEqual(['BOGUS', 'MEDIUM']); expect(order.slice(4)).toEqual(['LOW', 'INFO']);
    for (const s of SEVERITIES) { const f = pageRisks(rows, { limit: 20 }, { severity: s }); expect((f as { page: { items: RiskRowDto[] } }).page.items.map(r => r.severity)).toEqual([s]); }
  });
  it('health queue: each non-informational severity yields its own queue entry; an unrecognised severity yields a data-quality entry (not dropped)', () => {
    const q = (by: Record<string, number>) => healthQueue({ run: { collectedAtMs: 0, datasetStates: {} }, findingsBySeverity: by, projectsNotEvaluated: 0, sharedSchemes: [], accounts: null, inventory: null, nowMs: 0 } as never).map((x: { title: string }) => x.title);
    for (const s of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']) expect(q({ [s]: 3 })).toContain(`3 ${s.toLowerCase()}-severity access finding(s)`);
    expect(q({ BOGUS: 2 }).join('|')).toContain('2 access finding(s) with an unrecognised severity');
    expect(q({ INFO: 2 }).join('|')).not.toContain('severity');
  });
  it('evidence pack observation: CRITICAL/HIGH/MEDIUM and an unknown severity are ATTENTION; LOW and INFO are INFO', () => {
    const snap = (sev: unknown) => ({ snapshotId: 's', collection: { usersComplete: true, projectsComplete: true, collectedAtUtc: T0, durationMs: 1, usersPages: 1, projectsPages: 1, jiraCalls: 1 }, userBreakdown: { inactive: 0, atlassian: 1, customer: 0, app: 0, other: 0 }, totals: { totalUsers: 1, activeUsers: 1 },
      projectInventory: [], evaluation: { globalAdmins: 'EVALUATED_BY_GROUP_NAME' }, exposure: { globalAdminCount: 1 },
      accessGrants: { status: 'EVALUATED', schemesRead: 1, projectsEvaluated: 1, projectsFailed: 0, jiraCalls: 1, projects: [], groupProjectAccess: [], limitations: [], findings: [{ id: 'F_ID', type: 'F_ID', severity: sev, title: 'T', detected: 'D', appliesTo: [], why: 'w', evidence: [], limitations: [], investigate: 'i' }] } });
    const att = (sev: unknown) => (buildEvidenceDocument(snap(sev), { generatedAtUtc: T0, appVersion: 'x', buildSha: 'x' }).observations as Array<{ id: string; severity: string }>).find(o => o.id === 'F_ID')?.severity;
    expect(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'].map(att)).toEqual(['ATTENTION', 'ATTENTION', 'ATTENTION', 'INFO', 'INFO']);
    expect(att('BOGUS')).toBe('ATTENTION'); expect(att(undefined)).toBe('ATTENTION');
  });
  it('remediation list: each severity keeps its identity and order (cursor-paginated); ordering keys are unchanged for known severities', async () => {
    const by: Record<string, string> = { FND_0000: 'INFO', FND_0001: 'LOW', FND_0002: 'MEDIUM', FND_0003: 'HIGH', FND_0004: 'CRITICAL' };
    const w = await listWorld(5, (id) => by[id] ?? 'MEDIUM'); const r = await w.call(); expect(r.result.ok).toBe(true);
    expect(r.result.data.rows.map((x: { severity: string }) => x.severity)).toEqual(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);
    expect(r.result.data.coverage.unknownSeverity).toBe(0); expect(r.result.data.coverage.complete).toBe(true);
  });
});
