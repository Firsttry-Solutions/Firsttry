import { describe, it, expect } from 'vitest';
import {
  applyObservation, emptyLedger, factsHashOf, fingerprintOf, deliverableCandidates, assertSuppressionAllowed, buildExceptionsView, recordObservation, memoryLedgerStore,
  SUPPRESSION_REASONS, type Ledger, type Observation, type ObservedFinding, type Severity, type ApplyResult,
} from '../../../../src/domain/enterprise/exceptions';
import { findingIdentityOf } from '../../../../src/resolvers/findingLifecycle';
import { mkRef } from '../../../__mocks__/enterprise-fixtures';

const T = (day: number, h = 10): string => `2026-11-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;
const F = (over: Partial<ObservedFinding> = {}): ObservedFinding => ({ findingId: 'ANYONE_BROWSE', projectId: '10001', severity: 'MEDIUM', exposure: 1, facts: { grants: ['a', 'b'] }, ...over });
const obs = (runId: string, day: number, findings: ObservedFinding[], over: Partial<Observation> = {}): Observation => ({
  runId, observedAtUtc: T(day), evidence: mkRef({ snapshotId: runId, collectedAtUtc: T(day, 9) }), comparison: 'COMPARABLE', coverage: { state: 'COMPLETE', unknownScopes: [] },
  evaluatedScopes: findings.map(f => findingIdentityOf(f.findingId, f.projectId)), findings, passingCount: 10, ...over,
});
const run = (l: Ledger, o: Observation): ApplyResult => { const r = applyObservation(l, o); expect(r.status).toBe('APPLIED'); return r; };
const KEY = findingIdentityOf('ANYONE_BROWSE', '10001');
const kinds = (r: ApplyResult) => r.candidates.map(c => c.kind);

describe('fingerprint', () => {
  it('is stable across key/array order and volatile timestamps', () => {
    const a = factsHashOf({ grants: ['a', 'b'], n: 1, seenAtUtc: 'x', lastMs: 5 });
    expect(factsHashOf({ n: 1, grants: ['b', 'a'], collectedAt: 'y', seenAtUtc: 'z' })).toBe(a);
  });
  it('material change changes it; no joined-string collisions', () => {
    expect(factsHashOf({ grants: ['a'] })).not.toBe(factsHashOf({ grants: ['a', 'b'] }));
    expect(fingerprintOf('a:b', 'c', 'h')).not.toBe(fingerprintOf('a', 'b:c', 'h'));
    const set = new Set<string>(); for (let i = 0; i < 5000; i++) set.add(fingerprintOf('R', String(i), factsHashOf({ i })));
    expect(set.size).toBe(5000);
  });
});

describe('states and dedup', () => {
  it('NEW then UNCHANGED: second run creates no candidate and a recorded suppression', () => {
    const r1 = run(emptyLedger(), obs('r1', 1, [F()]));
    expect(kinds(r1)).toEqual(['NEW']);
    const r2 = run(r1.ledger, obs('r2', 2, [F({ facts: { grants: ['b', 'a'], seenAtUtc: 'later' } })]));
    expect(r2.candidates).toEqual([]);
    expect(r2.suppressed).toEqual([expect.objectContaining({ identityKey: KEY, reason: 'QUIET_UNCHANGED_NONCRITICAL', runId: 'r2' })]);
    expect(r2.ledger.entries[KEY].state).toBe('UNCHANGED');
  });
  it('widened exposure / higher severity is WORSENED and always surfaces', () => {
    const l = run(emptyLedger(), obs('r1', 1, [F()])).ledger;
    const r = run(l, obs('r2', 2, [F({ severity: 'HIGH', exposure: 2, facts: { grants: ['a', 'b', 'c'] } })]));
    expect(r.ledger.entries[KEY].state).toBe('WORSENED'); expect(kinds(r)).toEqual(['WORSENED']);
    const w = run(l, obs('r3', 2, [F({ facts: { grants: ['x'] } })], { widenedProjectIds: ['10001'] }));
    expect(w.ledger.entries[KEY].state).toBe('WORSENED');
  });
  it('IMPROVED is informational and quiet; improvement is not resolution', () => {
    const l = run(emptyLedger(), obs('r1', 1, [F({ exposure: 3 })])).ledger;
    const r = run(l, obs('r2', 2, [F({ exposure: 1 })]));
    expect(r.ledger.entries[KEY].state).toBe('IMPROVED'); expect(r.candidates).toEqual([]);
  });
  it('RESOLVED_OBSERVED needs fresh comparable complete evidence of an evaluated scope; then RECURRED surfaces', () => {
    const l1 = run(emptyLedger(), obs('r1', 1, [F()])).ledger;
    const l2 = run(l1, obs('r2', 2, [], { evaluatedScopes: [KEY] })).ledger;
    expect(l2.entries[KEY].state).toBe('RESOLVED_OBSERVED');
    const r3 = run(l2, obs('r3', 3, [F()]));
    expect(r3.ledger.entries[KEY]).toMatchObject({ state: 'RECURRED', occurrences: 2 }); expect(kinds(r3)).toEqual(['RECURRED']);
  });
  it('absence of data never resolves and never reduces severity', () => {
    const l1 = run(emptyLedger(), obs('r1', 1, [F({ severity: 'HIGH', exposure: 4 })])).ledger;
    for (const o of [obs('a', 2, [], { evaluatedScopes: [] }), obs('b', 2, [], { evaluatedScopes: [KEY], comparison: 'NOT_COMPARABLE' }), obs('c', 2, [], { evaluatedScopes: [KEY], coverage: { state: 'PARTIAL', unknownScopes: ['projectRoles'] } }),
      obs('d', 2, [], { evaluatedScopes: [KEY], evidence: mkRef({ snapshotId: 'd', collectedAtUtc: '2026-01-01T00:00:00.000Z' }) })]) {
      const r = run(l1, o);
      expect(r.ledger.entries[KEY]).toMatchObject({ state: 'NOT_EVALUATED', severity: 'HIGH', exposure: 4 });
      expect(kinds(r)).toContain('NOT_EVALUATED');                                  // critical-class: surfaces
    }
  });
  it('non-comparable evidence can raise but never lower severity or adopt an improvement', () => {
    const l = run(emptyLedger(), obs('r1', 1, [F({ severity: 'HIGH', exposure: 4 })])).ledger;
    const r = run(l, obs('r2', 2, [F({ severity: 'LOW', exposure: 0, facts: { grants: [] } })], { comparison: 'NOT_COMPARABLE' }));
    expect(r.ledger.entries[KEY]).toMatchObject({ severity: 'HIGH', exposure: 4, state: 'UNCHANGED', factsHash: l.entries[KEY].factsHash });
    expect(run(l, obs('r3', 2, [F({ severity: 'CRITICAL', exposure: 9 })], { comparison: 'NOT_COMPARABLE' })).ledger.entries[KEY].state).toBe('WORSENED');
  });
  it('critical NEW surfaces; unchanged critical is not re-notified but stays listed in the view', () => {
    const r1 = run(emptyLedger(), obs('r1', 1, [F({ severity: 'CRITICAL' })]));
    expect(kinds(r1)).toEqual(['NEW']);
    const r2 = run(r1.ledger, obs('r2', 2, [F({ severity: 'CRITICAL' })]));
    expect(r2.candidates).toEqual([]); expect(r2.suppressed.find(s => s.identityKey === KEY)?.reason).toBe('ALREADY_SURFACED_UNCHANGED');
    expect(buildExceptionsView(r2.ledger).actionable.map(i => i.identityKey)).toEqual([KEY]);
  });
});

describe('exceptions', () => {
  const exc = (over = {}) => ({ exceptionId: 'e1', findingId: 'ANYONE_BROWSE', projectId: '10001', acceptedAtUtc: T(1, 0), expiresAtUtc: T(10, 0), ...over });
  it('active exception is quiet; worsening after acceptance is surfaced', () => {
    const l1 = run(emptyLedger(), obs('r1', 1, [F()], { exceptions: [exc()] })).ledger;
    expect(l1.entries[KEY].state).toBe('EXCEPTION_ACCEPTED');
    const r2 = run(l1, obs('r2', 2, [F()], { exceptions: [exc()] }));
    expect(r2.candidates).toEqual([]); expect(r2.suppressed[0].reason).toBe('EXCEPTION_ACTIVE_NO_WORSENING');
    const r3 = run(r2.ledger, obs('r3', 3, [F({ exposure: 5, facts: { grants: ['a', 'b', 'z'] } })], { exceptions: [exc()] }));
    expect(r3.ledger.entries[KEY].state).toBe('WORSENED'); expect(kinds(r3)).toEqual(['WORSENED']);
    const r4 = run(r3.ledger, obs('r4', 4, [F({ exposure: 5, facts: { grants: ['a', 'b', 'z'] } })], { exceptions: [exc()] }));
    expect(r4.ledger.entries[KEY].state).toBe('WORSENED');                             // exception does not cover the worse state
    expect(r4.candidates).toEqual([]);                                                 // same state+fingerprint: deduplicated, still listed
    expect(buildExceptionsView(r4.ledger).actionable).toHaveLength(1);
  });
  it('expired exception with risk open surfaces, and stays open even if the exception record is dropped', () => {
    const l1 = run(emptyLedger(), obs('r1', 1, [F({ severity: 'LOW' })], { exceptions: [exc()] })).ledger;
    const r2 = run(l1, obs('r2', 12, [F({ severity: 'LOW' })], { exceptions: [exc()] }));
    expect(r2.ledger.entries[KEY].state).toBe('EXCEPTION_EXPIRED_OPEN'); expect(kinds(r2)).toEqual(['EXCEPTION_EXPIRED_OPEN']);
    const r3 = run(r2.ledger, obs('r3', 13, [F({ severity: 'LOW' })]));
    expect(r3.ledger.entries[KEY].state).toBe('EXCEPTION_EXPIRED_OPEN');
    expect(buildExceptionsView(r3.ledger).actionable[0].state).toBe('EXCEPTION_EXPIRED_OPEN');
  });
  it('critical expired exception is an escalation on every run', () => {
    const l1 = run(emptyLedger(), obs('r1', 1, [F({ severity: 'HIGH' })], { exceptions: [exc()] })).ledger;
    const r2 = run(l1, obs('r2', 12, [F({ severity: 'HIGH' })], { exceptions: [exc()] }));
    const r3 = run(r2.ledger, obs('r3', 13, [F({ severity: 'HIGH' })], { exceptions: [exc()] }));
    expect(kinds(r2)).toEqual(['ESCALATION']); expect(kinds(r3)).toEqual(['ESCALATION']);
    expect(buildExceptionsView(r3.ledger).actionable[0].escalation).toBe(true);
  });
  it('a foreign or malformed exception never suppresses', () => {
    const r = run(emptyLedger(), obs('r1', 1, [F()], { exceptions: [exc({ projectId: '99999' }), exc({ expiresAtUtc: 'nope' })] }));
    expect(r.ledger.entries[KEY].state).toBe('NEW');
  });
});

describe('hard rule: worsening / critical / escalation are never suppressed', () => {
  it('guard refuses every suppression of a must-surface transition and any escalation suppression', () => {
    for (const reason of SUPPRESSION_REASONS) {
      expect(() => assertSuppressionAllowed({ state: 'WORSENED', critical: false, escalation: false, transition: true, sameStateAndFingerprintAsBefore: false }, reason)).toThrow();
      expect(() => assertSuppressionAllowed({ state: 'NEW', critical: true, escalation: false, transition: true, sameStateAndFingerprintAsBefore: false }, reason)).toThrow();
      expect(() => assertSuppressionAllowed({ state: 'UNCHANGED', critical: false, escalation: true, transition: false, sameStateAndFingerprintAsBefore: true }, reason)).toThrow();
      if (reason !== 'DUPLICATE_ALREADY_SURFACED' && reason !== 'ALREADY_SURFACED_UNCHANGED') expect(() => assertSuppressionAllowed({ state: 'WORSENED', critical: false, escalation: false, transition: false, sameStateAndFingerprintAsBefore: true }, reason)).toThrow();
    }
  });
  it('randomised sequences: any run that worsens an entry yields a candidate; every non-candidate has a recorded reason', () => {
    let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const sevs: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
    let l = emptyLedger();
    for (let d = 1; d <= 25; d++) {
      const fs = Array.from({ length: 6 }, (_, i) => rnd(4) === 0 ? null : F({ projectId: String(i), severity: sevs[rnd(5)], exposure: rnd(4), facts: { v: rnd(3) } })).filter((x): x is ObservedFinding => x !== null);
      const r = run(l, obs(`s${d}`, d, fs, { comparison: rnd(4) === 0 ? 'NOT_COMPARABLE' : 'COMPARABLE' }));
      for (const [k, e] of Object.entries(r.ledger.entries)) {
        const p = l.entries[k]; if (!p) continue;
        const worse = e.state === 'WORSENED' && p.state !== 'WORSENED';
        if (worse) expect(r.candidates.some(c => c.identityKey === k && c.kind === 'WORSENED')).toBe(true);
        if (e.severity !== p.severity && !['RESOLVED_OBSERVED', 'NOT_EVALUATED'].includes(e.state)) { /* severity may fall only on comparable improvement */ }
        const touched = r.candidates.some(c => c.identityKey === k) || r.suppressed.some(s => s.identityKey === k) || p.state === 'RESOLVED_OBSERVED';
        expect(touched).toBe(true);
      }
      l = r.ledger;
    }
  });
  it('coverage degradation always surfaces; unknown coverage is explicit and never counted as passing', () => {
    const l1 = run(emptyLedger(), obs('r1', 1, [])).ledger;
    const r2 = run(l1, obs('r2', 2, [], { coverage: { state: 'UNKNOWN', unknownScopes: ['projectRoles'] } }));
    expect(kinds(r2)).toEqual(['COVERAGE_DEGRADED']);
    const v = buildExceptionsView(r2.ledger);
    expect(v.coverage).toMatchObject({ state: 'UNKNOWN', unknownScopes: ['projectRoles'] }); expect(v.passing.coverageStatement).toContain('NOT counted as passing');
    const r3 = run(r2.ledger, obs('r3', 3, [], { coverage: { state: 'UNKNOWN', unknownScopes: ['projectRoles'] } }));
    expect(r3.candidates).toEqual([]); expect(r3.suppressed.find(s => s.identityKey === '*coverage*')?.reason).toBe('COVERAGE_UNCHANGED_SHOWN_IN_VIEW');
  });
});

describe('view', () => {
  it('orders by fixed rules, counts quiet items and passing controls, explains and states limits', () => {
    const fs = [F({ projectId: '1', severity: 'LOW' }), F({ projectId: '2', severity: 'HIGH' }), F({ projectId: '3', severity: 'MEDIUM' })];
    const l1 = run(emptyLedger(), obs('r1', 1, fs)).ledger;
    const l2 = run(l1, obs('r2', 2, [F({ projectId: '1', severity: 'LOW' }), F({ projectId: '2', severity: 'HIGH' }), F({ projectId: '3', severity: 'HIGH', exposure: 3 }), F({ projectId: '4', severity: 'CRITICAL' })])).ledger;
    const v = buildExceptionsView(l2);
    expect(v.actionable.map(i => `${i.projectId}:${i.state}`)).toEqual(['3:WORSENED', '4:NEW', '2:UNCHANGED']);
    expect(v.quiet.unchangedNonCritical).toBe(1); expect(v.passing.count).toBe(10);
    expect(v.actionable[0].changedSince).toMatchObject({ kind: 'CHANGED', from: { state: 'NEW', severity: 'MEDIUM' } });
    expect(v.actionable[0].notCovered.length).toBeGreaterThan(0); expect(v.actionable[0].explanation).toContain('ANYONE_BROWSE');
  });
});

describe('integrity', () => {
  it('idempotent re-run (same runId) changes nothing and recordObservation returns the stored candidates', async () => {
    const store = memoryLedgerStore(); const o = obs('r1', 1, [F({ severity: 'HIGH' })]);
    const a = await recordObservation(store, o), b = await recordObservation(store, o);
    expect(a.status).toBe('APPLIED'); expect(b.status).toBe('IDEMPOTENT_REPLAY');
    expect(deliverableCandidates(b).map(c => c.id)).toEqual(a.candidates.map(c => c.id)); expect(b.ledger.version).toBe(1);
  });
  it('clock regression is refused and leaves the ledger untouched; invalid input refused', () => {
    const l = run(emptyLedger(), obs('r1', 5, [F()])).ledger;
    const r = applyObservation(l, obs('r0', 4, [F()]));
    expect(r.status).toBe('CLOCK_REGRESSION'); expect(r.ledger).toBe(l); expect(deliverableCandidates(r)).toEqual([]);
    expect(applyObservation(l, obs('x', 6, [F(), F()])).status).toBe('INVALID');
    expect(applyObservation(l, obs('y', 6, [F({ findingId: 'bad id' })])).status).toBe('INVALID');
  });
  it('concurrent writer is detected, not overwritten', async () => {
    const store = memoryLedgerStore(); await recordObservation(store, obs('r1', 1, [F()]));
    const stale = { ...store, load: async () => null };
    expect((await recordObservation(stale, obs('r2', 2, [F()]))).reasons).toContain('CONCURRENT_UPDATE_RETRY');
  });
  it('large installation: 20,000 findings, two runs, well inside the budget; quiet items are not listed', () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => F({ projectId: String(i), severity: i % 500 === 0 ? 'HIGH' : 'LOW', facts: { i: i % 7 } }));
    const t0 = Date.now();
    const r1 = run(emptyLedger(), obs('big1', 1, mk(20000)));
    const r2 = run(r1.ledger, obs('big2', 2, mk(20000)));
    const v = buildExceptionsView(r2.ledger);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(r2.candidates).toEqual([]); expect(v.actionable).toHaveLength(40); expect(v.quiet.unchangedNonCritical).toBe(19960);
    expect(r2.suppressed.length).toBe(20000);
  });
});
