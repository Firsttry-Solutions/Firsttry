/** R76: legitimate identity erasure must not turn a valid human attestation into an INCONSISTENT verification; the five states are distinct; erased/unattributed never satisfy identifiable attribution. Synthetic data. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore, verificationModeOf, satisfiesAttestation, satisfiesIdentifiableAttribution, verificationFingerprint, RESOLVED_VERIFICATION_MODES, VERIFICATION_MODE_LABEL } from '../../../../src/domain/enterprise/decisions';
import { createGovernanceRecord, validateGovernanceRecord, type GovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../../../src/domain/enterprise/decisions/payloads';
import { SYSTEM_JOB_ACTOR, NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { createActorLinkStore } from '../../../../src/infra/enterprise/actorLinkStore';
import { eraseActorAttribution } from '../../../../src/infra/enterprise/actorErasure';
import { buildActorLink } from '../../../../src/domain/enterprise/actorLink';
import { ACTOR_A, ITEM_1, POLICY } from '../../../__mocks__/decisions-fixtures';
import { memKv } from '../../../support/remediationHistoryRig.mts';

const payload = (mode?: 'MACHINE_OBSERVED' | 'HUMAN_ATTESTED') => ({
  payloadVersion: 1, reviewItemId: ITEM_1, findingId: 'F', projectId: '1', candidateSnapshotId: 'snap-2', outcome: 'NOT_VERIFIABLE', reasonCodes: ['EVIDENCE_STALE'], lifecycleState: null,
  observedIn: { snapshotId: 'snap-1', contentHash: 'a'.repeat(64), collectedAtUtc: '2026-12-01T10:00:00.000Z' }, evidence: null, policyVersion: POLICY, priorVerification: null, remediation: null,
  requestFingerprint: verificationFingerprint({ reviewItemId: ITEM_1, candidateSnapshotId: 'snap-2' }), ...(mode ? { verificationMode: mode } : {}),
});
const mk = (actor: unknown, mode?: 'MACHINE_OBSERVED' | 'HUMAN_ATTESTED'): GovernanceRecord => {
  const r = createGovernanceRecord({ kind: 'VERIFICATION', idempotencyKey: `ver-key-${mode ?? 'legacy'}-${(actor as { kind: string }).kind}`, createdAtUtc: '2026-12-06T10:00:00.000Z', actor: actor as never, payload: payload(mode) }, { payloadValidators: PAYLOAD_VALIDATORS });
  if (!r.ok) throw new Error(r.errors.join()); return r.value;
};
async function erased(rec: GovernanceRecord): Promise<GovernanceRecord> {
  const store = new InMemoryGovernanceStore(); const kv = memKv(); const links = createActorLinkStore(kv);
  await store.transact([{ key: recordKey(rec.kind, rec.recordId), expectVersion: null, value: JSON.stringify(rec) }]);
  await links.put(buildActorLink(rec.recordId, ACTOR_A, 'b'.repeat(32))!);
  expect((await eraseActorAttribution({ store, links, nowMs: 1 }, rec.recordId)).status).toBe('UNATTRIBUTED');
  const v = validateGovernanceRecord(JSON.parse((await store.get(recordKey(rec.kind, rec.recordId)))!.value), { payloadValidators: PAYLOAD_VALIDATORS });
  if (!v.ok) throw new Error('INVALID'); expect(v.value.contentHash).toBe(rec.contentHash); return v.value;
}

describe('verification mode survives legitimate identity erasure', () => {
  it('REPRODUCTION: a human attestation whose identity was erased is NOT inconsistent and still counts as a human attestation (it never satisfies identifiable attribution)', async () => {
    const human = mk(ACTOR_A, 'HUMAN_ATTESTED');
    expect(verificationModeOf(human)).toBe('HUMAN_ATTESTED_IDENTITY_RETAINED'); expect(satisfiesIdentifiableAttribution(human)).toBe(true);
    const after = await erased(human);
    expect(after.actor).toEqual(NO_ACTOR);
    expect(verificationModeOf(after)).toBe('HUMAN_ATTESTED_IDENTITY_ERASED');
    expect(satisfiesAttestation(after, 'HUMAN_REQUIRED')).toBe(true);
    expect(satisfiesIdentifiableAttribution(after)).toBe(false);
  });
  it('a legacy record (no hashed class) loses its class with its actor: UNATTRIBUTED_ACTION, satisfies nothing; while the actor is present the class is derived as before', async () => {
    const legacy = mk(ACTOR_A);
    expect(verificationModeOf(legacy)).toBe('HUMAN_ATTESTED_IDENTITY_RETAINED');
    const after = await erased(legacy);
    expect(verificationModeOf(after)).toBe('UNATTRIBUTED_ACTION');
    for (const req of ['HUMAN_REQUIRED', 'MACHINE_OBSERVED_ALLOWED'] as const) expect(satisfiesAttestation(after, req)).toBe(false);
    expect(satisfiesIdentifiableAttribution(after)).toBe(false);
    expect(verificationModeOf(mk(SYSTEM_JOB_ACTOR))).toBe('MACHINE_OBSERVED');
  });
  it('machine never satisfies human-required or identifiable attribution; contradictory class and actor are INVALID_INCONSISTENT and satisfy nothing; every state has a label', () => {
    const machine = mk(SYSTEM_JOB_ACTOR, 'MACHINE_OBSERVED');
    expect(verificationModeOf(machine)).toBe('MACHINE_OBSERVED'); expect(satisfiesAttestation(machine, 'HUMAN_REQUIRED')).toBe(false); expect(satisfiesAttestation(machine, 'MACHINE_OBSERVED_ALLOWED')).toBe(true); expect(satisfiesIdentifiableAttribution(machine)).toBe(false);
    for (const bad of [mk(ACTOR_A, 'MACHINE_OBSERVED'), mk(NO_ACTOR, 'MACHINE_OBSERVED'), mk(SYSTEM_JOB_ACTOR, 'HUMAN_ATTESTED')]) {
      expect(verificationModeOf(bad)).toBe('INVALID_INCONSISTENT'); expect(satisfiesAttestation(bad, 'HUMAN_REQUIRED')).toBe(false); expect(satisfiesAttestation(bad, 'MACHINE_OBSERVED_ALLOWED')).toBe(false); expect(satisfiesIdentifiableAttribution(bad)).toBe(false);
    }
    expect(verificationModeOf({ ...machine, kind: 'DECISION' } as never)).toBe('INVALID_INCONSISTENT');
    expect(Object.keys(VERIFICATION_MODE_LABEL).sort()).toEqual([...RESOLVED_VERIFICATION_MODES].sort());
  });
});
