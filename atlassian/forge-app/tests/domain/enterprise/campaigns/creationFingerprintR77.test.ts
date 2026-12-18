/** R77 (IDENT2): the creation fingerprint of NEW campaigns is over keyed commitments bound to the installation scope; legacy unkeyed fingerprints are flagged. Hostile: an attacker who knows every pseudonym. */
import { describe, it, expect } from 'vitest';
import { createCampaignService } from '../../../../src/domain/enterprise/campaigns/service';
import { CampaignKvDouble } from '../../../__mocks__/campaign-kv';
import { VERIFIER, TestClock, StubDecisions, adminCtx, fixtureClock, mkDescriptor, ALL_SCOPE, TEMPLATE, PERIOD, ADMIN, REV1, REV2, APP1 } from '../../../__mocks__/campaign-fixtures';
import { attributionRig } from '../../../support/attributionRig.mts';
import { toLegacyCampaign } from '../../../support/legacyV1.mts';
import { recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { validateGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { campaignPayloadValidators, creationFingerprintOf, creationFingerprintClassOf } from '../../../../src/domain/enterprise/campaigns/payloads';

async function make(installation: string | null) {
  const kv = new CampaignKvDouble(), clock = new TestClock(), decisions = new StubDecisions(); fixtureClock.nowMs = () => clock.nowMs();
  const rig = attributionRig(installation ?? 'inst-legacy-source');   // R77 FPRINT: the product never writes an unkeyed record; a legacy v1 record is produced by the test-only converter below
  const svc = createCampaignService({ kv, clock, decisions, verifier: VERIFIER, identityPersistence: true, ...(rig ? { attribution: rig.writer } : {}) });
  await svc.createTemplate(adminCtx(), TEMPLATE); const descriptor = mkDescriptor();
  const c: any = await svc.createCampaign(adminCtx(), { campaignKey: 'q4-2026', template: { templateId: TEMPLATE.templateId, version: 1 }, scope: ALL_SCOPE, descriptor, period: PERIOD, approvers: [APP1.ref as string, REV2.ref as string], requestId: 'create-request-1' });
  expect(c.ok, JSON.stringify(c)).toBe(true);
  if (installation === null) { const legacy = toLegacyCampaign(kv, c.data.campaignId, [APP1.ref as string, REV2.ref as string]); return legacy.payload as any; }
  const v = validateGovernanceRecord(JSON.parse(kv.kv.get(recordKey('CAMPAIGN', c.data.campaignId)) as string), { payloadValidators: campaignPayloadValidators });
  if (!v.ok) throw new Error('bad'); return v.value.payload as any;
}
/** What an attacker who knows the pseudonym list (and every public input of the record) can compute. */
const attackerFingerprint = (p: any, approvers: string[]) => creationFingerprintOf({ campaignKey: p.campaignKey, revision: p.revision, rebasedFrom: p.rebasedFrom, template: p.template, evidence: p.evidence, scope: p.scope, period: p.period, series: p.series, approvers, itemSetHash: p.scopeResolution.itemSetHash });

describe('new records: keyed fingerprint', () => {
  it('is classed KEYED_COMMITMENTS and an attacker knowing the pseudonyms cannot confirm it (not over pseudonyms, not over erased markers, not over a commitment from another key)', async () => {
    const p = await make('inst-a'); expect(creationFingerprintClassOf(p)).toBe('KEYED_COMMITMENTS');
    const known = [APP1.ref as string, REV2.ref as string];
    for (const guess of [known, [...known].reverse(), [known[0]], known.map(() => 'ERASED'), [ADMIN.ref as string, REV1.ref as string]]) expect(attackerFingerprint(p, guess)).not.toBe(p.creationFingerprint);
    const wrongKeyCommit = p.approverSlots.map((s: any) => s.commitment.replace(/^./, (c: string) => (c === 'a' ? 'b' : 'a')));
    expect(attackerFingerprint(p, wrongKeyCommit)).not.toBe(p.creationFingerprint);
    expect(JSON.stringify(p)).not.toContain(APP1.ref as string);
  });
  it('is bound to the installation scope: the same request in another installation has another fingerprint and other commitments', async () => {
    const a = await make('inst-a'), b = await make('inst-b');
    expect(a.creationFingerprint).not.toBe(b.creationFingerprint); expect(a.approverSlots[0].commitment).not.toBe(b.approverSlots[0].commitment);
  });
});

describe('legacy records: flagged, never presented as keyed', () => {
  it('a v1 record (no keyed attribution) is UNKEYED_LEGACY and the attacker CAN confirm a guessed list: the reason it is flagged and removed by the identity transformation', async () => {
    const p = await make(null); expect(creationFingerprintClassOf(p)).toBe('UNKEYED_LEGACY');
    expect(attackerFingerprint(p, [APP1.ref as string, REV2.ref as string])).toBe(p.creationFingerprint);
    expect(attackerFingerprint(p, [APP1.ref as string])).not.toBe(p.creationFingerprint);
  });
  it('no approvers => NO_IDENTITY', () => { expect(creationFingerprintClassOf({ approvers: [] } as any)).toBe('NO_IDENTITY'); expect(creationFingerprintClassOf({ attrVersion: 2, approverSlots: [] } as any)).toBe('NO_IDENTITY'); });
});
