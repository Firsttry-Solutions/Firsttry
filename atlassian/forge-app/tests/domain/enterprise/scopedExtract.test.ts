import { describe, it, expect } from 'vitest';
import { buildScopedExtract, planScopedExtract, type ScopedSources } from '../../../src/domain/enterprise/reporting/scopedExtract';
import { scopeFromGrant, type GrantLike } from '../../../src/domain/enterprise/exportScope';

const rec = (id: string, projectId: string | null, campaignId: string | null): any => ({ schemaVersion: 1, kind: 'DECISION', recordId: id, idempotencyKey: id, createdAtUtc: '2026-01-01T00:00:00.000Z', supersedes: null, actor: { kind: 'PSEUDONYM', ref: 'ap1_aaaaaaaaaaaaaaaa' }, payload: { ...(projectId ? { projectId } : {}), ...(campaignId ? { campaignId } : {}) }, contentHash: 'h'.repeat(64) });
const ev = (id: string): any => ({ eventId: id, occurredAtUtc: '2026-01-01T00:00:00.000Z', kind: 'K', actor: { kind: 'PSEUDONYM', ref: 'ap1_bbbbbbbbbbbbbbbb' }, capability: null, outcome: 'ALLOWED', subjectRef: null, evidenceContentHash: null, reasonCode: null });
const grant = (over: Partial<GrantLike> = {}): GrantLike => ({ grantId: 'ag_1', tenantId: 't', classes: ['PACKS', 'AUDIT_HISTORY'], campaigns: [], exportAllowed: true, grantedAtMs: 1, expiresAtMs: 9e12, revokedAtMs: null, ...over });
const src = (decisions: any[], audit: any[] = []): ScopedSources => ({ decisions, approvals: [], exceptions: [], verifications: [], remediation: [rec('r1', 'P', 'cmp_a')], audit, snapshotEvidence: { secret: 'snap' }, packInventory: { exportableRunRef: 'run-1' }, generatedAtUtc: '2026-01-02T00:00:00.000Z' });
const text = (x: ReturnType<typeof buildScopedExtract>) => x.files['scoped-extract.json'].toString('utf8');

describe('scoped extract', () => {
  it('class scope: out-of-class sections are absent from the bytes and the manifest says so; actors never appear', () => {
    const x = buildScopedExtract(scopeFromGrant(grant())!, src([rec('d1', 'P', 'cmp_a')]));
    expect(text(x)).not.toMatch(/snap|r1|ap1_|actor/);
    const s = (n: string) => x.manifest.sections.find((q) => q.section === n)!;
    expect(s('snapshotEvidence')).toMatchObject({ status: 'ABSENT', reason: 'CLASS_NOT_IN_SCOPE' }); expect(s('remediation')).toMatchObject({ status: 'ABSENT' });
    expect(s('decisions')).toMatchObject({ status: 'PRESENT', recordCount: 1 }); expect(s('packInventory')).toMatchObject({ status: 'PRESENT' });
  });
  it('campaign scope: filtered BEFORE counting; unattributable records are excluded; out-of-scope content does not move the plan hash, sizes or manifest digest (no metadata oracle)', () => {
    const sc = scopeFromGrant(grant({ classes: ['AUDIT_HISTORY'], campaigns: ['cmp_a'] }))!;
    const a = buildScopedExtract(sc, src([rec('d1', 'P', 'cmp_a'), rec('d2', 'P', 'cmp_b'), rec('d3', 'P', null)]));
    const b = buildScopedExtract(sc, src([rec('d1', 'P', 'cmp_a'), rec('d9', 'Q', 'cmp_z'), rec('d8', 'Q', 'cmp_y'), rec('d7', null, null)]));
    expect(a.manifest.sections.find((q) => q.section === 'decisions')).toMatchObject({ recordCount: 1 });
    expect(planScopedExtract(a)).toEqual(planScopedExtract(b)); expect(a.manifest.manifestDigest).toBe(b.manifest.manifestDigest);
    expect(text(a)).not.toMatch(/d2|d3|cmp_b/);
    // audit events have no verifiable attribution: excluded under a campaign scope, so a different number of them changes nothing
    expect(planScopedExtract(buildScopedExtract(sc, src([rec('d1', 'P', 'cmp_a')], [ev('e1'), ev('e2')])))).toEqual(planScopedExtract(a));
  });
  it('remediation history is UNKNOWN (viewer-authorised access unavailable), never an empty section; plan is deterministic and structurally valid', async () => {
    const x = buildScopedExtract(scopeFromGrant(grant({ classes: ['PACKS', 'REMEDIATION_HISTORY'] }))!, src([]));
    expect(x.manifest.sections.find((q) => q.section === 'remediationHistory')).toMatchObject({ status: 'UNKNOWN', recordCount: null, contentDigest: null });
    const p1 = planScopedExtract(x), p2 = planScopedExtract(buildScopedExtract(scopeFromGrant(grant({ classes: ['PACKS', 'REMEDIATION_HISTORY'] }))!, src([])));
    expect(p1).toEqual(p2); const { checkPlanStructure } = await import('../../../src/domain/enterprise/reporting/exportPlan');
    expect(p1.ok && checkPlanStructure(p1.plan)).toEqual([]);
  });
  it('only a FULL project/campaign scope with SNAPSHOTS gets the installation-wide snapshot evidence', () => {
    const full = buildScopedExtract(scopeFromGrant(grant({ classes: ['SNAPSHOTS', 'PACKS'] }))!, src([]));
    expect(text(full)).toContain('snap');
    const narrowed = buildScopedExtract(scopeFromGrant(grant({ classes: ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY'], campaigns: ['cmp_a'] }))!, src([]));
    expect(text(narrowed)).not.toContain('snap'); expect(narrowed.manifest.sections.find((q) => q.section === 'snapshotEvidence')).toMatchObject({ status: 'ABSENT', reason: 'SNAPSHOT_EVIDENCE_NOT_FILTERABLE_BY_SCOPE' });
  });
});
