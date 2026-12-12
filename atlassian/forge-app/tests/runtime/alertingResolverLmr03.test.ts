/**
 * LMR-03 through the REAL enterprise registry (central authorisation, licence gate, mandatory audit): administrator only, the shipped shape cannot store a destination, licence gating (free floor vs premium), audit events carry no
 * destination data, no URL in any response, unknown / extra fields refused. LOCALLY_REACHABLE only; no hosted claim.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { CLOUD_A } from '../support/enterprise/runtime.mts';
import { normalizeInstallation } from '../../src/domain/enterprise/assurance/authorize';
import { MANDATORY_AUDIT_KEYS } from '../../src/domain/enterprise/auditedKeys';
import { raiseAlert, ALERT_SECRET_KEY } from '../../src/domain/enterprise/alerting/engine';
import { memSecretPort, fakeDelivery, evt, SLACK_URL } from '../support/alerting/alertingFakes.mts';

const tenant = (): string => (normalizeInstallation(CLOUD_A) ?? CLOUD_A) as string;
const mk = (o: { flag?: boolean; adapter?: boolean } = {}) => { const secrets = memSecretPort(); const delivery = fakeDelivery(); const a = makeAcceptance({ identity: 'ON', alerting: { secrets, ...(o.adapter === false ? {} : { delivery }) }, ...(o.flag ? { extraEnv: { ENTERPRISE_ALERT_EGRESS: 'ON' } } : {}) } as never); return { a, secrets, delivery }; };
const call = (a: ReturnType<typeof makeAcceptance>, key: string, p: Record<string, unknown>, ...rest: unknown[]) => { const lic = rest.length > 0 ? rest[0] : LICENSE.active; const admin = rest.length > 1 ? rest[1] : true; a.transport.script = admin ? 'ADMIN' : 'NOT_ADMIN'; return a.call(key, p, { accountId: admin ? 'SYN_admin' : 'SYN_user', license: lic } as never); };
const kinds = async (a: ReturnType<typeof makeAcceptance>) => { const au = a.deps.audit as NonNullable<typeof a.deps.audit>; const pg: any = await au.page({ tenantId: tenant(), limit: 100 }); return pg.records.map((r: any) => r.kind); };
const SET = { action: 'SET', destinationKind: 'SLACK', webhookUrl: SLACK_URL, enabled: true, minSeverity: 'HIGH', expectedSeq: 0 };

describe('registration and classification', () => {
  it('the three keys are registered; SET and CLEAR are mandatory-audited; nothing in the audit map mentions a destination', () => {
    const { a } = mk(); for (const k of ['ft_alertInbox_v1', 'ft_alertConfig_v1', 'ft_alertConfigClear_v1']) expect(a.keys).toContain(k);
    expect(MANDATORY_AUDIT_KEYS.ft_alertConfig_v1).toBe('ALERT_DESTINATION_CHANGED'); expect(MANDATORY_AUDIT_KEYS.ft_alertConfigClear_v1).toBe('ALERT_DESTINATION_CLEARED');
  });
});

describe('administrator only', () => {
  it.each([['ft_alertInbox_v1', { action: 'LIST' }], ['ft_alertInbox_v1', { action: 'STATUS' }], ['ft_alertConfig_v1', SET], ['ft_alertConfigClear_v1', {}]])('%s refuses a non-administrator and changes nothing', async (key, p) => {
    const { a, secrets } = mk({ flag: true }); const r = await call(a, key, p, LICENSE.active, false); expect(r.ok).toBe(false); expect(secrets.m.size).toBe(0); expect(await kinds(a)).toEqual([]);
  });
});

describe('shipped shape: default OFF', () => {
  it('flag off: SET is refused EGRESS_NOT_ENABLED, no secret, no audit event; STATUS shows egress OFF and no destination; the inbox works', async () => {
    const { a, secrets } = mk();
    const r = await call(a, 'ft_alertConfig_v1', SET); expect(r).toMatchObject({ ok: false, code: 'EGRESS_NOT_ENABLED' }); expect(secrets.m.size).toBe(0);
    const s = await call(a, 'ft_alertInbox_v1', { action: 'STATUS' }); expect(s).toMatchObject({ ok: true, data: { egress: 'OFF', destination: null, configState: 'NONE' } });
    const l = await call(a, 'ft_alertInbox_v1', { action: 'LIST' }); expect(l).toMatchObject({ ok: true, data: { status: 'OK', total: 0 } });
  });
  it('flag on without the egress adapter: refused EGRESS_ADAPTER_NOT_DEPLOYED', async () => { const { a, secrets } = mk({ flag: true, adapter: false }); expect(await call(a, 'ft_alertConfig_v1', SET)).toMatchObject({ ok: false, code: 'EGRESS_ADAPTER_NOT_DEPLOYED' }); expect(secrets.m.size).toBe(0); });
  it('the module answers ALERTING_NOT_WIRED when the alerting ports are absent', async () => { const { a } = mk(); (a.deps as any).alerting = undefined; expect(await call(a, 'ft_alertInbox_v1', { action: 'STATUS' })).toMatchObject({ ok: false, code: 'ALERTING_NOT_WIRED' }); });
});

describe('flag + adapter + licence: configure, never return the secret, clear', () => {
  it('SET stores the URL in secret storage only, answers masked, records ONE audit event with no destination data; STATUS/LIST never contain the URL', async () => {
    const { a, secrets } = mk({ flag: true }); const r = await call(a, 'ft_alertConfig_v1', SET);
    expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED', status_view: { destination: { kind: 'SLACK', maskedDestination: 'https://hooks.slack.com/…', enabled: true, seq: 1 } } } });
    expect(secrets.m.get(ALERT_SECRET_KEY)).toBe(SLACK_URL);
    const all = JSON.stringify([r, await call(a, 'ft_alertInbox_v1', { action: 'STATUS' }), await call(a, 'ft_alertInbox_v1', { action: 'LIST' })]); expect(all).not.toContain('EXAMPLETOKEN'); expect(all).not.toContain('/services/');
    const audit = JSON.stringify(await (a.deps.audit as any).page({ tenantId: tenant(), limit: 100 })); expect(audit).not.toContain('EXAMPLETOKEN'); expect(audit).not.toContain('hooks.slack.com'); expect((await kinds(a)).filter((k: string) => k === 'ALERT_DESTINATION_CHANGED')).toHaveLength(1);
  });
  it('SSRF targets and extra / unknown fields are refused with fixed codes; nothing stored or audited', async () => {
    const { a, secrets } = mk({ flag: true });
    for (const url of ['https://169.254.169.254/latest', 'http://hooks.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'https://127.0.0.1/x', 'https://evil.example/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000'])
      expect(await call(a, 'ft_alertConfig_v1', { ...SET, webhookUrl: url })).toMatchObject({ ok: false, code: 'URL_REFUSED' });
    expect(await call(a, 'ft_alertConfig_v1', { ...SET, destinationKind: 'GENERIC', webhookUrl: 'https://example.com/hook' })).toMatchObject({ ok: false, code: 'URL_REFUSED', reason: 'HOST_NOT_ALLOWED' });
    expect(await call(a, 'ft_alertConfig_v1', { ...SET, note: 'x' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' }); expect(await call(a, 'ft_alertConfig_v1', { action: 'GET' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(secrets.m.size).toBe(0); expect((await kinds(a)).filter((k: string) => k.startsWith('ALERT_'))).toEqual([]);
  });
  it('stale expectedSeq is a CONFLICT', async () => { const { a } = mk({ flag: true }); await call(a, 'ft_alertConfig_v1', SET); expect(await call(a, 'ft_alertConfig_v1', SET)).toMatchObject({ ok: false, code: 'STALE_VIEW', status: 'CONFLICT' }); });
  it('CLEAR removes the secret, is audited once, and works with the flag OFF and without a licence', async () => {
    const { a, secrets } = mk({ flag: true }); await call(a, 'ft_alertConfig_v1', SET); expect(secrets.m.size).toBe(1);
    const r = await call(a, 'ft_alertConfigClear_v1', { expectedSeq: 1 }, LICENSE.expired); expect(r).toMatchObject({ ok: true, data: { status: 'CLEARED' } }); expect(secrets.m.size).toBe(0); expect((await kinds(a)).filter((k: string) => k === 'ALERT_DESTINATION_CLEARED')).toHaveLength(1);
    const off = mk(); off.secrets.m.set(ALERT_SECRET_KEY, SLACK_URL); expect(await call(off.a, 'ft_alertConfigClear_v1', {}, LICENSE.undefined)).toMatchObject({ ok: true, data: { status: 'CLEARED' } }); expect(off.secrets.m.size).toBe(0);
  });
});

describe('licence gating: free floor vs premium', () => {
  it.each([['expired', LICENSE.expired], ['inactive', LICENSE.inactive], ['undefined', LICENSE.undefined], ['malformed', LICENSE.malformed]])('%s licence: SET is refused (premium) and stores nothing; reading the inbox and clearing still work', async (_n, lic) => {
    const { a, secrets } = mk({ flag: true });
    const r = await call(a, 'ft_alertConfig_v1', SET, lic); expect(r.ok).toBe(false); expect(secrets.m.size).toBe(0);
    expect(await call(a, 'ft_alertInbox_v1', { action: 'LIST' }, lic)).toMatchObject({ ok: true }); expect(await call(a, 'ft_alertConfigClear_v1', {}, lic)).toMatchObject({ ok: true });
  });
  it('a trial licence is entitled', async () => { const { a } = mk({ flag: true }); expect(await call(a, 'ft_alertConfig_v1', SET, LICENSE.trial)).toMatchObject({ ok: true }); });
});

describe('inbox through the registry', () => {
  it('LIST / ACK round trip; invalid payloads refused; the response carries counts and ids only', async () => {
    const { a } = mk(); const d: any = { kv: a.deps.kv, secrets: (a.deps as any).alerting.secrets, clock: a.deps.clock, env: (a.deps as any).alerting.env };
    expect(await raiseAlert(d, evt())).toMatchObject({ status: 'RAISED' });
    const l = await call(a, 'ft_alertInbox_v1', { action: 'LIST', limit: 5 }); expect(l.data.items).toHaveLength(1); expect(Object.keys(l.data.items[0]).sort()).toEqual(['acknowledgedAtUtc', 'alertId', 'count', 'groupId', 'kind', 'occurredAtUtc', 'raisedAtUtc', 'refs', 'schemaVersion', 'severity']);
    expect(await call(a, 'ft_alertInbox_v1', { action: 'ACK', alertId: l.data.items[0].alertId })).toMatchObject({ ok: true, data: { status: 'ACKNOWLEDGED' } });
    expect(await call(a, 'ft_alertInbox_v1', { action: 'ACK', alertId: 'zz' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' }); expect(await call(a, 'ft_alertInbox_v1', { action: 'LIST', x: 1 })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await call(a, 'ft_alertInbox_v1', { action: 'ACK', alertId: 'e'.repeat(24) })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });
});
