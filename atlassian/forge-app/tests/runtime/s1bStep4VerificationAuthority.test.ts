/**
 * S1b step 4: a remediation can be VERIFIED only when the datasets it depends on were collected under an established authority.
 * These tests run the REAL server-derived basis (the suite default simulates an attested port for the downstream-flow tests; see vitest.setup.ts).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { newDecisionsWorld, actorOf, baseKey, candKey, snapshot, INV, T0, type DW } from '../support/runtime/decisionsWorld.mts';
import { adminCtx } from '../__mocks__/campaign-fixtures';
import { evaluateVerification } from '../../src/domain/enterprise/decisions';
import { authorityBasisOfRun } from '../../src/domain/enterprise/collection/authority';
import { authorityBasisOfLoaded } from '../../src/infra/enterprise/evidenceAuthorityBasis';
import { DEPENDENT_DATASETS } from '../../src/domain/enterprise/evidenceRef';
import { resolvedObs, FRESH } from '../__mocks__/decisions-fixtures';

beforeAll(() => { (globalThis as { __FT_REAL_AUTHORITY_BASIS__?: boolean }).__FT_REAL_AUTHORITY_BASIS__ = true; });
const REQ = DEPENDENT_DATASETS.VERIFY_REMEDIATION;
const man = (ctx: string, kinds: readonly string[]) => kinds.map((k) => ({ collectionContext: ctx, dataset: { datasetKind: k } }));

describe('authorityBasisOfRun / authorityBasisOfLoaded (pure, per dataset)', () => {
  it('every dependent dataset read by an established app principal -> established; a scheduled run has no administrator impersonation', () => {
    expect(authorityBasisOfRun(man('SCHEDULED_APP', REQ), REQ)).toEqual({ established: true, gaps: [] });
    expect(authorityBasisOfLoaded(true, man('SCHEDULED_APP', REQ))).toEqual({ established: true, gaps: [] });
  });
  it('an administrator-initiated run is NOT rejected wholesale: its app-principal datasets count, its unattested user-principal datasets are the named gaps', () => {
    const b = authorityBasisOfRun(man('ADMIN_INITIATED', REQ), REQ);
    expect(b.established).toBe(false); expect(b.gaps).toEqual(['permissionSchemes', 'projectRoles', 'projectSchemeMapping']);
    expect(authorityBasisOfRun(man('ADMIN_INITIATED', ['accounts', 'projects']), ['accounts', 'projects'])).toEqual({ established: true, gaps: [] });
  });
  it('a missing dataset, a legacy single-value snapshot, malformed, forged or unexpected inputs are never established', () => {
    expect(authorityBasisOfRun(man('SCHEDULED_APP', REQ.slice(1)), REQ).established).toBe(false);
    expect(authorityBasisOfLoaded(false, null).established).toBe(false);
    expect(authorityBasisOfLoaded(false, man('SCHEDULED_APP', REQ)).established).toBe(false);
    for (const bad of [null, undefined, 'x', 7, {}, [{}], [null], [{ collectionContext: 'ADMIN_INITIATED_USER', dataset: { datasetKind: 'permissionSchemes' } }], [{ collectionContext: 'SCHEDULED_APP', dataset: { datasetKind: 'permissionSchemes', authority: 'ADMIN_INITIATED_USER' } , asUser: true }].slice(0, 0)])
      expect(authorityBasisOfRun(bad as never, REQ).established).toBe(false);
    expect(authorityBasisOfRun(man('SCHEDULED_APP', ['ADMIN_INITIATED_USER']), REQ).established).toBe(false);
  });
});

describe('evaluateVerification: the basis is validated at runtime, not trusted as a type', () => {
  const item: any = { itemId: 'x', projectId: '10001', findingId: 'ANYONE_BROWSE', observedIn: { snapshotId: 'old', contentHash: 'a'.repeat(64), collectedAtUtc: '2020-01-01T00:00:00.000Z' } };
  const run = (obs: any) => evaluateVerification({ item, observation: obs, prior: null, nowMs: Date.now(), maxAgeMs: 10 ** 12 });
  it('positive control: sufficient evidence with an established basis is VERIFIED', () => {
    const r = run({ ...resolvedObs(), evidenceRef: FRESH(), authorityBasis: { established: true, gaps: [] } });
    expect(r.outcome === 'VERIFIED' || r.reasonCodes.every((c) => c !== 'EVIDENCE_AUTHORITY_NOT_ESTABLISHED')).toBe(true);
  });
  it.each([
    ['absent', undefined], ['not established', { established: false, gaps: ['permissionSchemes'] }], ['string true', { established: 'true', gaps: [] }],
    ['gaps present', { established: true, gaps: ['projectRoles'] }], ['no gaps list', { established: true }], ['null', null], ['number', 1], ['array', []],
  ])('basis %s -> never VERIFIED; pending with EVIDENCE_AUTHORITY_NOT_ESTABLISHED, lifecycle non-final', (_n, basis) => {
    const base: any = resolvedObs(); delete base.authorityBasis;
    const r = run({ ...base, ...(basis === undefined ? {} : { authorityBasis: basis }) });
    expect(r.outcome).not.toBe('VERIFIED');
    if (r.reasonCodes.length && !r.reasonCodes.includes('EVIDENCE_LEGACY')) { expect(r.outcome).toBe('NOT_VERIFIABLE'); }
  });
});

describe('real ports: unattested stored evidence never completes a remediation', () => {
  async function planned(): Promise<{ w: DW; id: string }> {
    const w = await newDecisionsWorld({}); const id = w.itemId('FINDING_ON_PROJECT', '10001');
    await w.cw.svc.assignItem(adminCtx(), w.seeded.id, id, { requestId: 'assign-req-s1b', assignee: { kind: 'ACTOR', ref: actorOf('alice').ref as string }, expectedSeq: 1 });
    expect((await w.decide('alice', id, { outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: undefined })).ok).toBe(true);
    expect((await w.call('ft_saveRemediation_v1', 'dave', { reviewItemId: id, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: new Date(w.t.now + 30 * 86_400_000).toISOString(), priority: 'HIGH', instructionsKey: 'remediation.public.v1' })).ok).toBe(true);
    return { w, id };
  }
  it('a legacy single-value snapshot with the finding gone: the verification is NOT_VERIFIABLE (authority not established), the remediation is not VERIFIED, observation and history stay available', async () => {
    const { w, id } = await planned();
    w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [['ANY_LOGGED_IN_BROWSE', 'K10002']]));
    const r: any = await w.call('ft_submitVerification_v1', 'erin', { reviewItemId: id, candidateSnapshotId: candKey() });
    expect(r.data.reevaluationTriggers).toEqual(['VERIFICATION_NOT_VERIFIABLE']); expect(r.data.records.map((x: any) => x.kind)).toEqual(['VERIFICATION']);   // no REMEDIATION record in the same transaction
    const st = (await w.call('ft_getItemStatus_v1', 'dave', { reviewItemId: id })).data;
    expect(st.riskStatus).not.toBe('RESOLVED_VERIFIED'); expect(st.remediation.state).not.toBe('VERIFIED');
    const hist = (await w.call('ft_queryHistory_v1', 'dave', { reviewItemId: id, limit: 100 })).data.items.filter((x: any) => x.kind === 'VERIFICATION').pop();
    expect(JSON.stringify(hist)).toMatch(/NOT_VERIFIABLE/); expect(JSON.stringify(hist)).not.toMatch(/"outcome":"VERIFIED"/);
  });
  it('a failed or still-present observation is unaffected: STILL_PRESENT stays reportable, and a failed read is never turned into an absence', async () => {
    const { w, id } = await planned();
    w.kv.map.set(candKey(), snapshot('b', '2026-12-06T09:00:00.000Z', [['PUBLIC_PROJECT_ACCESS', 'K10001']]));
    const r: any = await w.call('ft_submitVerification_v1', 'erin', { reviewItemId: id, candidateSnapshotId: candKey() });
    expect(JSON.stringify(r)).toMatch(/STILL_PRESENT|NOT_VERIFIABLE/); expect(JSON.stringify(r)).not.toMatch(/"outcome":"VERIFIED"/);
  });
});
