/** R76 PRIV4: ft_privacyFreeText_v1 through the REAL enterprise registry (central authorisation, free floor). Synthetic text only. */
import { describe, it, expect } from 'vitest';
import { registerEnterpriseModules } from '../../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../../src/resolvers/enterprise/modules';
import { createPrivacyModule, privacyModule } from '../../../../src/resolvers/enterprise/modules/privacy';
import { createActorLinkStore } from '../../../../src/infra/enterprise/actorLinkStore';
import { signRedaction } from '../../../../src/domain/enterprise/signingPurpose';
import { makeFixture, scriptedTransport, licensedRequest, fakeResolver, T0 as RT0, testClock } from '../../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { memKv } from '../../../support/remediationHistoryRig.mts';
import { harness } from '../../../__mocks__/decisions-fixtures';

const KEY = 'ft_privacyFreeText_v1';
const NAME_TEXT = 'Accepted for now; ask @jsmith or call +44 7700 900123 about the context.';
async function world(signer: boolean = true) {
  const h = harness(); const kv = memKv();
  const d = await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null, justification: NAME_TEXT }); if (d.status !== 'APPLIED') throw new Error('fixture');
  const lister = { async get(k: string) { return kv.map.get(k); }, async set(k: string, v: unknown) { kv.map.set(k, v); }, async delete(k: string) { kv.map.delete(k); },
    async list(p: string, c: string | null, n: number) { const ks = [...h.store.keys(), ...kv.map.keys()].filter((k) => k.startsWith(p) && (c === null || k > c)).sort(); const keys = ks.slice(0, n); return { keys, nextCursor: ks.length > n ? keys[keys.length - 1] : null }; } };
  const fx = makeFixture({ installSecret: syntheticInstallSecret('synthetic-install-secret-A'), clock: testClock(RT0) });
  const module = createPrivacyModule({ runtime: () => ({ store: h.store, kv: lister as never, links: createActorLinkStore(kv as never), clock: testClock(RT0), random: (n: number) => new Uint8Array(n), adminId: () => 'SYN_admin', self: async () => ({ status: 'UNAVAILABLE' as const }),
    ...(signer ? { transform: { signer: async () => (dg: string) => signRedaction(dg, 'd'.repeat(64), '0c'.repeat(32), 1) } as never } : {}) }) });
  const r = fakeResolver(); registerEnterpriseModules(r, [declareWiring(module)], fx.deps);
  const call = (payload: Record<string, unknown>, lic: Parameters<typeof licensedRequest>[0] = 'active', o: Parameters<typeof licensedRequest>[1] = {}) => r.defs[KEY](licensedRequest(lic, { payload, ...o })) as Promise<any>;
  const text = () => JSON.stringify(h.store.snapshot());
  return { h, call, text, fx, r };
}

describe('registration', () => {
  it('is registered on the privacy module: class ADMIN, FREE capability DELETE_EVIDENCE, attribution NONE', () => {
    expect(Object.keys(privacyModule.resolvers)).toContain(KEY);
    expect(privacyModule.classification[KEY]).toMatchObject({ class: 'ADMIN', capability: 'DELETE_EVIDENCE' });
  });
});
describe('authorisation and input', () => {
  it('a non-administrator is refused before the handler runs', async () => {
    const f = makeFixture({ installSecret: syntheticInstallSecret('synthetic-install-secret-A'), transport: scriptedTransport('NOT_ADMIN') }); const r = fakeResolver();
    registerEnterpriseModules(r, [declareWiring(createPrivacyModule({ runtime: () => { throw new Error('HANDLER_MUST_NOT_RUN'); } }))], f.deps);
    expect(await r.defs[KEY](licensedRequest('active', { payload: { action: 'SCAN' } }))).toMatchObject({ ok: false, status: 'FORBIDDEN' });
  });
  it('refuses unknown fields, a bad action, a bad scope, a missing confirmation word and malformed cursors, and changes nothing', async () => {
    const w = await world(); const snap = w.text();
    for (const [p, code] of [[{ action: 'NOPE' }, 'INVALID_INPUT'], [{ action: 'SCAN', extra: 1 }, 'INVALID_INPUT'], [{ action: 'SCAN', scope: 'ALL_TEXT' }, 'INVALID_INPUT'], [{ action: 'REDACT', scope: 'EVERYTHING', typedConfirmation: 'REDACT' }, 'INVALID_INPUT'],
      [{ action: 'REDACT', scope: 'FLAGGED' }, 'CONFIRMATION_REQUIRED'], [{ action: 'REDACT', scope: 'FLAGGED', typedConfirmation: 'redact' }, 'CONFIRMATION_REQUIRED'],
      [{ action: 'SCAN', cursor: { familyIndex: 9, listCursor: null } }, 'INVALID_INPUT'], [{ action: 'SCAN', cursor: 'x' }, 'INVALID_INPUT'], [{ action: 'REDACT', scope: 'FLAGGED', typedConfirmation: 'REDACT', cursor: { listCursor: 5 } }, 'INVALID_INPUT'],
      [{ action: 'REDACT', scope: 'FLAGGED', typedConfirmation: 'REDACT', cursor: { listCursor: null, other: 1 } }, 'INVALID_INPUT']] as const) {
      expect(await w.call(p as never), JSON.stringify(p)).toMatchObject({ ok: false, code });
    }
    expect(w.text()).toBe(snap);
  });
});
describe('scan and redact', () => {
  it('SCAN reports counts and the plan (redaction available), never the text; REDACT erases the flagged text with a certificate; both work after a licence lapse', async () => {
    for (const lic of ['active', 'expired', 'inactive', 'undefined', 'malformed'] as const) {
      const w = await world();
      const s = await w.call({ action: 'SCAN' }, lic);
      expect(s, lic).toMatchObject({ ok: true, data: { flaggedFields: { DECISION_JUSTIFICATION: 1 }, redactionAvailable: true, confirmWord: 'REDACT' } });
      expect(s.data.plan[0]).toMatchObject({ state: 'REDACTION_AVAILABLE', erased: false, nextAction: 'REDACT_FLAGGED_TEXT' });
      expect(JSON.stringify(s)).not.toMatch(/jsmith|7700/);
      expect(w.text()).toContain('jsmith');
      const r = await w.call({ action: 'REDACT', scope: 'FLAGGED', typedConfirmation: 'REDACT' }, lic);
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true, data: { status: 'COMPLETE_FOR_SCANNED', itemsRedacted: 1, erasureState: 'ERASED_FOR_REDACTED_FIELDS', fieldsRedacted: { DECISION_JUSTIFICATION: 1 } } });
      expect(JSON.stringify(r)).not.toMatch(/jsmith|7700|clean/i);
      expect(w.text()).not.toContain('jsmith');
      const again = await w.call({ action: 'SCAN' }, lic); expect(again.data.flaggedFields).toEqual({});   // nothing flagged is NOT "clean": the report stays PATTERN_MATCH_ONLY
      expect(again.data.reliability).toBe('PATTERN_MATCH_ONLY');
    }
  });
  it('without the signing key the redaction is MIGRATION_PENDING, nothing changed, never success', async () => {
    const w = await world(false); const snap = w.text();
    const r = await w.call({ action: 'REDACT', scope: 'FLAGGED', typedConfirmation: 'REDACT' });
    expect(r).toMatchObject({ ok: true, data: { status: 'MIGRATION_PENDING', pending: 1, blocked: ['SIGNING_KEY_UNAVAILABLE'], erasureState: 'NOTHING_REDACTED' } }); expect(w.text()).toBe(snap);
  });
});
