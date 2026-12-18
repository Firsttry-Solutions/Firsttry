/**
 * Runtime E2: governance cross-references recomputed by the offline verifier (format 5): sign-off references (approval target), exception/remediation/verification
 * references, per-item sequence continuity and lineage shape. Packs are built by the REAL Lane 4 builder from records with the real payload reference shapes
 * (tests/support/reporting/fixtures.mts) and then forged with records that are individually valid (hash and id correct) but wrong as a set.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { buildPackV5, type EnterpriseInputs } from '../../../../src/domain/enterprise/reporting/packFormat5';
import { generateTenant } from '../../../support/scale/index.mts';
import { A1, A2, govRec, governanceInputs, itemId, packInput, refOf, sha } from '../../../support/reporting/fixtures.mts';
import { makeDeterministicZip } from '../../../../src/zip/deterministicZip';
import { canonicalJson as packCanon, sha256 } from '../../../../src/export/evidencePack';
import type { GovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer) => { ok: boolean; failures: string[]; fields?: any };
let readZip: (b: Buffer) => { entries: Map<string, Buffer>; failures: string[] };
const tenant = generateTenant('small');
let small: ReturnType<typeof packInput>;
const T = (h: number, m = 0) => `2026-12-02T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const build = (edit: (g: EnterpriseInputs) => EnterpriseInputs) => { const r = buildPackV5({ ...small.input, enterprise: edit(governanceInputs()) }, small.run.reader); if (!r.ok) throw new Error('builder refused: ' + r.errors.join()); return r.value; };
const codes = (z: Buffer) => verify(z).failures.map(f => f.split(':')[0]);
const builderErrors = (decisions: GovernanceRecord[]) => { const r = buildPackV5({ ...small.input, enterprise: { ...governanceInputs(), decisions } }, small.run.reader); return r.ok ? [] : r.errors; };
const text = (z: Buffer) => verify(z).failures.join(' | ');
const rezip = (files: Record<string, Buffer | string>) => Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: Buffer.from(files[path] as any) }))));
function reseal(files: Record<string, Buffer>, edit: (ent: any) => void): Buffer {
  const ent = JSON.parse(files['enterprise.json'].toString()); edit(ent);
  const next = { ...files, 'enterprise.json': Buffer.from(JSON.stringify(ent, null, 2) + '\n') };
  const m = JSON.parse(files['manifest.json'].toString()); m.enterpriseCanonicalSha256 = sha256(packCanon(ent));
  m.files = m.files.map((f: any) => (next[f.path] ? { ...f, bytes: next[f.path].length, sha256: sha256(next[f.path]) } : f));
  return rezip({ ...next, 'manifest.json': Buffer.from(JSON.stringify(m, null, 2) + '\n') });
}
/** Payload with undefined values dropped, so a test can remove a field by setting it to undefined. */
const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const decision = (i: number, key: string, at: string, seq: number, supersedes: GovernanceRecord | null = null, who = A1, extra: Record<string, unknown> = {}) =>
  govRec('DECISION', ['d', key], at, who, defined({ payloadVersion: 1, reviewItemId: itemId(i), findingId: 'PUBLIC_PROJECT_ACCESS', projectId: String(10000 + i), sequence: seq, outcome: 'REMEDIATION_PLANNED', ...extra }), supersedes);
const approval = (d: GovernanceRecord, key: string, at: string, over: Record<string, unknown> = {}, who = A2) =>
  govRec('APPROVAL', ['a', key], at, who, { payloadVersion: 1, outcome: 'APPROVED', target: { kind: 'DECISION', recordId: d.recordId, contentHash: d.contentHash }, reviewItemId: (d.payload as any).reviewItemId, campaignId: null, reasonCode: null, reason: null, separation: 'SEPARATED', independentApprovalEstablished: true, ...over }, null);

beforeAll(async () => {
  const mod: any = await import('../../../../tools/verify_evidence_pack.mjs'); verify = mod.verifyPack; readZip = mod.readZip;
  small = packInput(tenant);
});

