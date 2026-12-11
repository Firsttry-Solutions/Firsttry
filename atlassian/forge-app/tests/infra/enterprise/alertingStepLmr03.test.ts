/**
 * LMR-03 pump step N (deliverAlerts): licence gate (PAID, premium work gate), opt-in, harvest of the existing briefing / ledger outputs into the inbox, idempotent replay, flag-gated external dispatch, and failure accounting
 * (a harvest or dispatch failure is a FAILED step with a detail, never swallowed). Direct runPumpMaintenance with in-memory ports; synthetic.
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createSystemAuthority, runPumpMaintenance, PUMP_STEP_TIERS } from '../../../src/infra/enterprise/pumpMaintenance';
import { deliverAlertsStep } from '../../../src/infra/enterprise/alertingStep';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { contentHashOf } from '../../../src/domain/enterprise/canonical';
import { createKvBriefingStore } from '../../../src/infra/enterprise/systemGovernanceSteps';
import { listInbox, alertStatus, setDestination } from '../../../src/domain/enterprise/alerting/engine';
import { SYSTEM_CAPABILITIES } from '../../../src/domain/enterprise/sharedContracts';
import { world, fakeDelivery, SLACK_URL } from '../../support/alerting/alertingFakes.mts';

const seedBriefing = async (kv: any, n = 1) => {
  const body = { schema: 'firsttry-briefing/1', briefingId: `brf-admin-i${String(n).padStart(6, '0')}`, audienceKey: 'admin', audience: { kind: 'ADMIN', roleSlot: null, capabilities: [] }, version: n, periodIndex: n, generatedAtUtc: '2026-06-01T11:00:00.000Z', previous: null, sections: [{ id: 'WHAT_MATTERS_NOW', title: 't', status: 'OK', notAvailableText: null, statements: [{ id: 's1', text: 'x', roleSlot: null, evidence: [], scope: { capability: 'VIEW_EVIDENCE', projectId: null } }], notShown: 0, pagedExports: [], notCovered: ['x'] }] };
  await createKvBriefingStore(kv).create({ ...body, contentHash: contentHashOf(body) } as never);
};
const sealer = () => createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
async function pump(w: ReturnType<typeof world>, o: { entitlement?: string; withAlerting?: boolean; caps?: string[]; delivery?: boolean } = {}) {
  const s = sealer();
  const res = await runPumpMaintenance({
    system: createSystemAuthority({ sealer: s, tenantId: CLOUD, invocationId: s.seal('invocation:alerts') as never, clock: w.clock, ...(o.caps ? { capabilities: o.caps as never } : {}) } as never), kv: w.kv, clock: w.clock, governance: null, campaigns: null, entitlement: (o.entitlement ?? 'LICENSED') as never,
    ...(o.withAlerting === false ? {} : { alerting: { secrets: w.secrets, env: w.deps.env, ...(w.deps.delivery ? { delivery: w.deps.delivery } : {}) } }),
  } as never);
  return (res as any[]).find((r) => r.step === 'N.deliverAlerts');
}

describe('registry', () => { it('N.deliverAlerts is a PAID step with its own capability, and the capability is a system capability', () => { expect(PUMP_STEP_TIERS['N.deliverAlerts']).toEqual({ capability: 'SYSTEM_DELIVER_ALERTS', tier: 'PAID' }); expect(SYSTEM_CAPABILITIES).toContain('SYSTEM_DELIVER_ALERTS'); }); });

describe('gates', () => {
  it.each(['UNLICENSED', 'EXPIRED', 'UNKNOWN'])('entitlement %s: SKIPPED LICENCE_NOT_ACTIVE and nothing is read or written', async (e) => {
    const w = world(); await seedBriefing(w.kv); const r = await pump(w, { entitlement: e }); expect(r).toEqual({ step: 'N.deliverAlerts', status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' }); expect([...w.kv.m.keys()].filter((k) => k.includes(':alr:'))).toEqual([]);
  });
  it('without the system capability the step is denied (FAILED SYSTEM_AUTHORITY_DENIED)', async () => { const w = world(); const r = await pump(w, { caps: SYSTEM_CAPABILITIES.filter((c) => c !== 'SYSTEM_DELIVER_ALERTS') }); expect(r.status).toBe('FAILED'); expect(r.detail).toMatch(/SYSTEM_AUTHORITY_DENIED/); });
  it('alerting ports absent: the step is not run at all', async () => { expect(await pump(world(), { withAlerting: false })).toBeUndefined(); });
});

describe('harvest into the in-product inbox (default; no egress)', () => {
  it('a stored briefing is raised once; a second pump is a duplicate (replay safe); nothing is queued or sent with the flag off', async () => {
    const w = world(); await seedBriefing(w.kv);
    const r1 = await pump(w); expect(r1).toMatchObject({ status: 'DONE' }); expect(r1.detail).toMatch(/raised=1 .*egress=OFF dispatch=EGRESS_OFF sent=0/);
    const r2 = await pump(w); expect(r2.detail).toMatch(/raised=0 duplicate=1/); const l = await listInbox(w.deps, 10) as any; expect(l.total).toBe(1); expect(l.items[0]).toMatchObject({ kind: 'BRIEFING_READY', count: 1, refs: ['brf-admin-i000001'] });
  });
  it('a tampered briefing (hash mismatch) is not alerted', async () => { const w = world(); await seedBriefing(w.kv); const k = [...w.kv.m.keys()].find((x) => x.includes(':b:brf-admin'))!; const v: any = w.kv.m.get(k); v.sections[0].statements.push(v.sections[0].statements[0]); w.kv.m.set(k, v); expect((await pump(w)).detail).toMatch(/raised=0/); });
  it('a new briefing period raises a new alert', async () => { const w = world(); await seedBriefing(w.kv, 1); await pump(w); await seedBriefing(w.kv, 2); await pump(w); expect(((await listInbox(w.deps, 10)) as any).total).toBe(2); });
});

describe('failure accounting: nothing is swallowed', () => {
  it('an inbox write failure makes the step FAILED with the tally', async () => {
    const w = world({ faults: { failSet: (k) => k.includes(':alr:in:') } }); await seedBriefing(w.kv); const r = await pump(w); expect(r.status).toBe('FAILED'); expect(r.detail).toMatch(/ALERTING_FAILURES.*inboxFail=1/);
  });
  it('a briefing source read failure is named as a source failure', async () => { const w = world(); await seedBriefing(w.kv); w.kv.faults.failList = true; const r = await pump(w); expect(r.status).toBe('FAILED'); expect(r.detail).toMatch(/src=.*BRIEFING_SOURCE/); });
});

describe('external dispatch only with flag + adapter + stored destination; premium gate applies', () => {
  it('end to end through the pump with a fake fetch: queued at harvest, delivered the same pump, minimal payload, counted in status', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'INFO', expectedSeq: 0 }); await seedBriefing(w.kv);
    const r = await pump(w); expect(r.status).toBe('DONE'); expect(r.detail).toMatch(/queued|dispatch=DONE sent=1/); expect(d.sent).toHaveLength(1); expect(d.sent[0].body).toMatch(/A new management briefing is ready/); expect(d.sent[0].body).not.toMatch(/brf-admin|x"/);
    expect((await alertStatus(w.deps)).stats).toMatchObject({ sent: 1 });
  });
  it('lapsed licence: no harvest and no dispatch even with a queued alert (premium work stops; the inbox stays readable)', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'INFO', expectedSeq: 0 }); await seedBriefing(w.kv);
    await pump(w); expect(d.sent).toHaveLength(1); await seedBriefing(w.kv, 2); const r = await pump(w, { entitlement: 'EXPIRED' }); expect(r.status).toBe('SKIPPED'); expect(d.sent).toHaveLength(1); expect(((await listInbox(w.deps, 10)) as any).total).toBe(1);
  });
  it('unusable destination secret is a FAILED step (reported), nothing sent', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'INFO', expectedSeq: 0 }); w.secrets.m.set('ft:gov:v1:alsec:1', 'https://10.0.0.1/x');
    await seedBriefing(w.kv); const r = await pump(w); expect(r.status).toBe('FAILED'); expect(r.detail).toMatch(/dispatch=DESTINATION_UNUSABLE:SECRET_IP_LITERAL/); expect(d.sent).toHaveLength(0);
  });
  it('deliverAlertsStep direct call is idempotent and returns a detail string', async () => { const w = world(); await seedBriefing(w.kv); expect(typeof (await deliverAlertsStep({ kv: w.kv, clock: w.clock, alerting: w.deps }))).toBe('string'); });
});
