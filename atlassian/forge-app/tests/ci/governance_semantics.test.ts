/** Truthful score and control semantics: an unperformed check earns no credit and is not shown as PASS or as a failure. */
import { describe, it, expect } from 'vitest';
import { computeExecutiveMetrics } from '../../src/executive/governanceScore';
import { verifyChainLinks, GENESIS_HASH } from '../../src/governance/hashChain';

const NOW = new Date().toISOString();
const hash = 'a'.repeat(64);
// The exact state the owner saw: fresh snapshot, hash present, no drift records, no baseline, chain not verified.
const base = (over: any = {}) => ({ status: 'AVAILABLE', createdAtUtc: NOW, driftAcknowledgements: {}, governanceActions: [], enterpriseContract: { snapshots: [{ integrity: { value: hash } }] }, ...over });

describe('governance score semantics', () => {
  it('the owner-observed state is NOT 75: only the evaluated, passing check earns points; unevaluated checks earn none', () => {
    const m = computeExecutiveMetrics(base());
    expect(m.componentStates).toEqual({ snapshotFresh: 'PASS', driftClear: 'NOT_EVALUATED', reviewsClosed: 'FAIL', proofPresent: 'NOT_EVALUATED' });
    expect(m.governanceScore).toBe(25);
    expect(m.evaluatedPoints).toBe(50);
    expect(m.assessmentComplete).toBe(false);
    expect(m.auditReady).toBe(false);
  });
  it('missing evidence: nothing passes', () => {
    const m = computeExecutiveMetrics({ status: 'NO_SNAPSHOT' });
    expect(m.governanceScore).toBe(0);
    expect(m.componentStates.snapshotFresh).toBe('FAIL');
    expect(m.componentStates.proofPresent).toBe('FAIL'); // no hash at all
  });
  it('a hash alone is not assurance; verified chain earns the points; failed verification is a FAIL', () => {
    expect(computeExecutiveMetrics(base({ chainVerified: true })).componentStates.proofPresent).toBe('PASS');
    expect(computeExecutiveMetrics(base({ chainVerified: false })).componentStates.proofPresent).toBe('FAIL');
    expect(computeExecutiveMetrics(base({ chainVerified: null })).componentStates.proofPresent).toBe('NOT_EVALUATED');
  });
  it('drift is clear only when drift was evaluated; unacknowledged drift is a FAIL even without an explicit flag', () => {
    expect(computeExecutiveMetrics(base({ driftEvaluated: true })).componentStates.driftClear).toBe('PASS');
    expect(computeExecutiveMetrics(base({ driftEvaluated: true, driftAcknowledgements: { d1: null } })).componentStates.driftClear).toBe('FAIL');
    expect(computeExecutiveMetrics(base({ driftAcknowledgements: { d1: null } })).componentStates.driftClear).toBe('FAIL');
  });
  it('fully evaluated and passing evidence reaches 100 and audit ready', () => {
    const m = computeExecutiveMetrics(base({ driftEvaluated: true, chainVerified: true, governanceActions: [{ actionType: 'close_review' }] }));
    expect(m.governanceScore).toBe(100);
    expect(m.assessmentComplete).toBe(true);
    expect(m.auditReady).toBe(true);
  });
  it('partial: fully evaluated with a failing component keeps its points off and is not audit ready', () => {
    const m = computeExecutiveMetrics(base({ driftEvaluated: true, chainVerified: true }));
    expect(m.governanceScore).toBe(75);
    expect(m.assessmentComplete).toBe(true);
    expect(m.auditReady).toBe(false); // reviews not closed: a genuine failure, shown as FAIL
    expect(m.componentStates.reviewsClosed).toBe('FAIL');
  });
  it('a snapshot integrity hash is never reported as an export hash', () => {
    const m = computeExecutiveMetrics(base({ chainVerified: true }));
    expect(m.lastExportHash).toBeNull();
    expect(m.snapshotIntegrityHash).toBe(hash);
  });
});

describe('chain verification is real, not a proxy for baseline presence', () => {
  const link = (i: number, prev: string, chainHash: string) => ({ chainIndex: i, snapshotHash: hash, previousHash: prev, chainHash, appendedUtc: NOW, schemaVersion: '1', ruleSetVersion: '1' });
  const h1 = 'b'.repeat(64), h2 = 'c'.repeat(64);
  it('no chain: not verifiable (null)', () => expect(verifyChainLinks(null).verified).toBeNull());
  it('a valid single-entry chain verifies without any baseline', () => expect(verifyChainLinks({ chain: [link(0, GENESIS_HASH, h1)], lastHash: h1 }).verified).toBe(true));
  it('a valid two-entry chain verifies', () => expect(verifyChainLinks({ chain: [link(0, GENESIS_HASH, h1), link(1, h1, h2)], lastHash: h2 }).verified).toBe(true));
  it('a broken link, wrong head, or bad genesis fails', () => {
    expect(verifyChainLinks({ chain: [link(0, GENESIS_HASH, h1), link(1, 'd'.repeat(64), h2)], lastHash: h2 }).verified).toBe(false);
    expect(verifyChainLinks({ chain: [link(0, GENESIS_HASH, h1)], lastHash: h2 }).verified).toBe(false);
    expect(verifyChainLinks({ chain: [link(0, 'e'.repeat(64), h1)], lastHash: h1 }).verified).toBe(false);
  });
});