describe('baseline: fixtures carry the real reference shapes and verify', () => {
  it('the default pack verifies and its approvals name {kind, recordId, contentHash}', () => {
    const p = build(g => g);
    expect(verify(p.zip)).toMatchObject({ ok: true, failures: [] });
    const ent = JSON.parse(p.files['enterprise.json'].toString());
    for (const a of ent.approvals) expect(Object.keys(a.payload.target).sort()).toEqual(['contentHash', 'kind', 'recordId']);
  });
  it('a chain of decisions on one item with proper sequence and supersedes verifies', () => {
    const d1 = decision(5, 'x1', T(9), 1), d2 = decision(5, 'x2', T(9, 5), 2, d1), d3 = decision(5, 'x3', T(9, 10), 3, d2);
    const p = build(g => ({ ...g, decisions: [...g.decisions, d1, d2, d3].sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? -1 : a.createdAtUtc > b.createdAtUtc ? 1 : a.recordId < b.recordId ? -1 : 1)) }));
    expect(verify(p.zip)).toMatchObject({ ok: true, failures: [] });
  });
});

describe('sign-off references: every approval target must exist in the pack decisions with the same content hash', () => {
  it('a target that is not in the pack: SIGNOFF_TARGET_NOT_IN_PACK', () => {
    const ghost = decision(7, 'ghost', T(8), 1);
    const p = build(g => ({ ...g, approvals: [...g.approvals, approval(ghost, 'ghost', T(10, 30))] }));
    expect(codes(p.zip)).toContain('SIGNOFF_TARGET_NOT_IN_PACK');
  });
  it('a target with a different content hash: SIGNOFF_TARGET_HASH_MISMATCH', () => {
    const p = build(g => ({ ...g, approvals: g.approvals.map((a, i) => (i === 0 ? govRec('APPROVAL', ['a', '0'], a.createdAtUtc, A2, { ...(a.payload as any), target: { ...(a.payload as any).target, contentHash: sha('other') } }) : a)) }));
    expect(codes(p.zip)).toContain('SIGNOFF_TARGET_HASH_MISMATCH');
  });
  it('a decision re-hashed after an edit (valid on its own) no longer matches the approval that was given for the original', () => {
    const edited = governanceInputs().decisions[0];
    const forged = decision(0, '0', edited.createdAtUtc, 1, null, A1, { outcome: 'ACCEPT_RISK' });
    expect(forged.recordId).toBe(edited.recordId); expect(forged.contentHash).not.toBe(edited.contentHash);
    const p = build(g => ({ ...g, decisions: [forged, ...g.decisions.slice(1)] }));
    expect(codes(p.zip)).toContain('SIGNOFF_TARGET_HASH_MISMATCH');
  });
  it('a target that is malformed (missing hash, unknown kind, extra key, the pre-target shape) is refused: SIGNOFF_TARGET_MALFORMED', () => {
    const d = governanceInputs().decisions[0];
    for (const target of [{ kind: 'DECISION', recordId: d.recordId }, { kind: 'OTHER', recordId: d.recordId, contentHash: d.contentHash }, { kind: 'DECISION', recordId: d.recordId, contentHash: d.contentHash, x: 1 }, undefined]) {
      const payload: any = { ...(governanceInputs().approvals[0].payload as any), target }; if (target === undefined) { delete payload.target; payload.decisionRecordId = d.recordId; }
      const p = build(g => ({ ...g, approvals: [govRec('APPROVAL', ['a', '0'], g.approvals[0].createdAtUtc, A2, payload), ...g.approvals.slice(1)] }));
      expect(codes(p.zip), JSON.stringify(target)).toContain('SIGNOFF_TARGET_MALFORMED');
    }
  });
  it('an approval whose review item differs from its decision, or that predates it: SIGNOFF_ITEM_MISMATCH, SIGNOFF_BEFORE_TARGET', () => {
    const g0 = governanceInputs();
    const other = build(g => ({ ...g, approvals: [govRec('APPROVAL', ['a', '0'], g0.approvals[0].createdAtUtc, A2, { ...(g0.approvals[0].payload as any), reviewItemId: itemId(9) }), ...g0.approvals.slice(1)] }));
    expect(codes(other.zip)).toContain('SIGNOFF_ITEM_MISMATCH');
    const early = build(g => ({ ...g, approvals: [approval(g0.decisions[0], '0', '2026-12-02T09:00:00.000Z'), ...g0.approvals.slice(1)] }));
    expect(codes(early.zip)).toContain('SIGNOFF_BEFORE_TARGET');
  });
  it('an independence claim contradicted by the pack-local actor labels (same actor decided and approved): SIGNOFF_SEPARATION_CONTRADICTED', () => {
    const g0 = governanceInputs();
    const p = build(g => ({ ...g, approvals: [approval(g0.decisions[0], '0', g0.approvals[0].createdAtUtc, {}, A1), ...g0.approvals.slice(1)] }));
    expect(codes(p.zip)).toContain('SIGNOFF_SEPARATION_CONTRADICTED');
    const single = build(g => ({ ...g, approvals: [approval(g0.decisions[0], '0', g0.approvals[0].createdAtUtc, { separation: 'SINGLE_ADMIN', independentApprovalEstablished: false }, A1), ...g0.approvals.slice(1)] }));
    expect(verify(single.zip).ok).toBe(true);
  });
  it('flags that disagree: SIGNOFF_FLAGS_INCONSISTENT', () => {
    const g0 = governanceInputs();
    const p = build(g => ({ ...g, approvals: [approval(g0.decisions[0], '0', g0.approvals[0].createdAtUtc, { separation: 'SINGLE_ADMIN', independentApprovalEstablished: true }), ...g0.approvals.slice(1)] }));
    expect(codes(p.zip)).toContain('SIGNOFF_FLAGS_INCONSISTENT');
  });
  it('a campaign sign-off target is accepted only when the campaign record is named in the review scope, and is reported as not verifiable (its content is not in the pack)', () => {
    const cmp = `cmp_${sha('campaign-1').slice(0, 32)}`;
    const signoff = govRec('APPROVAL', ['a', 'cmp1'], T(13), A2, { payloadVersion: 1, outcome: 'APPROVED', target: { kind: 'CAMPAIGN_SIGNOFF', recordId: cmp, contentHash: sha('campaign-content') }, reviewItemId: null, campaignId: cmp, reasonCode: null, reason: null, separation: 'SINGLE_ADMIN', independentApprovalEstablished: false });
    const listed = build(g => ({ ...g, approvals: [...g.approvals, signoff], reviewScope: { ...g.reviewScope, campaignRecordIds: [cmp] } }));
    const r = verify(listed.zip); expect(r).toMatchObject({ ok: true, failures: [] });
    expect(r.fields.notVerified.map((f: any) => f.id)).toContain('CAMPAIGN_SIGNOFF_TARGET_CONTENT');
    const unlisted = build(g => ({ ...g, approvals: [...g.approvals, signoff] }));
    expect(codes(unlisted.zip)).toContain('SIGNOFF_TARGET_NOT_IN_PACK');
  });
  it('a pack without any campaign sign-off does not list the campaign-content limitation', () => {
    expect(verify(build(g => g).zip).fields.notVerified.map((f: any) => f.id)).not.toContain('CAMPAIGN_SIGNOFF_TARGET_CONTENT');
  });
});

