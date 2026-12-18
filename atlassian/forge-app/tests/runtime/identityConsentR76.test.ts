/**
 * R76 IDENT: the customer-controlled identity-persistence CONSENT, its enforcement through the real central guard and attribution port, and the erasure-resurrection hostile tests.
 * Synthetic actors only. The pilot flag ENTERPRISE_IDENTITY_PERSISTENCE stays OFF everywhere here: persistence exists ONLY because the consent record says so.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { world } from '../support/runtime/governanceWorld.mts';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { LICENSE } from '../support/enterprise/runtime.mts';
import { createInMemoryConsentStore, type IdentityConsentStore } from '../../src/infra/enterprise/identityConsentStore';
import {
  CONSENT_TEXT, CONSENT_TEXT_HASH, CONSENT_TEXT_VERSION, NEVER_SET_CONSENT, effectiveConsent, planConsentChange, validateConsentRecord, type IdentityConsentRecord,
} from '../../src/domain/enterprise/identityConsent';
import { assessIndependence } from '../../src/domain/enterprise/verificationPolicy/independence';
import { NO_ACTOR, SYSTEM_JOB_ACTOR } from '../../src/domain/enterprise/actorRef';
import { ACTOR_A } from '../__mocks__/decisions-fixtures';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ENABLE = { action: 'ENABLE', acknowledgedTextHash: CONSENT_TEXT_HASH, acknowledgePurpose: true, acknowledgeConsequences: true, typedConfirmation: 'ENABLE' };
const REF = /ap1_[0-9a-f]{16}/g;
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;

afterEach(() => { vi.restoreAllMocks(); });

describe('consent model (pure)', () => {
  it('default is OFF; only an ENABLED record for the CURRENT text counts; an unreadable record is OFF; the record holds no identity', () => {
    expect(effectiveConsent(NEVER_SET_CONSENT)).toEqual({ enabled: false, reason: 'NEVER_ENABLED' });
    expect(effectiveConsent(null)).toEqual({ enabled: false, reason: 'RECORD_UNREADABLE' });
    const p = planConsentChange(NEVER_SET_CONSENT, ENABLE, 1000); if (p.status !== 'APPLIED') throw new Error('x');
    expect(effectiveConsent(p.record)).toEqual({ enabled: true, reason: 'ENABLED' });
    expect(Object.keys(p.record).sort()).toEqual(['changedAtMs', 'enabledAtMs', 'seq', 'state', 'textHash', 'textVersion', 'v']);
    expect(JSON.stringify(p.record)).not.toMatch(/ap1_|SYN_|@|accountId/);
    const old: IdentityConsentRecord = { ...p.record, textHash: 'f'.repeat(64) };
    expect(effectiveConsent(old)).toEqual({ enabled: false, reason: 'TEXT_VERSION_SUPERSEDED' });   // versioned: a changed text needs consent again
    expect(effectiveConsent({ ...p.record, textVersion: 'ic-0' })).toEqual({ enabled: false, reason: 'TEXT_VERSION_SUPERSEDED' });
  });
  it('ENABLE needs the current text hash, both acknowledgements (literal true) and the typed word; every missing piece is a distinct refusal that changes nothing', () => {
    const refuse = (o: Record<string, unknown>) => planConsentChange(NEVER_SET_CONSENT, { ...ENABLE, ...o }, 5);
    expect(refuse({ acknowledgedTextHash: 'a'.repeat(64) })).toEqual({ status: 'REFUSED', code: 'CONSENT_TEXT_MISMATCH' });
    expect(refuse({ acknowledgedTextHash: undefined })).toEqual({ status: 'REFUSED', code: 'CONSENT_TEXT_MISMATCH' });
    expect(refuse({ acknowledgePurpose: 'true' })).toEqual({ status: 'REFUSED', code: 'PURPOSE_NOT_ACKNOWLEDGED' });
    expect(refuse({ acknowledgePurpose: undefined })).toEqual({ status: 'REFUSED', code: 'PURPOSE_NOT_ACKNOWLEDGED' });
    expect(refuse({ acknowledgeConsequences: 1 })).toEqual({ status: 'REFUSED', code: 'CONSEQUENCES_NOT_ACKNOWLEDGED' });
    expect(refuse({ typedConfirmation: 'enable' })).toEqual({ status: 'REFUSED', code: 'CONFIRMATION_REQUIRED' });
    expect(planConsentChange(NEVER_SET_CONSENT, { action: 'MAYBE' }, 5)).toEqual({ status: 'REFUSED', code: 'ACTION_INVALID' });
    expect(planConsentChange(NEVER_SET_CONSENT, {}, 5)).toEqual({ status: 'REFUSED', code: 'ACTION_INVALID' });
  });
  it('DISABLE needs nothing and is never refused; both directions are idempotent; the text states purpose and consequences', () => {
    const on = planConsentChange(NEVER_SET_CONSENT, ENABLE, 10); if (on.status !== 'APPLIED') throw new Error('x');
    expect(planConsentChange(on.record, ENABLE, 11)).toEqual({ status: 'UNCHANGED', record: on.record });
    const off = planConsentChange(on.record, { action: 'DISABLE' }, 12); if (off.status !== 'APPLIED') throw new Error('x');
    expect(off).toMatchObject({ auditKind: 'IDENTITY_CONSENT_DISABLED', record: { seq: 2, state: 'DISABLED' } });
    expect(planConsentChange(off.record, { action: 'DISABLE' }, 13)).toEqual({ status: 'UNCHANGED', record: off.record });
    expect(planConsentChange(NEVER_SET_CONSENT, { action: 'DISABLE' }, 13).status).toBe('UNCHANGED');
    expect(CONSENT_TEXT.purpose.length).toBeGreaterThan(40); expect(CONSENT_TEXT.consequences.length).toBeGreaterThanOrEqual(5);
    expect(CONSENT_TEXT.consequences.join(' ')).toMatch(/OFF at any time/); expect(CONSENT_TEXT.consequences.join(' ')).toMatch(/never turns it ON/);
    expect(CONSENT_TEXT.consequences.join(' ')).toMatch(/signed campaign/);   // the residual limit (hashed v1 payload references) is part of what is consented to
  });
  it('record validation rejects forged shapes (identity fields, seq 0 with a state, ENABLED without text)', () => {
    const good = planConsentChange(NEVER_SET_CONSENT, ENABLE, 1); if (good.status !== 'APPLIED') throw new Error('x');
    expect(validateConsentRecord(good.record).ok).toBe(true);
    for (const bad of [{ ...good.record, accountId: 'SYN_x' }, { ...good.record, seq: 0 }, { ...good.record, textHash: null, textVersion: null }, { ...good.record, state: 'MAYBE' }, null, []]) expect(validateConsentRecord(bad).ok).toBe(false);
    expect(CONSENT_TEXT_VERSION).toBe('ic-1');
  });
});

describe('consent through the registry (resolvers, real guard)', () => {
  it('default OFF in EVERY licence state: a licence (active, trial, expired, undefined) never sets it; material attributed actions are refused with the explicit code; reads work', async () => {
    const a = makeAcceptance({ consent: true });
    for (const [name, lic] of Object.entries(LICENSE)) {
      const g = await a.call('ft_identityConsentGet_v1', {}, { license: lic });
      expect(g, name).toMatchObject({ ok: true, data: { enabled: false, reason: 'NEVER_ENABLED', licenceIndependent: true, textHash: CONSENT_TEXT_HASH } });
      expect(g.data.text.purpose).toBe(CONSENT_TEXT.purpose);
      const d = await a.call('ft_recordDecision_v1', { reviewItemId: `rvw_${'1'.repeat(32)}` }, { license: lic });
      expect(d, name).toMatchObject({ ok: false, debugCode: expect.stringMatching(/IDENTITY_PERSISTENCE_NOT_APPROVED|LICENSE_REQUIRED/) });
    }
    const active = await a.call('ft_recordDecision_v1', { reviewItemId: `rvw_${'1'.repeat(32)}` }, { license: LICENSE.active });
    expect(active).toMatchObject({ ok: false, debugCode: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect(a.consentStore!.snapshot().seq).toBe(0);   // nothing in the licence path ever wrote the consent record
  });
  it('only an administrator sets it; every missing acknowledgement is refused and audited; enabling and withdrawing are audited without any identity; replays change nothing', async () => {
    const a = makeAcceptance({ consent: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    a.transport.script = 'NOT_ADMIN';
    expect(await a.call('ft_identityConsentSet_v1', ENABLE, { accountId: 'SYN_user' })).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    a.transport.script = 'ADMIN';
    expect(await a.call('ft_identityConsentSet_v1', { ...ENABLE, acknowledgePurpose: false })).toMatchObject({ ok: false, code: 'PURPOSE_NOT_ACKNOWLEDGED' });
    expect(await a.call('ft_identityConsentSet_v1', { ...ENABLE, acknowledgedTextHash: 'b'.repeat(64) })).toMatchObject({ ok: false, code: 'CONSENT_TEXT_MISMATCH' });
    expect(await a.call('ft_identityConsentSet_v1', { ...ENABLE, extra: 1 })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });   // no identity or unknown field is an input
    expect(a.consentStore!.snapshot().seq).toBe(0);
    const on = await a.call('ft_identityConsentSet_v1', ENABLE);
    expect(on, JSON.stringify(on)).toMatchObject({ ok: true, data: { status: 'APPLIED', enabled: true, reason: 'ENABLED', seq: 1 } });
    expect(await a.call('ft_identityConsentSet_v1', ENABLE)).toMatchObject({ ok: true, data: { status: 'UNCHANGED', seq: 1 } });
    const off = await a.call('ft_identityConsentSet_v1', { action: 'DISABLE' }, { license: LICENSE.expired });   // any licence state may withdraw
    expect(off).toMatchObject({ ok: true, data: { status: 'APPLIED', enabled: false, reason: 'DISABLED', seq: 2 } });
    expect(await a.call('ft_identityConsentSet_v1', { action: 'DISABLE' }, { license: LICENSE.undefined })).toMatchObject({ ok: true, data: { status: 'UNCHANGED' } });
    const events = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('[FT_ENTERPRISE_AUDIT]')).map((l) => JSON.parse(l));
    expect(events.map((e) => `${e.kind}:${e.outcome}`)).toEqual(['IDENTITY_CONSENT_REFUSED:DENIED', 'IDENTITY_CONSENT_REFUSED:DENIED', 'IDENTITY_CONSENT_ENABLED:ALLOWED', 'IDENTITY_CONSENT_DISABLED:ALLOWED']);
    expect(JSON.stringify(events)).not.toMatch(/ap1_|SYN_/);
  });
  it('ENABLE and DISABLE work with an expired, inactive, malformed and never-licensed installation (the setting is not premium functionality); an unreadable store fails closed', async () => {
    for (const [name, lic] of Object.entries(LICENSE)) {
      const a = makeAcceptance({ consent: true });
      expect(await a.call('ft_identityConsentSet_v1', ENABLE, { license: lic }), name).toMatchObject({ ok: true, data: { enabled: true } });
      expect(await a.call('ft_identityConsentSet_v1', { action: 'DISABLE' }, { license: lic }), name).toMatchObject({ ok: true, data: { enabled: false } });
    }
    const a = makeAcceptance({ consent: true }); a.consentStore!.corrupt();
    expect(await a.call('ft_identityConsentGet_v1', {})).toMatchObject({ ok: true, data: { enabled: false, reason: 'RECORD_UNREADABLE' } });
    expect(await a.call('ft_identityConsentSet_v1', ENABLE)).toMatchObject({ ok: false, code: 'CONSENT_STATE_UNREADABLE', retryable: true });
    expect(await a.call('ft_recordDecision_v1', { reviewItemId: `rvw_${'1'.repeat(32)}` })).toMatchObject({ ok: false, debugCode: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    const none = makeAcceptance({});   // a deployment without a consent store
    expect(none.keys).not.toContain('ft_identityConsentSet_v1');
  });
});

/** A world on consent only (pilot flag OFF): the campaign, an assigned item and a delegated reviewer. */
async function consented() {
  const w = await world({ identity: 'OFF', consent: 'ENABLED' });
  const a = w.a; const store = a.consentStore as ReturnType<typeof createInMemoryConsentStore>;
  const asAdmin = (key: string, payload: Record<string, unknown>) => { a.transport.script = 'ADMIN'; return a.call(key, payload, w.who('admin')); };
  const asDelegate = async (key: string, name: string, payload: Record<string, unknown>) => { a.transport.script = 'NOT_ADMIN'; try { return await w.gcall(key, name, payload); } finally { a.transport.script = 'ADMIN'; } };
  const asg = await asAdmin('ft_campAssign_v1', { campaignId: w.campaignId, requestId: rid('assign'), assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] });
  if (!asg.ok || asg.data.result.results[0].ok !== true) throw new Error('assign ' + JSON.stringify(asg));
  const gr = await asAdmin('ft_assignRole_v1', { requestId: rid('grant'), accountId: 'SYN_reviewer', slot: 'REVIEWER' });
  if (!gr.ok) throw new Error('grant ' + JSON.stringify(gr));
  const body = (over: Record<string, unknown> = {}) => ({ reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY), ...over });
  const everything = async (): Promise<string> => {
    const gs = a.governance as any;
    const cells = await Promise.all((gs.keys() as string[]).map(async (k) => (await gs.get(k)).value));
    return cells.join('\n') + '\n' + a.rt.world.kvs.rawKeys().map((k: string) => JSON.stringify([k, a.rt.world.kvs.rawGet(k)])).join('\n');
  };
  const links = () => a.rt.world.kvs.rawKeys('ft:gov:v1:actlink:');
  return { w, a, store, asAdmin, asDelegate, body, everything, links };
}

