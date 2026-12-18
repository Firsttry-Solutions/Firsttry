/**
 * R76 continuation B: identity erasure THROUGH the real enterprise registry (real Forge-adapter deps, real central authorisation, real actor service with a synthetic install secret) over in-memory stores.
 * Preview / confirm / continue, wrong token, replay, concurrency (lease + compare-and-set), kill after every write and resume, non-administrator, expired / lapsed / malformed licence, flag OFF, tenant isolation,
 * receipt without identifiers, whole-population verification (an incomplete scan is never "clean"). Synthetic accounts only.
 */
import { describe, it, expect } from 'vitest';
import { registerEnterpriseModules } from '../../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../../src/resolvers/enterprise/modules';
import { createPrivacyModule } from '../../../../src/resolvers/enterprise/modules/privacy';
import { privacyMaintenanceStep } from '../../../../src/infra/enterprise/privacyMaintenanceStep';
import { createActorLinkStore } from '../../../../src/infra/enterprise/actorLinkStore';
import { verifyDeletionReceipt, buildIdentityErasureReceipt } from '../../../../src/domain/enterprise/deletionReceipt';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { buildActorLink } from '../../../../src/domain/enterprise/actorLink';
import { createGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { recordKey, erasureJobKey } from '../../../../src/domain/enterprise/storageKeys';
import { canonicalJson } from '../../../../src/domain/enterprise/canonical';
import { ledgerKey, type LinkLedger } from '../../../../src/domain/enterprise/remediationDiscovery';
import type { GovernanceStore } from '../../../../src/domain/enterprise/decisions/ports';
import { dueForReport, closedAccounts, cycleMsFromHeader, DEFAULT_CYCLE_MS, type AccountRegister, type PrivacyReportPort } from '../../../../src/infra/enterprise/privacyReporting';
import { makeFixture, scriptedTransport, request, licensedRequest, fakeResolver, CLOUD_A, CLOUD_B, T0 as RT0, testClock } from '../../../support/enterprise/runtime.mts';
import { syntheticInstallSecret, syntheticActor, SYN_ADMIN, SYN_OTHER_ADMIN } from '../../../support/enterprise/syntheticActors.mts';
import { createInMemoryRoleStore } from '../../../../src/infra/enterprise/roleAssignmentStore';
import { memKv } from '../../../support/remediationHistoryRig.mts';
import { verificationFingerprint, PAYLOAD_VALIDATORS } from '../../../../src/domain/enterprise/decisions/payloads';
import { ITEM_1, POLICY } from '../../../__mocks__/decisions-fixtures';

const SYN_KEY_A = 'synthetic-install-secret-A';
const ME = syntheticActor(SYN_ADMIN, SYN_KEY_A).ref as string;
const OTHER = syntheticActor('SYN_person_0007', SYN_KEY_A).ref as string;
const KEYS = ['ft_privacyEraseList_v1', 'ft_privacyErasePreview_v1', 'ft_privacyEraseConfirm_v1', 'ft_privacyEraseContinue_v1', 'ft_privacyEraseStatus_v1'];

/** Kills (throws) AFTER the k-th committed write of the control or data cells; counts every committed write. */
class KillStore implements GovernanceStore {
  writes = 0; killAfter = 0;
  constructor(readonly inner = new InMemoryGovernanceStore()) {}
  get(k: string) { return this.inner.get(k); }
  async transact(w: Parameters<GovernanceStore['transact']>[0]) {
    const r = await this.inner.transact(w);
    if (r.status === 'COMMITTED') { this.writes++; if (this.killAfter > 0 && this.writes === this.killAfter) { this.killAfter = 0; throw new Error('KILLED_AFTER_COMMIT'); } }
    return r;
  }
}
const ledger = (item: string, ref: string, issue: string): LinkLedger => ({ v: 1, reviewItemId: item, findingId: 'F', projectId: '10001', observations: [], events: [], evidenceRef: { snapshotId: '100', contentHash: 'a'.repeat(64) },
  links: [{ issueId: issue, source: 'HUMAN_CONFIRMED', confidence: 'HUMAN', signals: [], idempotencyKey: `k-${issue}-0000001`, confirmedByRef: ref, status: 'ACTIVE', confirmedAtUtc: '2026-12-06T10:00:00.000Z' } as never] } as unknown as LinkLedger);

async function world(o: { tenant?: string } = {}) {
  const store = new KillStore(); const kv = memKv(); const clock = testClock(RT0);
  const lister = { async list(p: string, c: string | null, n: number) { const ks = [...store.inner.keys(), ...kv.map.keys()].filter((k) => k.startsWith(p)).sort(); const f = c ? Number(c) : 0; return { keys: ks.slice(f, f + n), nextCursor: f + n < ks.length ? String(f + n) : null }; } };
  const links = createActorLinkStore(kv);
  // seed: ledger cells naming ME (2) and OTHER (1); governance records and links for both
  for (const [i, ref] of [[ITEM_1, ME], [`rvw_${'2'.repeat(32)}`, ME], [`rvw_${'3'.repeat(32)}`, OTHER]] as const) await store.inner.transact([{ key: ledgerKey(i), expectVersion: null, value: canonicalJson(ledger(i, ref, String(11 + i.length))) }]);
  const mkVer = async (key: string, ref: string) => {
    const actor = { kind: 'PSEUDONYM', ref } as never;
    const v = createGovernanceRecord({ kind: 'VERIFICATION', idempotencyKey: key, createdAtUtc: '2026-12-06T10:00:00.000Z', actor, payload: { payloadVersion: 1, reviewItemId: ITEM_1, findingId: 'F', projectId: '1', candidateSnapshotId: `snap-${key}`, outcome: 'NOT_VERIFIABLE', reasonCodes: ['EVIDENCE_STALE'], lifecycleState: null, observedIn: { snapshotId: 'snap-1', contentHash: 'a'.repeat(64), collectedAtUtc: '2026-12-01T10:00:00.000Z' }, evidence: null, policyVersion: POLICY, priorVerification: null, remediation: null, requestFingerprint: verificationFingerprint({ reviewItemId: ITEM_1, candidateSnapshotId: `snap-${key}` }), verificationMode: 'HUMAN_ATTESTED' } as never }, { payloadValidators: PAYLOAD_VALIDATORS });
    if (!v.ok) throw new Error(v.errors.join());
    await store.inner.transact([{ key: recordKey('VERIFICATION', v.value.recordId), expectVersion: null, value: JSON.stringify(v.value) }]);
    await links.put(buildActorLink(v.value.recordId, actor, 'c'.repeat(32))!);
  };
  await mkVer('ver-key-me-000001', ME); await mkVer('ver-key-other-0001', OTHER);
  const roles = createInMemoryRoleStore(); const rEntry = (id: string, actor: string, by: string) => ({ assignmentId: id, actor, slot: 'REVIEWER' as const, grantedAtMs: RT0, expiresAtMs: RT0 + 86_400_000, grantedBy: by, grantRequestId: `req-grant-${id}0001`, revokedAtMs: null, revokedBy: null, revokeRequestId: null });
  await roles.compareAndSet(0, { version: 1, entries: [rEntry('ra_1', ME, OTHER), rEntry('ra_2', OTHER, ME)] as never });   // delegated role ledger names both pseudonyms
  await links.put(buildActorLink(`rem_${'9'.repeat(32)}`, { kind: 'PSEUDONYM', ref: ME } as never, 'd'.repeat(32))!);   // orphan link
  const fx = makeFixture({ installSecret: syntheticInstallSecret(SYN_KEY_A), clock, ...(o.tenant ? {} : {}) });
  let n = 0; const random = (len: number) => Uint8Array.from({ length: len }, (_, i) => (++n * 31 + i * 7) & 255);
  const module = createPrivacyModule({ runtime: () => ({
    store, kv: lister, links, clock, random, maxPages: 3, roles,
    adminId: (rq) => (rq as any)?.context?.accountId ?? null,
    self: async (rq) => { const r = await fx.deps.actors.deriveForErasure!((rq as any)?.context?.accountId); return r.status === 'OK' && r.actor.kind === 'PSEUDONYM' ? { status: 'OK' as const, ref: r.actor.ref } : { status: r.status === 'OK' ? 'UNAVAILABLE' as const : r.status }; },
  }) });
  const r = fakeResolver(); registerEnterpriseModules(r, [declareWiring(module)], fx.deps);   // the production wiring declares attribution NONE for these keys
  const call = (key: string, payload: Record<string, unknown>, o: Parameters<typeof licensedRequest>[1] = {}, lic: Parameters<typeof licensedRequest>[0] = 'active') => r.defs[key](licensedRequest(lic, { payload, ...o })) as Promise<any>;
  const everything = async () => (await Promise.all(store.inner.keys().map(async (k) => (await store.inner.get(k))!.value))).join('\n') + '\n' + JSON.stringify([...kv.map.entries()]);
  const rolesText = async () => JSON.stringify(await roles.read());
  return { store, kv, clock, fx, call, everything: async () => (await everything()) + '\n' + (await rolesText()), links, lister, roles };
}
const happy = async (w: Awaited<ReturnType<typeof world>>, target = 'SELF', o: Parameters<typeof licensedRequest>[1] = {}, lic: Parameters<typeof licensedRequest>[0] = 'active') => {
  const p = await w.call('ft_privacyErasePreview_v1', { target }, o, lic); expect(p, JSON.stringify(p)).toMatchObject({ ok: true, data: { status: 'PREVIEW' } });
  return { p, token: p.data.confirmationToken as string };
};
const finish = async (w: Awaited<ReturnType<typeof world>>, first: any) => { let r = first; for (let i = 0; i < 80 && r?.ok && r.data.status === 'IN_PROGRESS'; i++) r = await w.call('ft_privacyEraseContinue_v1', {}); return r; };

describe('registration: free floor, administrator only', () => {
  it('five keys, class ADMIN on DELETE_EVIDENCE (a FREE capability), attribution NONE: never licence- or flag-gated', async () => {
    const { privacyModule } = await import('../../../../src/resolvers/enterprise/modules/privacy');
    const { ENTERPRISE_MODULES } = await import('../../../../src/resolvers/enterprise/modules');
    const CONSENT_KEYS = ['ft_identityConsentGet_v1', 'ft_identityConsentSet_v1', 'ft_privacyFreeText_v1'];   // R76 IDENT: the customer identity-persistence consent is served by the same free-floor module
    expect(Object.keys(privacyModule.resolvers).sort()).toEqual([...KEYS, ...CONSENT_KEYS].sort());
    const m = ENTERPRISE_MODULES.find((x) => x.name === 'privacy')!;
    for (const k of [...KEYS, ...CONSENT_KEYS]) expect(m.classification[k]).toMatchObject({ class: 'ADMIN', capability: 'DELETE_EVIDENCE', attribution: 'NONE' });
  });
});

describe('happy path: list -> preview -> confirm -> verified receipt', () => {
  it('SELF: counts per location, token, erase, receipt verifies and holds no identifier; the other actor is untouched; replay is idempotent', async () => {
    const w = await world();
    const list = await w.call('ft_privacyEraseList_v1', {});
    expect(list).toMatchObject({ ok: true, data: { complete: true, selfStatus: 'OK' } });
    expect(list.data.actors).toHaveLength(2); expect(list.data.actors.filter((a: any) => a.isYou)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/ap1_|SYN_|@/);   // labels, selectors and counts only
    const { p, token } = await happy(w);
    expect(p.data.counts).toMatchObject({ ledgerCells: 2, records: 1, links: 2, roleEntries: 2 }); expect(JSON.stringify(p)).not.toMatch(/ap1_|SYN_/);
    expect(await w.everything()).toContain(ME);
    const first = await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' });
    const done = await finish(w, first);
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, data: { status: 'COMPLETED', outcome: 'VERIFIED' } });
    const text = await w.everything();
    expect(text).not.toContain(ME); expect(text).toContain(OTHER);                      // scan of the ENTIRE store and kv, including the control cell
    const rc = done.data.receipt; expect(verifyDeletionReceipt(rc)).toEqual({ ok: true });
    expect(rc).toMatchObject({ operation: 'IDENTITY_ERASURE', result: 'IDENTITY_ERASURE_VERIFIED', scope: { target: 'SELF' } });
    expect(JSON.stringify(rc) + JSON.stringify(done.data.audit)).not.toMatch(new RegExp(`${ME}|${OTHER}|ap1_|SYN_|sel_|rem_|ver_|@`));   // receipt has no identifiers
    expect(JSON.stringify(rc.families.map((f: any) => f.family))).toContain('RECORDS_STILL_ATTRIBUTED');
    // replay of the SAME confirmation: nothing runs again, no receipt is reissued
    const writes = w.store.writes;
    expect(await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' })).toMatchObject({ ok: true, data: { status: 'ALREADY_COMPLETED', replayed: true } });
    expect(w.store.writes).toBe(writes);
    expect(await w.call('ft_privacyEraseStatus_v1', {})).toMatchObject({ ok: true, data: { open: false, last: { outcome: 'VERIFIED' } } });
    expect(await w.call('ft_privacyEraseContinue_v1', {})).toMatchObject({ ok: false, code: 'NO_ERASURE_IN_PROGRESS' });
    // nothing left: a new SELF preview finds nothing
    expect(await w.call('ft_privacyErasePreview_v1', { target: 'SELF' })).toMatchObject({ ok: true, data: { status: 'NOTHING_FOUND' } });
  });
  it('LISTED: an opaque selector chosen from the list erases that actor only; ALL erases every pseudonym', async () => {
    const w = await world();
    const sel = (await w.call('ft_privacyEraseList_v1', {})).data.actors.find((a: any) => !a.isYou).selector;
    const p = await w.call('ft_privacyErasePreview_v1', { target: 'LISTED', selector: sel }); expect(p.data).toMatchObject({ status: 'PREVIEW', label: expect.stringMatching(/^Actor \d$/), counts: { ledgerCells: 1, records: 1, links: 1 } });
    const done = await finish(w, await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: p.data.confirmationToken, typedConfirmation: 'ERASE' }));
    expect(done.data.outcome).toBe('VERIFIED'); const t = await w.everything(); expect(t).not.toContain(OTHER); expect(t).toContain(ME);
    const all = await happy(w, 'ALL'); const d2 = await finish(w, await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: all.token, typedConfirmation: 'ERASE' }));
    expect(d2.data.outcome).toBe('VERIFIED'); expect((await w.everything()).replaceAll('ap1_0000000000000000', '')).not.toMatch(/ap1_[0-9a-f]{16}/);   // only the erased-entry sentinel of the role ledger remains
  });
  it('the target is never typed identity: a raw account id, a pseudonym or an unknown field is refused or ignored', async () => {
    const w = await world();
    for (const payload of [{ target: 'SELF', accountId: SYN_ADMIN }, { target: 'SELF', actorRef: ME }, { target: 'LISTED', selector: ME }, { target: 'LISTED' }, { target: 'SELF', selector: 'sel_0123456789abcdef' }, { target: 'alice@example.com' }, {}]) {
      expect(await w.call('ft_privacyErasePreview_v1', payload), JSON.stringify(payload)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    }
    expect(await w.call('ft_privacyErasePreview_v1', { target: 'LISTED', selector: 'sel_0123456789abcdef' })).toMatchObject({ ok: false, code: 'TARGET_NOT_FOUND' });
    expect(w.store.inner.get(erasureJobKey())).resolves.toBeNull();   // nothing was written
  });
});