describe('exception, remediation and verification references resolve', () => {
  const g0 = governanceInputs();
  const exc = (over: Record<string, unknown>, key = 'x') => govRec('EXCEPTION', ['e', key], T(14), A1, defined({ ...(g0.exceptions[0].payload as any), ...over }));
  const withExc = (e: GovernanceRecord) => build(g => ({ ...g, exceptions: [...g.exceptions, e].sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? -1 : a.createdAtUtc > b.createdAtUtc ? 1 : a.recordId < b.recordId ? -1 : 1)) }));
  it('exception decision or approval not in the pack, with another hash, or malformed', () => {
    const ghost = decision(8, 'g8', T(8), 1), gap = approval(ghost, 'g8', T(8, 1));
    expect(codes(withExc(exc({ decision: refOf(ghost) })).zip)).toContain('LEDGER_REF_NOT_IN_PACK');
    expect(codes(withExc(exc({ approval: refOf(gap) })).zip)).toContain('LEDGER_REF_NOT_IN_PACK');
    expect(codes(withExc(exc({ decision: { ...refOf(g0.decisions[1]), contentHash: sha('z') } })).zip)).toContain('LEDGER_REF_HASH_MISMATCH');
    expect(codes(withExc(exc({ approval: { recordId: g0.approvals[1].recordId } })).zip)).toContain('LEDGER_REF_MALFORMED');
    expect(codes(withExc(exc({ decision: undefined })).zip)).toContain('LEDGER_REF_MALFORMED');
  });
  it('an exception whose approval does not cover its decision, or was not an approval: EXCEPTION_APPROVAL_DOES_NOT_COVER_DECISION, EXCEPTION_APPROVAL_NOT_APPROVED', () => {
    expect(codes(withExc(exc({ approval: refOf(g0.approvals[0]) })).zip)).toContain('EXCEPTION_APPROVAL_DOES_NOT_COVER_DECISION');
    const rejected = approval(g0.decisions[1], 'rej', T(10, 40), { outcome: 'REJECTED', separation: 'NOT_APPLICABLE', independentApprovalEstablished: false, reason: 'Not acceptable for this project.' });
    const p = build(g => ({ ...g, approvals: [...g.approvals, rejected], exceptions: [...g.exceptions, exc({ approval: refOf(rejected) })] }));
    expect(codes(p.zip)).toContain('EXCEPTION_APPROVAL_NOT_APPROVED');
  });
  it('a record that names an earlier exception as renewed but does not supersede it: EXCEPTION_RENEWAL_NOT_SUPERSEDING; a revocation without a superseded record', () => {
    expect(codes(withExc(exc({ renewsRecordId: g0.exceptions[0].recordId })).zip)).toContain('EXCEPTION_RENEWAL_NOT_SUPERSEDING');
    expect(codes(build(g => ({ ...g, exceptions: [...g.exceptions, exc({ revoked: true })] })).zip)).toContain('EXCEPTION_REVOKE_WITHOUT_SUPERSEDES');
  });
  it('remediation decision or verification references that do not resolve; verification remediation or prior reference that does not resolve', () => {
    const rem = (over: Record<string, unknown>, key: string) => govRec('REMEDIATION', ['r', key], T(15), A1, { ...(g0.remediation[0].payload as any), sequence: 1, ...over });
    const ghost = decision(8, 'g8', T(8), 1);
    expect(codes(build(g => ({ ...g, remediation: [...g.remediation, rem({ reviewItemId: itemId(8), decision: refOf(ghost) }, 'a')] })).zip)).toContain('LEDGER_REF_NOT_IN_PACK');
    expect(codes(build(g => ({ ...g, remediation: [...g.remediation, rem({ reviewItemId: itemId(1), decision: { ...refOf(g0.decisions[1]), contentHash: sha('y') } }, 'b')] })).zip)).toContain('LEDGER_REF_HASH_MISMATCH');
    expect(codes(build(g => ({ ...g, remediation: [...g.remediation, rem({ reviewItemId: itemId(1), decision: refOf(g0.decisions[1]), verification: { recordId: `ver_${sha('v').slice(0, 32)}`, contentHash: sha('v') } }, 'c')] })).zip)).toContain('LEDGER_REF_NOT_IN_PACK');
    const ver = (over: Record<string, unknown>, key: string) => govRec('VERIFICATION', ['v', key], T(16), A1, { ...(g0.verifications[0].payload as any), ...over });
    expect(codes(build(g => ({ ...g, verifications: [...g.verifications, ver({ reviewItemId: itemId(1), remediation: { recordId: `rem_${sha('r').slice(0, 32)}`, contentHash: sha('r') } }, 'a')] })).zip)).toContain('LEDGER_REF_NOT_IN_PACK');
    expect(codes(build(g => ({ ...g, verifications: [...g.verifications, ver({ reviewItemId: itemId(1), remediation: null, priorVerification: { recordId: `ver_${sha('p').slice(0, 32)}`, contentHash: sha('p') } }, 'b')] })).zip)).toContain('LEDGER_REF_NOT_IN_PACK');
  });
});