describe('enforcement with the consent in force', () => {
  it('with consent ENABLED a delegated reviewer records an attributed decision (record carries the person, an erasable link exists); non-identity actions never needed consent', async () => {
    const s = await consented();
    const d = await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.body());
    expect(d, JSON.stringify(d).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
    expect(s.links().length).toBeGreaterThanOrEqual(1);
    expect((await s.everything()).match(REF)?.length).toBeGreaterThan(0);
  }, 120000);

  it('WITHDRAWAL in any licence state: new attributed actions are refused with the explicit reason and write nothing; reads, status and the earlier valid record are preserved', async () => {
    const s = await consented();
    const d = await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.body()); expect(d.ok).toBe(true);
    const off = await s.a.call('ft_identityConsentSet_v1', { action: 'DISABLE' }, { ...s.w.who('admin'), license: LICENSE.expired });
    expect(off).toMatchObject({ ok: true, data: { enabled: false } });
    const linksBefore = s.links().length; const before = await s.everything();   // R76 AUDITLOG: the withdrawal itself is a recorded privacy operation, so the snapshot is taken after it
    // identifiable material actions: decision, approval, role grant (an accountable person is stored)
    const again = await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.body({ justification: 'A second, different justification text for the same item.' }));
    // a delegate's stored role slot is read only for a persistable actor, so authorisation (ROLE_NOT_ASSIGNED) is decided BEFORE the persistence reason: still refused, never recorded
    expect(again).toMatchObject({ ok: false, debugCode: expect.stringMatching(/^(IDENTITY_PERSISTENCE_NOT_APPROVED|ROLE_NOT_ASSIGNED)$/) });
    expect(await s.asAdmin('ft_assignRole_v1', { requestId: rid('grant'), accountId: 'SYN_other', slot: 'APPROVER' })).toMatchObject({ ok: false, debugCode: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect(await s.asAdmin('ft_campCreateCampaign_v1', { campaignKey: 'with-approvers', template: { templateId: 'x', version: 1 }, scope: {}, approvers: ['SYN_approver'], requestId: rid('create') })).toMatchObject({ ok: false });
    expect(s.links().length).toBe(linksBefore);                       // no link written
    expect(await s.everything()).toBe(before);                        // not one cell changed
    // what does not need identity still works, and the valid technical evidence is intact
    const st = await s.asAdmin('ft_getItemStatus_v1', { reviewItemId: s.w.itemId });
    expect(st, JSON.stringify(st).slice(0, 300)).toMatchObject({ ok: true });
    expect(await s.a.call('ft_identityConsentGet_v1', {}, s.w.who('admin'))).toMatchObject({ ok: true, data: { enabled: false, reason: 'DISABLED' } });
  }, 120000);

  it('RACE: consent withdrawn AFTER the guard authorised but BEFORE the commit: the attribution port re-reads it, refuses, and nothing (no record, no link) is written', async () => {
    const s = await consented();
    const real = s.store; let reads = 0;
    const racing: IdentityConsentStore = {
      read: async () => { reads++; const r = await real.read(); return reads <= 1 ? r : { ...r, seq: r.seq + 1, state: 'DISABLED' as const, changedAtMs: 99 }; },   // the guard sees ENABLED, every later read sees the withdrawal
      compareAndSet: (e, n) => real.compareAndSet(e, n),
    };
    (s.a.deps as { identityConsent?: IdentityConsentStore }).identityConsent = racing as never;
    const before = await s.everything(); const linksBefore = s.links().length;
    const d = await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.body());
    expect(d, JSON.stringify(d).slice(0, 300)).toMatchObject({ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(await s.everything()).toBe(before); expect(s.links().length).toBe(linksBefore);
  }, 120000);

  it('a superseded consent text (the stored consent is for an older text) is OFF until the administrator consents to the new text', async () => {
    const s = await consented();
    await s.store.compareAndSet(1, { v: 1, seq: 2, state: 'ENABLED', textVersion: 'ic-0', textHash: 'e'.repeat(64), changedAtMs: 2, enabledAtMs: 2 });
    expect(await s.a.call('ft_identityConsentGet_v1', {}, s.w.who('admin'))).toMatchObject({ ok: true, data: { enabled: false, reason: 'TEXT_VERSION_SUPERSEDED' } });
    expect(await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.body())).toMatchObject({ ok: false, debugCode: expect.stringMatching(/^(IDENTITY_PERSISTENCE_NOT_APPROVED|ROLE_NOT_ASSIGNED)$/) });
    expect(await s.asAdmin('ft_identityConsentSet_v1', ENABLE)).toMatchObject({ ok: true, data: { status: 'APPLIED', enabled: true, seq: 3 } });
    expect((await s.asDelegate('ft_recordDecision_v1', 'reviewer', s.body())).ok).toBe(true);
  }, 120000);
});

