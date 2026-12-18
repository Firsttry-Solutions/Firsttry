import { applyObservation, emptyLedger, type EvalContext, type Ledger, type Observation, type ObservedFinding, type ApplyResult } from '../../../../src/domain/enterprise/exceptions';
import type { EscalationPolicy, HumanEscalation } from '../../../../src/domain/enterprise/exceptions/escalation';
import { parseActorRef } from '../../../../src/domain/enterprise/actorRef';
import { findingIdentityOf } from '../../../../src/resolvers/findingLifecycle';
import { mkRef } from '../../../__mocks__/enterprise-fixtures';

export const T = (day: number, h = 10): string => `2026-11-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;
export const actor = (hex: string) => { const r = parseActorRef({ kind: 'PSEUDONYM', ref: `ap1_${hex.padEnd(16, '0')}` }); if (!r.ok) throw new Error('bad actor'); return r.value; };
export const ADMIN = actor('aaaa'), OTHER = actor('bbbb');
export const POLICY = (over: Partial<EscalationPolicy> = {}): EscalationPolicy => ({
  schemaVersion: 1, policyId: 'escalation', version: 1, authorisedBy: ADMIN, authorisedAtUtc: T(1, 0), severities: ['CRITICAL'], minExposure: null, deadlineWarnMs: null, recurrenceAtLeast: null,
  expiredExceptionSeverities: ['CRITICAL'], escalators: [ADMIN.ref as string], ...over,
});
export const CTX = (over: Partial<EscalationPolicy> = {}, human: HumanEscalation[] = []): EvalContext => ({ policy: POLICY(over), humanEscalations: new Map(human.length ? [[human[0].identityKey, human]] : []) });
export const F = (over: Partial<ObservedFinding> = {}): ObservedFinding => ({ findingId: 'ANYONE_BROWSE', projectId: '10001', severity: 'MEDIUM', exposure: 1, facts: { grants: ['a', 'b'] }, ...over });
export const obs = (runId: string, day: number, findings: ObservedFinding[], over: Partial<Observation> = {}): Observation => ({
  runId, observedAtUtc: T(day), evidence: mkRef({ snapshotId: runId, collectedAtUtc: T(day, 9) }), comparison: 'COMPARABLE', coverage: { state: 'COMPLETE', unknownScopes: [] },
  evaluatedScopes: findings.map(f => findingIdentityOf(f.findingId, f.projectId)), findings, passingCount: 10, ...over,
});
export const KEY = findingIdentityOf('ANYONE_BROWSE', '10001');
export const run = (l: Ledger, o: Observation, ctx?: EvalContext): ApplyResult => { const r = applyObservation(l, o, ctx); if (r.status !== 'APPLIED') throw new Error(`${r.status}:${r.reasons}`); return r; };
export const kinds = (r: ApplyResult) => r.candidates.map(c => c.kind);
export const start = (): Ledger => emptyLedger();