describe('ledger sequence and lineage continuity (previous pointers, no gaps, no forks, no duplicates)', () => {
  const sortRecs = (l: GovernanceRecord[]) => [...l].sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? -1 : a.createdAtUtc > b.createdAtUtc ? 1 : a.recordId < b.recordId ? -1 : 1));
  const withDecisions = (...ds: GovernanceRecord[]) => build(g => ({ ...g, decisions: sortRecs([...g.decisions, ...ds]) }));
  it('a duplicated sequence number within an item: LEDGER_SEQUENCE_DUPLICATE', () => {
    const d1 = decision(5, 's1', T(9), 1), d2 = decision(5, 's2', T(9, 5), 1, d1);
    expect(codes(withDecisions(d1, d2).zip)).toContain('LEDGER_SEQUENCE_DUPLICATE');
  });
  it('a gap in the sequence (1, 3): LEDGER_SEQUENCE_GAP', () => {
    const d1 = decision(5, 's1', T(9), 1), d3 = decision(5, 's3', T(9, 5), 3, d1);
    expect(codes(withDecisions(d1, d3).zip)).toContain('LEDGER_SEQUENCE_GAP');
  });
  it('a pack that starts after the first record of an item (sequence 2 present, its predecessor dropped): the dangling previous pointer is refused', () => {
    const d1 = decision(5, 's1', T(9), 1), d2 = decision(5, 's2', T(9, 5), 2, d1);
    const files: Record<string, Buffer> = {}; readZip(withDecisions(d1, d2).zip).entries.forEach((v, k) => { files[k] = v; });
    const dropped = reseal(files, e => { e.decisions = e.decisions.filter((r: any) => r.recordId !== d1.recordId); });
    expect(text(dropped)).toMatch(/supersedes target missing in the pack/);
    expect(builderErrors(sortRecs([d2]))).toEqual(['LINEAGE_INVALID:decisions']);
  });
  it('sequence numbers that go backwards in creation order: LEDGER_SEQUENCE_ORDER', () => {
    const d1 = decision(5, 's1', T(9), 2), d2 = decision(5, 's2', T(9, 5), 1, d1);
    expect(codes(withDecisions(d1, d2).zip)).toEqual(expect.arrayContaining(['LEDGER_SEQUENCE_ORDER']));
  });
  it('sequence 1 that supersedes something, or sequence 2 that does not supersede sequence 1: LEDGER_SEQUENCE_LINK', () => {
    const a = decision(5, 's1', T(9), 1), b = decision(5, 's2', T(9, 5), 2, null);
    expect(codes(withDecisions(a, b).zip)).toContain('LEDGER_SEQUENCE_LINK');
    const c = decision(6, 't1', T(9), 1), d = decision(6, 't2', T(9, 5), 2, c), e = decision(6, 't3', T(9, 10), 3, null);
    expect(codes(withDecisions(c, d, e).zip)).toEqual(expect.arrayContaining(['LEDGER_SEQUENCE_LINK']));
  });
  it('a missing, non-integer or zero sequence, or a missing review item: LEDGER_SEQUENCE_MALFORMED', () => {
    for (const extra of [{ sequence: undefined }, { sequence: 1.5 }, { sequence: 0 }, { reviewItemId: 'item-1' }]) {
      const d = decision(5, 'm1', T(9), 1, null, A1, extra as any);
      expect(codes(withDecisions(d).zip), JSON.stringify(extra)).toContain('LEDGER_SEQUENCE_MALFORMED');
    }
  });
  it('remediation sequences are checked the same way', () => {
    const base = governanceInputs().remediation[0];
    const r3 = govRec('REMEDIATION', ['r', 'q2'], T(15, 30), A1, { ...(base.payload as any), sequence: 3 }, base);
    expect(codes(build(g => ({ ...g, remediation: [base, r3] })).zip)).toContain('LEDGER_SEQUENCE_GAP');
    const r2 = govRec('REMEDIATION', ['r', 'q3'], T(15, 30), A1, { ...(base.payload as any), sequence: 2 }, base);
    expect(verify(build(g => ({ ...g, remediation: [base, r2] })).zip)).toMatchObject({ ok: true, failures: [] });
  });
  it('two roots for one item (parallel lineages): LEDGER_MULTIPLE_ROOTS; a pointer into another item: LEDGER_LINEAGE_CROSS_ITEM', () => {
    const g0 = governanceInputs();
    const second = govRec('EXCEPTION', ['e', 'parallel'], '2026-12-02T11:30:00.000Z', A1, { ...(g0.exceptions[0].payload as any) });
    expect(codes(build(g => ({ ...g, exceptions: sortRecs([...g.exceptions, second]) })).zip)).toContain('LEDGER_MULTIPLE_ROOTS');
    const cross = govRec('EXCEPTION', ['e', 'cross'], '2026-12-04T11:00:00.000Z', A1, { ...(g0.exceptions[0].payload as any), reviewItemId: itemId(0), decision: refOf(g0.decisions[0]), approval: refOf(g0.approvals[0]), renewsRecordId: g0.exceptions[1].recordId }, g0.exceptions[1]);
    expect(codes(build(g => ({ ...g, exceptions: [...g.exceptions, cross] })).zip)).toContain('LEDGER_LINEAGE_CROSS_ITEM');
  });
  it('a fork (two records superseding the same predecessor), a duplicated record and a dropped predecessor are refused (existing checks stay)', () => {
    const p = build(g => g);
    const files: Record<string, Buffer> = {}; readZip(p.zip).entries.forEach((v, k) => { files[k] = v; });
    const fork = reseal(files, e => { const x = { ...e.exceptions[1], recordId: e.exceptions[1].recordId }; e.exceptions.push(x); });
    expect(text(fork)).toMatch(/duplicate record id/);
    const dropped = reseal(files, e => { e.exceptions = [e.exceptions[1]]; });
    expect(text(dropped)).toMatch(/supersedes target missing in the pack/);
  });
});