describe('erased and unknown identities never satisfy identifiable independent review', () => {
  it('erased (NONE), system, unknown / malformed reviewers and involved persons are UNDETERMINABLE, never INDEPENDENT', () => {
    expect(assessIndependence(NO_ACTOR, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }]).result).toBe('UNDETERMINABLE');                 // reviewer erased
    expect(assessIndependence(SYSTEM_JOB_ACTOR, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }]).result).toBe('UNDETERMINABLE');         // a job is not a person
    for (const unknown of [undefined, null, {}, { kind: 'PSEUDONYM' }, { kind: 'PSEUDONYM', ref: 'unknown' }, { kind: 'UNKNOWN', ref: null }, 'ap1_0000000000000000']) {
      expect(assessIndependence(unknown as never, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }]).result, JSON.stringify(unknown)).toBe('UNDETERMINABLE');
    }
    const other = { kind: 'PSEUDONYM', ref: `ap1_${'2'.repeat(16)}` } as never;
    expect(assessIndependence(other, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }]).result).toBe('INDEPENDENT');                         // control: a real, different person
    expect(assessIndependence(other, [{ role: 'CORRECTIVE_ACTION', actor: ACTOR_A }, { role: 'RISK_ACCEPTANCE', actor: NO_ACTOR }]).result).toBe('UNDETERMINABLE');   // an involved person erased
    expect(assessIndependence(other, [{ role: 'CORRECTIVE_ACTION', actor: NO_ACTOR }]).result).toBe('UNDETERMINABLE');
    expect(assessIndependence(other, []).result).toBe('UNDETERMINABLE');                                                                    // nobody on record (unknown)
  });
  it('an unknown account (no verified identity) is never persistable, with consent ENABLED or not', async () => {
    const a = makeAcceptance({ consent: createInMemoryConsentStore({ v: 1, seq: 1, state: 'ENABLED', textVersion: CONSENT_TEXT_VERSION, textHash: CONSENT_TEXT_HASH, changedAtMs: 1, enabledAtMs: 1 }) });
    for (const accountId of ['unknown', null, '', 'bad id with spaces']) {
      expect(await a.call('ft_recordDecision_v1', { reviewItemId: `rvw_${'1'.repeat(32)}` }, { accountId: accountId as never }), String(accountId)).toMatchObject({ ok: false });
    }
    const r = a.deps.actors.resolve!('unknown', { hmacSha256Hex: () => 'a'.repeat(64) }, true);
    expect(r).toMatchObject({ persistable: false, state: 'NO_VERIFIED_IDENTITY' });
  });
});