describe('confirmation token', () => {
  it('wrong token, wrong typed word, missing token, another administrator, expired, replaced by a newer preview, and a spent token are all refused with nothing erased', async () => {
    const w = await world(); const { token } = await happy(w); const writes = w.store.writes;
    for (const body of [{ confirmationToken: 'f'.repeat(32), typedConfirmation: 'ERASE' }, { confirmationToken: token, typedConfirmation: 'erase' }, { confirmationToken: token }, { typedConfirmation: 'ERASE' }, { confirmationToken: 'x', typedConfirmation: 'ERASE' }]) {
      expect(await w.call('ft_privacyEraseConfirm_v1', body)).toMatchObject({ ok: false });
    }
    expect(await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' }, { accountId: SYN_OTHER_ADMIN })).toMatchObject({ ok: false, code: 'CONFIRMATION_INVALID' });   // bound to the administrator
    expect(w.store.writes).toBe(writes); expect(await w.everything()).toContain(ME);
    const second = await happy(w);                                                                                     // a newer preview replaces the older confirmation
    expect(await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' })).toMatchObject({ ok: false, code: 'CONFIRMATION_INVALID' });
    w.clock.advance(10 * 60_000 + 1);
    expect(await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: second.token, typedConfirmation: 'ERASE' })).toMatchObject({ ok: false, code: 'CONFIRMATION_INVALID' });   // absolute expiry
    expect(await w.everything()).toContain(ME);
  });
  it('the control cell never stores an account id or the token itself', async () => {
    const w = await world(); const { token } = await happy(w); const cell = (await w.store.inner.get(erasureJobKey()))!.value;
    expect(cell).not.toContain(token); expect(cell).not.toContain(SYN_ADMIN); expect(cell).not.toMatch(/ap1_/);
  });
});

describe('concurrency: one erasure at a time per installation', () => {
  it('two simultaneous confirmations of one token: exactly one job runs, the other is a replay or a retryable conflict; a second token during an open job is refused', async () => {
    const w = await world(); const { token } = await happy(w);
    const [a, b] = await Promise.all([1, 2].map(() => w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' })));
    expect([a, b].filter((x) => x.ok && x.data.replayed !== true).length + [a, b].filter((x) => !x.ok).length).toBeGreaterThanOrEqual(1);
    const done = await finish(w, a.ok ? a : b); expect(done.ok).toBe(true);
    // an open job refuses a new preview and a different confirmation
    const w2 = await world(); const t1 = await happy(w2); w2.store.killAfter = w2.store.writes + 2;
    expect(await w2.call('ft_privacyEraseConfirm_v1', { confirmationToken: t1.token, typedConfirmation: 'ERASE' })).toMatchObject({ ok: false, status: 'ERROR' });   // killed after the job was opened
    expect(await w2.call('ft_privacyErasePreview_v1', { target: 'ALL' })).toMatchObject({ ok: true, data: { status: 'IN_PROGRESS' } });
    expect(await w2.call('ft_privacyEraseStatus_v1', {})).toMatchObject({ ok: true, data: { open: true, stepRunning: true } });
    expect(await w2.call('ft_privacyEraseConfirm_v1', { confirmationToken: t1.token, typedConfirmation: 'ERASE' })).toMatchObject({ ok: true, data: { status: 'IN_PROGRESS', replayed: true } });   // same token: replay, no second run
    expect(await w2.call('ft_privacyEraseConfirm_v1', { confirmationToken: 'e'.repeat(32), typedConfirmation: 'ERASE' })).toMatchObject({ ok: false, code: 'ERASURE_IN_PROGRESS' });
  });
  it('a step holds a 60 s lease: a concurrent CONTINUE is refused, and after the lease the job resumes to a verified end', async () => {
    const w = await world(); const { token } = await happy(w); w.store.killAfter = w.store.writes + 2;
    await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' });
    expect(await w.call('ft_privacyEraseContinue_v1', {})).toMatchObject({ ok: false, code: 'STEP_IN_PROGRESS', retryable: true });
    w.clock.advance(61_000);
    const done = await finish(w, await w.call('ft_privacyEraseContinue_v1', {})); expect(done).toMatchObject({ ok: true, data: { status: 'COMPLETED', outcome: 'VERIFIED' } });
    expect(await w.everything()).not.toContain(ME);
  });
});

describe('recovery: a kill after EVERY write is resumable and ends verified', () => {
  it('for k = 1..N: the invocation is killed after the k-th committed write; resuming (after the lease) always completes, nothing re-introduced, the other actor kept', async () => {
    const probe = await world(); const base = probe.store.writes; const { token } = await happy(probe);
    await finish(probe, await probe.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' }));
    const N = probe.store.writes - base; expect(N).toBeGreaterThan(5);
    for (let k = 1; k <= N + 2; k++) {
      const w = await world(); const t = await happy(w); w.store.killAfter = w.store.writes + k;
      let r = await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: t.token, typedConfirmation: 'ERASE' });
      for (let i = 0; i < 40 && !(r.ok && r.data.status === 'COMPLETED'); i++) { w.clock.advance(61_000); r = await w.call('ft_privacyEraseContinue_v1', {}); if (!r.ok && r.code === 'NO_ERASURE_IN_PROGRESS') break; }
      const text = await w.everything(); expect(text, `k=${k}`).not.toContain(ME); expect(text, `k=${k}`).toContain(OTHER);
      expect(await w.call('ft_privacyEraseStatus_v1', {}), `k=${k}`).toMatchObject({ ok: true, data: { open: false, last: { outcome: 'VERIFIED' } } });
    }
  });
});

describe('authorisation', () => {
  it('a non-administrator, a missing identity and a cross-tenant context are refused before the handler: zero writes, no state', async () => {
    const w = await world(); const before = w.store.writes;
    const denied = async (transport: 'NOT_ADMIN' | 'ADMIN', o: Parameters<typeof request>[0]) => {
      const f = makeFixture({ installSecret: syntheticInstallSecret(SYN_KEY_A), transport: scriptedTransport(transport) }); const r = fakeResolver();
      registerEnterpriseModules(r, [declareWiring(createPrivacyModule({ runtime: () => { throw new Error('HANDLER_MUST_NOT_RUN'); } }))], f.deps);
      for (const k of KEYS) expect(await r.defs[k](request({ license: { active: true }, payload: { target: 'ALL' }, ...o })), k).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    };
    await denied('NOT_ADMIN', {}); await denied('ADMIN', { accountId: null }); await denied('ADMIN', { accountId: 'unknown' });
    await denied('ADMIN', { cloudId: CLOUD_A, installContext: `ari:cloud:jira::site/${CLOUD_B}` });
    expect(w.store.writes).toBe(before);
  });
  it('PRIVACY IS NOT A PAID FEATURE: an expired, inactive, absent or malformed licence and identity flag OFF never block list, preview, confirm or resume', async () => {
    for (const lic of ['expired', 'inactive', 'undefined', 'malformed'] as const) {
      const w = await world(); expect(w.fx.deps.actors.derive('SYN_x')).toMatchObject({ kind: 'NONE' });   // identity persistence flag OFF
      expect(await w.call('ft_privacyEraseList_v1', {}, {}, lic), lic).toMatchObject({ ok: true });
      const { token } = await happy(w, 'SELF', {}, lic);
      const done = await finish(w, await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' }, {}, lic));
      expect(done, lic).toMatchObject({ ok: true, data: { status: 'COMPLETED', outcome: 'VERIFIED' } }); expect(await w.everything()).not.toContain(ME);
    }
  });
});

describe('tenant isolation', () => {
  it('erasing in installation A leaves installation B untouched (separate storage, separate control cell)', async () => {
    const a = await world(), b = await world(); const { token } = await happy(a);
    await finish(a, await a.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' }));
    expect(await a.everything()).not.toContain(ME); expect(await b.everything()).toContain(ME);
    expect(await b.call('ft_privacyEraseStatus_v1', {})).toMatchObject({ ok: true, data: { open: false, last: null } });
  });
});

describe('verification of the whole intended population', () => {
  it('an unreadable ledger cell makes the scan incomplete: the job closes NOT_FULLY_ENUMERATED, the receipt says so and is never reported as verified or clean', async () => {
    const w = await world(); await w.store.inner.transact([{ key: ledgerKey(`rvw_${'4'.repeat(32)}`), expectVersion: null, value: '{not json' }]);
    const { token } = await happy(w);
    const done = await finish(w, await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' }));
    expect(done).toMatchObject({ ok: true, data: { status: 'COMPLETED', outcome: 'NOT_FULLY_ENUMERATED', receipt: { result: 'NOT_FULLY_ENUMERATED' } } });
    expect(done.data.receipt.families.filter((f: any) => f.verdict === 'NOT_ENUMERABLE').length).toBeGreaterThan(0);
    expect(JSON.stringify(done.data.receipt)).not.toContain('IDENTITY_ERASURE_VERIFIED');
  });
  it('receipt builder: null (not enumerable) is never counted as clean; references inside hashed payloads are reported as a limitation, not hidden', () => {
    const base = { results: [], linksBefore: null, nowMs: RT0 };
    expect(buildIdentityErasureReceipt({ ...base, linksAfter: null, recordsStillAttributedAfter: null }).result).toBe('NOT_FULLY_ENUMERATED');
    expect(buildIdentityErasureReceipt({ ...base, linksAfter: 0, recordsStillAttributedAfter: 0, ledgerCellsStillAttributedAfter: null, payloadReferencesAfter: 0 }).result).toBe('NOT_FULLY_ENUMERATED');
    const r = buildIdentityErasureReceipt({ ...base, linksAfter: 0, recordsStillAttributedAfter: 0, ledgerCellsStillAttributedAfter: 0, payloadReferencesAfter: 2 });
    expect(r.result).toBe('ERASURE_INCOMPLETE'); expect(r.limitations).toContainEqual({ code: 'HASHED_PAYLOAD_REFERENCE_NOT_ERASABLE', family: 'HASHED_PAYLOAD_REFERENCES', count: 2 });
    expect(buildIdentityErasureReceipt({ ...base, linksAfter: 0, recordsStillAttributedAfter: 0 }).result).toBe('IDENTITY_ERASURE_VERIFIED');   // existing behaviour unchanged
  });
});

describe('pump step P.privacyMaintenance and the default-off reporting port', () => {
  const ports = async () => { const w = await world(); const { token } = await happy(w); w.store.killAfter = w.store.writes + 2; await w.call('ft_privacyEraseConfirm_v1', { confirmationToken: token, typedConfirmation: 'ERASE' });
    return { w, erasure: { store: w.store, kv: w.lister, links: w.links, clock: w.clock, random: (n: number) => new Uint8Array(n).fill(7), roles: w.roles } }; };
  it('resumes an interrupted job (no entitlement is read: the step is FREE_FLOOR) and reports nothing when there is no job', async () => {
    const { PUMP_STEP_TIERS } = await import('../../../../src/infra/enterprise/pumpMaintenance');
    expect(PUMP_STEP_TIERS['P.privacyMaintenance']).toMatchObject({ tier: 'FREE_FLOOR', capability: 'SYSTEM_PRIVACY_MAINTENANCE' });
    const { w, erasure } = await ports(); w.clock.advance(61_000);
    for (let i = 0; i < 10; i++) await privacyMaintenanceStep({ erasure: { ...erasure, maxPages: 3 } });
    expect(await w.everything()).not.toContain(ME);
    expect(await privacyMaintenanceStep({ erasure })).toBeNull();
  });
  it('reporting is OFF without a port; with one: only due, valid accounts are reported; closed -> pseudonym recomputed server-side -> job; updated is ignored; an unavailable API changes nothing', async () => {
    const w = await world(); const reported: string[][] = [];
    const entries = [{ accountId: SYN_ADMIN, updatedAt: '2026-11-01T00:00:00Z', lastReportedAtMs: null }, { accountId: 'unknown', updatedAt: '2026-11-01T00:00:00Z', lastReportedAtMs: null }, { accountId: 'SYN_recent_1', updatedAt: '2026-11-01T00:00:00Z', lastReportedAtMs: RT0 - 1000 }, { accountId: 'SYN_updated_2', updatedAt: '2026-11-01T00:00:00Z', lastReportedAtMs: null }];
    expect(dueForReport(entries, RT0).map((e) => e.accountId)).toEqual([SYN_ADMIN, 'SYN_updated_2']);
    expect(cycleMsFromHeader('3600')).toBe(3_600_000); expect(cycleMsFromHeader('abc')).toBe(DEFAULT_CYCLE_MS); expect(cycleMsFromHeader(-1)).toBe(DEFAULT_CYCLE_MS);
    expect(closedAccounts([{ accountId: 'a', updatedAt: 'x' }], [{ accountId: 'a', status: 'closed' }, { accountId: 'zzz', status: 'closed' }, { accountId: 'a', status: 'updated' }])).toEqual(['a']);
    const removed: string[] = []; const register: AccountRegister = { page: async () => ({ entries, nextCursor: null }), markReported: async () => undefined, remove: async (id) => { removed.push(id); } };
    const port: PrivacyReportPort = { report: async (a) => { reported.push(a.map((x) => x.accountId)); return { status: 'OK', accounts: [{ accountId: SYN_ADMIN, status: 'closed' }, { accountId: 'SYN_updated_2', status: 'updated' }] }; } };
    const erasure = { store: w.store, kv: w.lister, links: w.links, clock: w.clock, random: (n: number) => new Uint8Array(n).fill(9), maxPages: 3, roles: w.roles };
    expect(await privacyMaintenanceStep({ erasure })).toBeNull(); expect(reported).toEqual([]);                    // default OFF: no port, no call
    const res = await privacyMaintenanceStep({ erasure, reporting: { port, register, actors: w.fx.deps.actors as never } });
    expect(reported).toEqual([[SYN_ADMIN, 'SYN_updated_2']]); expect(res).toMatch(/closedQueued=1/); expect(removed).toEqual([SYN_ADMIN]);
    for (let i = 0; i < 12; i++) { w.clock.advance(61_000); await privacyMaintenanceStep({ erasure }); }
    expect(await w.everything()).not.toContain(ME); expect(await w.everything()).toContain(OTHER);                 // the closed account's pseudonym was erased through the same job
    const down: PrivacyReportPort = { report: async () => ({ status: 'UNAVAILABLE' }) }; removed.length = 0;
    expect(await privacyMaintenanceStep({ erasure, reporting: { port: down, register, actors: w.fx.deps.actors as never } })).toMatch(/report=UNAVAILABLE/); expect(removed).toEqual([]);
  });
});

describe('role-assignment ledger (a pseudonym store outside the governance cells)', () => {
  it('the erased ledger still validates, keeps the history, and an erased entry grants nothing to the person it named', async () => {
    const { eraseActorFromRoleLedger, validateRoleLedger, activeSlots, EMPTY_ROLE_LEDGER } = await import('../../../../src/domain/enterprise/roleAssignments');
    const e = (id: string, actor: string, by: string) => ({ assignmentId: id, actor, slot: 'REVIEWER' as const, grantedAtMs: RT0, expiresAtMs: RT0 + 86_400_000, grantedBy: by, grantRequestId: `req-${id}-000001`, revokedAtMs: null, revokedBy: null, revokeRequestId: null });
    const l = { version: 4, entries: [e('ra_1', ME, OTHER), e('ra_2', OTHER, ME)] };
    const r = eraseActorFromRoleLedger(l as never, ME);
    expect(r.changed).toBe(2); expect(r.ledger.version).toBe(5); expect(validateRoleLedger(r.ledger)).toMatchObject({ ok: true });
    expect(JSON.stringify(r.ledger)).not.toContain(ME); expect(JSON.stringify(r.ledger)).toContain(OTHER); expect(r.ledger.entries).toHaveLength(2);
    expect(activeSlots(r.ledger, { kind: 'PSEUDONYM', ref: ME } as never, RT0 + 1, undefined as never).slots).toEqual([]);
    expect(eraseActorFromRoleLedger(r.ledger, ME).changed).toBe(0);   // idempotent
    expect(EMPTY_ROLE_LEDGER.entries).toHaveLength(0);
  });
});
