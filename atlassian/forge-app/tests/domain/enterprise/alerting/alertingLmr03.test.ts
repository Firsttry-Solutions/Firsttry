/**
 * LMR-03 hostile tests of the alert model and engine: secret handling, SSRF targets, personal-data and secret injection, oversize payloads, storage failures, cross-tenant isolation, replay, retry / dead letter, rate limit.
 * All synthetic; the delivery port is a fake fetch (no network).
 */
import { describe, it, expect } from 'vitest';
import { alertIdOf, buildPayload, validateAlertEvent, validateWebhookUrl, ALERT_LIMITS, GENERIC_HOST_ALLOWLIST, EGRESS_MANIFEST_ADDRESSES } from '../../../../src/domain/enterprise/alerting/model';
import { acknowledgeAlert, alertStatus, ALERT_SECRET_KEY, clearDestination, dispatchDue, listInbox, raiseAlert, setDestination, trimInbox, egressState } from '../../../../src/domain/enterprise/alerting/engine';
import { alertFromBriefing, alertFromDrift, alertFromLedger } from '../../../../src/domain/enterprise/alerting/sources';
import { alertConfigKey, alertDeadPrefix, alertOutboxPrefix, alertInboxPrefix } from '../../../../src/domain/enterprise/storageKeys';
import { world, memKv, memSecretPort, fakeDelivery, evt, SLACK_URL, TEAMS_URL } from '../../../support/alerting/alertingFakes.mts';

const setOk = (w: ReturnType<typeof world>, over: Record<string, unknown> = {}) => setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0, ...over });
const HOUR = 3_600_000;

describe('event validation: closed shape, no personal data, no free text', () => {
  it('accepts the minimal event and derives a deterministic id', () => {
    const v = validateAlertEvent(evt()); expect(v.ok).toBe(true);
    expect(alertIdOf('ESCALATION_RAISED', 'src-0001')).toBe(alertIdOf('ESCALATION_RAISED', 'src-0001')); expect(alertIdOf('ESCALATION_RAISED', 'src-0001')).not.toBe(alertIdOf('BRIEFING_READY', 'src-0001'));
  });
  it.each([
    [{ extra: 'x' }, 'UNKNOWN_KEY'], [{ summary: 'Jane Doe jane.doe@example.com' }, 'UNKNOWN_KEY'], [{ accountId: '557058:abc' }, 'UNKNOWN_KEY'], [{ kind: 'CUSTOM' }, 'KIND'], [{ severity: 'URGENT' }, 'SEVERITY'], [{ severity: 'constructor' }, 'SEVERITY'],
    [{ count: -1 }, 'COUNT'], [{ count: 1.5 }, 'COUNT'], [{ count: 1_000_001 }, 'COUNT'], [{ count: '3' }, 'COUNT'], [{ refs: 'x' }, 'REFS'], [{ refs: new Array(11).fill('abcd1234') }, 'REFS'],
    [{ refs: ['jane.doe@example.com'] }, 'REF_SHAPE'], [{ refs: ['Jane Doe'] }, 'REF_SHAPE'], [{ refs: ['557058:6d0c1a2b-1111-2222-3333-444444444444'] }, 'REF_SHAPE'], [{ refs: ['0123456789abcdef01234567'] }, 'REF_SHAPE'], [{ refs: ['a'.repeat(65)] }, 'REF_SHAPE'],
    [{ sourceId: 'bad id' }, 'SOURCE_ID'], [{ occurredAtUtc: 'yesterday' }, 'OCCURRED_AT'], [{ occurredAtUtc: '2026-13-45T00:00:00Z' }, 'OCCURRED_AT'],
  ])('refuses %j as %s', (over, code) => { expect(validateAlertEvent(evt(over))).toEqual({ ok: false, code }); });
  it('refuses non-objects and arrays; prototype-pollution keys are unknown keys', () => {
    for (const x of [null, undefined, 'x', 1, [], [evt()]]) expect(validateAlertEvent(x)).toEqual({ ok: false, code: 'NOT_OBJECT' });
    expect(validateAlertEvent(JSON.parse('{"__proto__":{"a":1},"kind":"BRIEFING_READY"}'))).toMatchObject({ ok: false });
  });
});

describe('payload minimisation and size', () => {
  it('Slack / Teams carry only the fixed template, severity, count and id; generic carries counts and ids only', () => {
    const e = (validateAlertEvent(evt({ refs: ['rec-abcdef12'] })) as any).event; const id = alertIdOf(e.kind, e.sourceId);
    for (const k of ['SLACK', 'TEAMS'] as const) { const b = JSON.parse(buildPayload(k, id, e)); expect(Object.keys(b)).toEqual(['text']); expect(b.text).toContain(`count 3`); expect(b.text).toContain(id); expect(b.text).not.toMatch(/rec-abcdef12|@|http/); }
    expect(JSON.parse(buildPayload('GENERIC', id, e))).toEqual({ schema: 'firsttry-alert/1', alertId: id, kind: 'ESCALATION_RAISED', severity: 'HIGH', count: 3, refs: ['rec-abcdef12'], occurredAtUtc: '2026-06-01T11:00:00.000Z' });
  });
  it('every payload is within the hard cap (the largest legal event fits; the cap constant is 2 KiB)', () => {
    const e = (validateAlertEvent(evt({ refs: new Array(10).fill('r'.repeat(64)) })) as any).event;
    expect(Buffer.byteLength(buildPayload('GENERIC', 'a'.repeat(24), e))).toBeLessThanOrEqual(ALERT_LIMITS.maxPayloadBytes);
  });
  it('a payload over the cap is refused, never truncated (forced by shrinking nothing: build with an oversized synthetic event bypassing validation)', () => {
    const e: any = { kind: 'BRIEFING_READY', severity: 'INFO', count: 1, refs: new Array(40).fill('r'.repeat(64)), sourceId: 'src-0001', occurredAtUtc: '2026-06-01T11:00:00.000Z' };
    expect(() => buildPayload('GENERIC', 'a'.repeat(24), e)).toThrow('PAYLOAD_TOO_LARGE');
  });
});

describe('destination URL validation: SSRF targets and tricks are refused', () => {
  it('accepts the real shapes', () => { expect(validateWebhookUrl(SLACK_URL, 'SLACK')).toMatchObject({ ok: true, host: 'hooks.slack.com' }); expect(validateWebhookUrl(TEAMS_URL, 'TEAMS')).toMatchObject({ ok: true, host: 'contoso.webhook.office.com' }); });
  const S = 'https://hooks.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000';
  it.each([
    ['http scheme', S.replace('https', 'http'), 'NOT_HTTPS'], ['ftp', S.replace('https', 'ftp'), 'NOT_HTTPS'], ['file', 'file:///etc/passwd', 'NOT_HTTPS'], ['javascript', 'javascript:alert(1)', 'NOT_HTTPS'],
    ['loopback', 'https://127.0.0.1/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'IP_LITERAL'], ['localhost', 'https://localhost/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'HOST_NOT_ALLOWED'],
    ['metadata ip', 'https://169.254.169.254/latest/meta-data/', 'IP_LITERAL'], ['private 10/8', 'https://10.0.0.5/x', 'IP_LITERAL'], ['private 192.168', 'https://192.168.1.1/x', 'IP_LITERAL'], ['ipv6 loopback', 'https://[::1]/x', 'IP_LITERAL'], ['ipv6 mapped', 'https://[::ffff:127.0.0.1]/x', 'IP_LITERAL'],
    ['decimal ip', 'https://2130706433/x', 'IP_LITERAL'], ['hex ip', 'https://0x7f000001/x', 'IP_LITERAL'], ['octal-ish ip', 'https://0177.0.0.1/x', 'IP_LITERAL'], ['short ip', 'https://127.1/x', 'IP_LITERAL'],
    ['userinfo', 'https://hooks.slack.com@evil.example/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'USERINFO'], ['userinfo 2', 'https://user:pw@hooks.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'USERINFO'],
    ['port', 'https://hooks.slack.com:8443/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'PORT'], ['default port spelled', 'https://hooks.slack.com:443/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'PORT'],
    ['query', S + '?x=1', 'QUERY_OR_FRAGMENT'], ['fragment', S + '#x', 'QUERY_OR_FRAGMENT'], ['backslash', 'https://hooks.slack.com\\@evil.example/x', 'BAD_CHARACTERS'], ['percent encoding', S.replace('services', 'ser%76ices'), 'BAD_CHARACTERS'],
    ['whitespace', S + ' ', 'BAD_CHARACTERS'], ['newline injection', S + '\r\nHost: evil.example', 'BAD_CHARACTERS'], ['non-ascii', 'https://hooks.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000é', 'BAD_CHARACTERS'],
    ['lookalike host', 'https://hooks.slack.com.evil.example/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'HOST_NOT_ALLOWED'], ['suffix host', 'https://evilhooks.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'HOST_NOT_ALLOWED'],
    ['trailing dot host', 'https://hooks.slack.com./services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'IP_LITERAL'], ['uppercase host (normalisation differs)', 'https://HOOKS.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'NOT_NORMALISED'],
    ['punycode host', 'https://xn--hooks-slack.com/x', 'UNPARSEABLE'], ['wrong path', 'https://hooks.slack.com/anything', 'PATH_NOT_ALLOWED'], ['dot segments', 'https://hooks.slack.com/services/../services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000', 'NOT_NORMALISED'],
    ['too long', 'https://hooks.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/' + 'a'.repeat(600), 'TOO_LONG'], ['internal suffix', 'https://metadata.google.internal/x', 'HOST_NOT_ALLOWED'], ['empty', '', 'UNPARSEABLE'],
  ])('slack: %s', (_n, url, code) => { expect(validateWebhookUrl(url, 'SLACK')).toEqual({ ok: false, code }); });
  it('non-string and unknown kind', () => { expect(validateWebhookUrl(null, 'SLACK')).toEqual({ ok: false, code: 'NOT_STRING' }); expect(validateWebhookUrl({}, 'SLACK')).toEqual({ ok: false, code: 'NOT_STRING' }); expect(validateWebhookUrl(S, 'EMAIL')).toEqual({ ok: false, code: 'KIND' }); });
  it('a Slack URL is not a Teams URL and vice versa', () => { expect(validateWebhookUrl(SLACK_URL, 'TEAMS')).toMatchObject({ ok: false }); expect(validateWebhookUrl(TEAMS_URL, 'SLACK')).toMatchObject({ ok: false }); });
  it('teams: lookalike and nested hosts are refused', () => { for (const h of ['evil.example.webhook.office.com.evil.example', 'webhook.office.com', 'a.b.webhook.office.com']) expect(validateWebhookUrl(TEAMS_URL.replace('contoso.webhook.office.com', h), 'TEAMS')).toMatchObject({ ok: false }); });
  it('GENERIC destinations are impossible until the owner adds a host: the allowlist is EMPTY', () => { expect(GENERIC_HOST_ALLOWLIST).toEqual([]); expect(validateWebhookUrl('https://example.com/hook', 'GENERIC')).toEqual({ ok: false, code: 'HOST_NOT_ALLOWED' }); });
  it('the manifest address list is exactly the fixed hosts', () => { expect([...EGRESS_MANIFEST_ADDRESSES]).toEqual(['hooks.slack.com', '*.webhook.office.com']); });
});

describe('default OFF: shipped shape cannot store a destination or send anything', () => {
  it('flag unset: setDestination is refused EGRESS_NOT_ENABLED; no secret, no config written', async () => {
    const w = world(); expect(egressState(w.deps)).toBe('OFF');
    expect(await setOk(w)).toEqual({ status: 'REFUSED', code: 'EGRESS_NOT_ENABLED' }); expect(w.secrets.m.size).toBe(0); expect(w.kv.m.size).toBe(0);
  });
  it('flag on but no adapter (the shipped build with the variable set): refused EGRESS_ADAPTER_NOT_DEPLOYED', async () => {
    const w = world({ flag: 'ON' }); expect(egressState(w.deps)).toBe('NO_ADAPTER'); expect(await setOk(w)).toEqual({ status: 'REFUSED', code: 'EGRESS_ADAPTER_NOT_DEPLOYED' }); expect(w.secrets.m.size).toBe(0);
  });
  it('flag value must be exactly ON', async () => { for (const f of ['on', 'true', '1', 'ON ', 'YES']) expect(egressState({ ...world().deps, env: () => ({ ENTERPRISE_ALERT_EGRESS: f }), delivery: fakeDelivery() })).toBe('OFF'); });
  it('with the flag off an alert goes to the inbox only and nothing is queued; dispatch is EGRESS_OFF and sends nothing', async () => {
    const d = fakeDelivery(); const w = world({ delivery: d });
    expect(await raiseAlert(w.deps, evt())).toMatchObject({ status: 'RAISED', external: 'EGRESS_OFF' }); expect((await listInbox(w.deps, 10) as any).total).toBe(1); expect([...w.kv.m.keys()].some((k) => k.startsWith(alertOutboxPrefix()))).toBe(false);
    expect((await dispatchDue(w.deps)).status).toBe('EGRESS_OFF'); expect(d.sent).toHaveLength(0);
  });
});

describe('secret handling', () => {
  it('stores the URL ONLY in secret storage; the config and every KVS value hold no URL path; status is masked', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); const r = await setOk(w);
    expect(r.status).toBe('APPLIED'); expect(w.secrets.m.get(ALERT_SECRET_KEY)).toBe(SLACK_URL);
    const dump = JSON.stringify([...w.kv.m.entries()]); expect(dump).not.toContain('EXAMPLETOKEN0000'); expect(dump).not.toContain('/services/'); expect(dump).toContain('hooks.slack.com');
    const out = JSON.stringify([r, await alertStatus(w.deps)]); expect(out).not.toContain('EXAMPLETOKEN0000'); expect(out).not.toContain('/services/'); expect(out).toContain('https://hooks.slack.com/…');
  });
  it('a refused URL never echoes the input (fixed code only) and writes nothing', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); const evil = 'https://169.254.169.254/latest/meta-data/iam/SECRETVALUE123';
    const r = await setOk(w, { url: evil }); expect(r).toEqual({ status: 'REFUSED', code: 'URL_REFUSED', detail: 'IP_LITERAL' }); expect(JSON.stringify(r)).not.toContain('SECRETVALUE'); expect(w.secrets.m.size).toBe(0); expect(w.kv.m.size).toBe(0);
  });
  it('secret write failure: nothing stored, reported SECRET_WRITE_FAILED', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery(), secrets: memSecretPort({ failSet: true }) }); expect(await setOk(w)).toEqual({ status: 'FAILED', code: 'SECRET_WRITE_FAILED' }); expect(w.kv.m.size).toBe(0);
  });
  it('config write failure after the secret was written: the secret is removed again (verified) and the failure is named', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery(), faults: { failSet: (k) => k === alertConfigKey() } }); expect(await setOk(w)).toEqual({ status: 'FAILED', code: 'CONFIG_WRITE_FAILED', secretRolledBack: true }); expect(w.secrets.m.size).toBe(0);
  });
  it('config write failure AND rollback failure: secretRolledBack false (an orphan is reported, never hidden)', async () => {
    const sp = memSecretPort(); const w = world({ flag: 'ON', delivery: fakeDelivery(), secrets: sp, faults: { failSet: (k) => k === alertConfigKey() } });
    const real = sp.delete; sp.delete = async () => { throw new Error('SECRET_DOWN'); }; void real;
    expect(await setOk(w)).toEqual({ status: 'FAILED', code: 'CONFIG_WRITE_FAILED', secretRolledBack: false });
  });
  it('stale expectedSeq (replay of an old request) is refused and changes nothing', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); expect((await setOk(w)).status).toBe('APPLIED');
    const again = await setOk(w, { url: TEAMS_URL, kind: 'TEAMS' }); expect(again).toEqual({ status: 'REFUSED', code: 'STALE_VIEW' }); expect(w.secrets.m.get(ALERT_SECRET_KEY)).toBe(SLACK_URL);
    expect((await setOk(w, { url: TEAMS_URL, kind: 'TEAMS', expectedSeq: 1 })).status).toBe('APPLIED'); expect(w.secrets.m.get(ALERT_SECRET_KEY)).toBe(TEAMS_URL);
  });
  it('invalid input types are refused', async () => { const w = world({ flag: 'ON', delivery: fakeDelivery() }); for (const o of [{ enabled: 'yes' }, { expectedSeq: -1 }, { expectedSeq: '0' }, { minSeverity: 'NONE' }]) expect(await setOk(w, o)).toMatchObject({ status: 'REFUSED', code: 'INVALID_INPUT' }); });
  it('a tampered secret (private host) is never posted to: dispatch re-validates and reports DESTINATION_UNUSABLE', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setOk(w); await raiseAlert(w.deps, evt());
    w.secrets.m.set(ALERT_SECRET_KEY, 'https://169.254.169.254/latest/meta-data/'); const r = await dispatchDue(w.deps);
    expect(r).toMatchObject({ status: 'DESTINATION_UNUSABLE', reason: 'SECRET_IP_LITERAL', sent: 0 }); expect(d.sent).toHaveLength(0);
  });
  it('the URL never appears in a thrown error, an outcome or a log line of a failing dispatch', async () => {
    const logs: string[] = []; const orig = [console.log, console.error, console.warn, console.info]; for (const m of ['log', 'error', 'warn', 'info'] as const) (console as any)[m] = (...a: unknown[]) => logs.push(a.map(String).join(' '));
    try {
      const d = fakeDelivery(() => new Error(`connect ECONNREFUSED ${SLACK_URL}`)); const w = world({ flag: 'ON', delivery: d }); await setOk(w); await raiseAlert(w.deps, evt());
      const r = await dispatchDue(w.deps); expect(JSON.stringify(r)).not.toContain('EXAMPLETOKEN'); expect(JSON.stringify([...w.kv.m.values()])).not.toContain('EXAMPLETOKEN'); expect(logs.join('\n')).not.toContain('EXAMPLETOKEN');
    } finally { [console.log, console.error, console.warn, console.info] = orig as never; }
  });
});

describe('clear: removes destination, secret, pending deliveries and dead letters in every licence state; reports failures', () => {
  it('clears everything it owns and keeps the in-product inbox', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery(() => ({ status: 'PERMANENT', code: 'HTTP_404' })) }); await setOk(w); const nf = { ...w.deps, fatigue: { windowMs: 0 } }; await raiseAlert(nf, evt()); await raiseAlert(nf, evt({ sourceId: 'src-0002' }));
    await dispatchDue(w.deps); expect([...w.kv.m.keys()].some((k) => k.startsWith(alertDeadPrefix()))).toBe(true); await raiseAlert(nf, evt({ sourceId: 'src-0003' }));
    const r = await clearDestination(w.deps, 1); expect(r).toMatchObject({ status: 'CLEARED', removedDead: 2, removedOutbox: 1 });
    expect(w.secrets.m.size).toBe(0); expect(w.kv.m.has(alertConfigKey())).toBe(false); expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertInboxPrefix()))).toHaveLength(3);
  });
  it('works with the flag off (deleting must never be blocked)', async () => { const w = world(); w.secrets.m.set(ALERT_SECRET_KEY, SLACK_URL); expect((await clearDestination(w.deps)).status).toBe('CLEARED'); expect(w.secrets.m.size).toBe(0); });
  it('nothing to clear is stated as such', async () => { expect((await clearDestination(world().deps)).status).toBe('NOTHING_TO_CLEAR'); });
  it('secret delete failure: PARTIAL naming SECRET (never reported as cleared)', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery(), secrets: memSecretPort() }); await setOk(w); w.secrets.opts.failDelete = true; const r = await clearDestination(w.deps); expect(r).toMatchObject({ status: 'PARTIAL', failed: ['SECRET'] });
  });
  it('stale expectedSeq is refused', async () => { const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setOk(w); expect(await clearDestination(w.deps, 7)).toEqual({ status: 'REFUSED', code: 'STALE_VIEW' }); expect(w.secrets.m.size).toBe(1); });
  it('kv delete failure on outbox: PARTIAL naming OUTBOX', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setOk(w); await raiseAlert(w.deps, evt()); w.kv.faults.failDelete = (k) => k.startsWith(alertOutboxPrefix()); expect(await clearDestination(w.deps)).toMatchObject({ status: 'PARTIAL', failed: ['OUTBOX'] });
  });
});

describe('inbox (default, no egress)', () => {
  it('raise is idempotent: the same source is a DUPLICATE and creates no second record or delivery (replay)', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setOk(w);
    expect(await raiseAlert(w.deps, evt())).toMatchObject({ status: 'RAISED', external: 'QUEUED' }); expect(await raiseAlert(w.deps, evt())).toMatchObject({ status: 'DUPLICATE', external: 'NOT_CONFIGURED' });
    expect((await listInbox(w.deps, 10) as any).total).toBe(1); expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertOutboxPrefix()))).toHaveLength(1);
  });
  it('rejected events are reported, never stored', async () => { const w = world(); const r = await raiseAlert(w.deps, evt({ summary: 'Jane Doe' })); expect(r).toMatchObject({ status: 'REJECTED', code: 'UNKNOWN_KEY' }); expect(w.kv.m.size).toBe(0); });
  it('inbox write failure is STORE_FAILED (not swallowed)', async () => { const w = world({ faults: { failSet: () => true } }); expect(await raiseAlert(w.deps, evt())).toMatchObject({ status: 'STORE_FAILED', code: 'INBOX_WRITE_FAILED' }); });
  it('list is newest first, bounded, counts unacknowledged; ack is idempotent and carries no actor', async () => {
    const w = world(); for (let i = 0; i < 5; i++) await raiseAlert(w.deps, evt({ sourceId: `src-000${i}`, occurredAtUtc: `2026-06-01T1${i}:00:00.000Z` }));
    const l = await listInbox(w.deps, 3) as any; expect(l.items.map((x: any) => x.occurredAtUtc)).toEqual(['2026-06-01T14:00:00.000Z', '2026-06-01T13:00:00.000Z', '2026-06-01T12:00:00.000Z']); expect(l.total).toBe(5); expect(l.unacknowledged).toBe(5);
    expect(await acknowledgeAlert(w.deps, l.items[0].alertId)).toEqual({ status: 'ACKNOWLEDGED' }); expect(await acknowledgeAlert(w.deps, l.items[0].alertId)).toEqual({ status: 'ALREADY_ACKNOWLEDGED' });
    const l2 = await listInbox(w.deps, 3) as any; expect(l2.unacknowledged).toBe(4); expect(JSON.stringify(l2.items[0])).not.toMatch(/actor|account|user/i);
    expect(await acknowledgeAlert(w.deps, 'f'.repeat(24))).toEqual({ status: 'NOT_FOUND' }); for (const bad of ['x', '../etc', 5, null]) expect(await acknowledgeAlert(w.deps, bad)).toEqual({ status: 'INVALID_INPUT' });
  });
  it('listing fails closed as UNAVAILABLE when storage is down', async () => { const w = world({ faults: { failList: true } }); expect(await listInbox(w.deps, 5)).toEqual({ status: 'UNAVAILABLE' }); });
  it('retention: over the cap the oldest are removed', async () => {
    const w = world(); for (let i = 0; i < ALERT_LIMITS.inboxCap + 5; i++) w.kv.m.set(`${alertInboxPrefix()}${String(1_000_000 + i).padStart(14, '0')}-${String(i).padStart(24, '0')}`, { schemaVersion: 1, alertId: String(i).padStart(24, '0'), kind: 'BRIEFING_READY', severity: 'INFO', count: 1, refs: [], occurredAtUtc: '2026-06-01T11:00:00.000Z', raisedAtUtc: '2026-06-01T11:00:00.000Z', acknowledgedAtUtc: null });
    expect(await trimInbox(w.deps)).toEqual({ removed: 5, failed: 0 }); expect([...w.kv.m.keys()]).toHaveLength(ALERT_LIMITS.inboxCap);
  });
  it('cross-tenant isolation: two installations (separate stores and secrets) never see each other; keys carry no tenant data', async () => {
    const a = world({ flag: 'ON', delivery: fakeDelivery() }); const b = world({ flag: 'ON', delivery: fakeDelivery() }); await setOk(a); await raiseAlert(a.deps, evt());
    expect((await listInbox(b.deps, 10) as any).total).toBe(0); expect(b.secrets.m.size).toBe(0); expect((await alertStatus(b.deps)).destination).toBeNull(); expect((await dispatchDue(b.deps)).status).toBe('NOT_CONFIGURED');
    expect([...a.kv.m.keys()].every((k) => k.startsWith('ft:gov:v1:alr:'))).toBe(true);
  });
});

describe('dispatch: delivery, retry, dead letter, rate limit, failure accounting', () => {
  it('delivers the minimised payload to the stored URL once; success removes the queue entry; a re-run sends nothing (replay safe)', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setOk(w); await raiseAlert(w.deps, evt());
    expect(await dispatchDue(w.deps)).toMatchObject({ status: 'DONE', sent: 1 }); expect(d.sent).toHaveLength(1); expect(d.sent[0].url).toBe(SLACK_URL); expect(JSON.parse(d.sent[0].body).text).toMatch(/Escalated findings need attention.*count 3/);
    expect(await dispatchDue(w.deps)).toMatchObject({ sent: 0 }); expect(d.sent).toHaveLength(1); expect((await alertStatus(w.deps)).stats).toMatchObject({ sent: 1, deadLettered: 0 });
  });
  it('below the minimum severity is not queued (inbox still has it)', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setOk(w, { minSeverity: 'CRITICAL' }); expect(await raiseAlert(w.deps, evt())).toMatchObject({ status: 'RAISED', external: 'BELOW_MIN_SEVERITY' });
  });
  it('disabled destination: nothing queued and nothing sent', async () => { const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setOk(w, { enabled: false }); expect(await raiseAlert(w.deps, evt())).toMatchObject({ external: 'NOT_CONFIGURED' }); expect((await dispatchDue(w.deps)).status).toBe('NOT_CONFIGURED'); expect(d.sent).toHaveLength(0); });
  it('retryable failure backs off (1 h, 2 h, 4 h, 8 h) then dead-letters after the 5th attempt; attempts counted; never retried before due', async () => {
    const d = fakeDelivery(() => ({ status: 'RETRYABLE', code: 'HTTP_503' })); const w = world({ flag: 'ON', delivery: d }); await setOk(w); await raiseAlert(w.deps, evt());
    const delays = [1, 2, 4, 8]; for (let i = 0; i < 4; i++) { const r = await dispatchDue(w.deps); expect(r).toMatchObject({ retried: 1, deadLettered: 0 }); expect((await dispatchDue(w.deps)).sent).toBe(0); w.clock.ms += delays[i] * HOUR - 1; expect((await dispatchDue(w.deps)).deferred).toBe(1); w.clock.ms += 1; }
    expect(await dispatchDue(w.deps)).toMatchObject({ deadLettered: 1, retried: 0 }); expect(d.sent).toHaveLength(5);
    const dl = [...w.kv.m.entries()].find(([k]) => k.startsWith(alertDeadPrefix()))![1] as any; expect(dl).toMatchObject({ attempts: 5, reasonCode: 'HTTP_503' }); expect(JSON.stringify(dl)).not.toContain('EXAMPLETOKEN');
    expect([...w.kv.m.keys()].some((k) => k.startsWith(alertOutboxPrefix()))).toBe(false); expect((await alertStatus(w.deps)).deadLetters).toBe(1);
  });
  it('permanent failure dead-letters immediately; a thrown adapter is a retryable failure, not a crash', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery(() => ({ status: 'PERMANENT', code: 'HTTP_404' })) }); await setOk(w); await raiseAlert(w.deps, evt()); expect(await dispatchDue(w.deps)).toMatchObject({ deadLettered: 1, sent: 0 });
    const w2 = world({ flag: 'ON', delivery: fakeDelivery(() => new Error('boom')) }); await setOk(w2); await raiseAlert(w2.deps, evt()); expect(await dispatchDue(w2.deps)).toMatchObject({ retried: 1, deadLettered: 0 });
  });
  it('429 honours Retry-After (bounded) and does not dead-letter on the first answer', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery(() => ({ status: 'RATE_LIMITED', retryAfterSec: 120 })) }); await setOk(w); await raiseAlert(w.deps, evt()); expect(await dispatchDue(w.deps)).toMatchObject({ retried: 1 });
    const ob = [...w.kv.m.entries()].find(([k]) => k.startsWith(alertOutboxPrefix()))![1] as any; expect(Date.parse(ob.nextAttemptAtUtc) - w.clock.ms).toBe(120_000);
  });
  it('rate limit: at most 30 sends per hour; the rest wait (counted) and go out in the next hour', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setOk(w); const nf = { ...w.deps, fatigue: { windowMs: 0 } };   // grouping off: this test is about the hourly send limit
    for (let i = 0; i < 40; i++) await raiseAlert(nf, evt({ sourceId: `src-${String(i).padStart(4, '0')}` }));
    const r1 = await dispatchDue(w.deps); const r2 = await dispatchDue(w.deps); expect(r1.sent + r2.sent).toBe(ALERT_LIMITS.maxPerHour); expect(r2.rateLimited + r1.rateLimited).toBeGreaterThan(0); expect(d.sent).toHaveLength(30);
    w.clock.ms += HOUR; await dispatchDue(w.deps); expect(d.sent).toHaveLength(40);
  });
  it('an unreadable rate counter fails closed (no sends) and is counted', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setOk(w); await raiseAlert(w.deps, evt()); w.kv.faults.failGet = (k) => k.includes(':cfg:rate:');
    const r = await dispatchDue(w.deps); expect(r).toMatchObject({ status: 'PARTIAL', sent: 0 }); expect(r.storageFailures).toBeGreaterThan(0); expect(d.sent).toHaveLength(0);
  });
  it('entries older than 24 h are dead-lettered EXPIRED, not sent', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setOk(w); await raiseAlert(w.deps, evt()); w.clock.ms += ALERT_LIMITS.outboxMaxAgeMs + 1;
    expect(await dispatchDue(w.deps)).toMatchObject({ deadLettered: 1, sent: 0 }); expect(d.sent).toHaveLength(0);
  });
  it('storage failures during dispatch are counted and the outcome is PARTIAL (delete after send fails: retried later, at-least-once)', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setOk(w); await raiseAlert(w.deps, evt()); w.kv.faults.failDelete = (k) => k.startsWith(alertOutboxPrefix());
    const r = await dispatchDue(w.deps); expect(r).toMatchObject({ status: 'PARTIAL', sent: 0 }); expect(r.storageFailures).toBeGreaterThan(0);
  });
  it('dead-letter write failure keeps the entry queued and counts a storage failure', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery(() => ({ status: 'PERMANENT', code: 'HTTP_404' })) }); await setOk(w); await raiseAlert(w.deps, evt()); w.kv.faults.failSet = (k) => k.startsWith(alertDeadPrefix());
    const r = await dispatchDue(w.deps); expect(r).toMatchObject({ status: 'PARTIAL', deadLettered: 0 }); expect([...w.kv.m.keys()].some((k) => k.startsWith(alertOutboxPrefix()))).toBe(true);
  });
  it('stats write failure is reported', async () => { const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setOk(w); await raiseAlert(w.deps, evt()); w.kv.faults.failSet = (k) => k.endsWith('cfg:stats'); expect(await dispatchDue(w.deps)).toMatchObject({ status: 'PARTIAL', statsWriteFailed: true, sent: 1 }); });
  it('a malformed outbox record is removed AND counted as a failure', async () => { const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setOk(w); w.kv.m.set(`${alertOutboxPrefix()}junk`, { hello: 'x' }); const r = await dispatchDue(w.deps); expect(r.storageFailures).toBeGreaterThan(0); expect(w.kv.m.has(`${alertOutboxPrefix()}junk`)).toBe(false); });
  it('secret unreadable at dispatch: DESTINATION_UNUSABLE, nothing sent', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setOk(w); await raiseAlert(w.deps, evt()); (w.secrets as any).get = async () => { throw new Error('x'); };
    expect(await dispatchDue(w.deps)).toMatchObject({ status: 'DESTINATION_UNUSABLE', reason: 'SECRET_UNREADABLE' }); expect(d.sent).toHaveLength(0);
  });
});

describe('sources reuse the existing modules and copy no personal data', () => {
  it('drift events: entity (account id / e-mail) is never copied; only counts and the worst severity', () => {
    const drifts = [{ eventId: 'e1', timestampUtc: '2026-06-01T00:00:00Z', type: 'new_global_admin', entity: 'jane.doe@example.com', severity: 'high', explanation: 'Jane Doe became admin', snapshotHash: 'a'.repeat(64) }, { eventId: 'e2', timestampUtc: '2026-06-01T00:00:00Z', type: 'admin_removed', entity: '557058:abc', severity: 'low', explanation: 'x', snapshotHash: 'a'.repeat(64) }] as any;
    const e = alertFromDrift(drifts, '2026-06-01T11:00:00.000Z')!; expect(e).toMatchObject({ kind: 'DRIFT_DETECTED', severity: 'HIGH', count: 2, refs: [expect.stringMatching(/^cnd-[0-9a-f]{20}$/)] }); expect(JSON.stringify(e)).not.toMatch(/jane|557058|admin/i); expect(validateAlertEvent(e).ok).toBe(true); expect(alertFromDrift([], 'x')).toBeNull();
  });
  it('ledger: only escalated items count; ids are not copied; no escalation = no alert', () => {
    const ref = { recordId: 'exl-' + 'a'.repeat(24), contentHash: 'b'.repeat(64) }; const item = (esc: boolean, sev: string) => ({ findingId: 'proj-KEY:finding', projectId: 'SECRETPROJ', state: 'OPEN', severity: sev, group: 1, escalation: esc, changed: false, evidence: ref });
    const out = { items: [item(true, 'MEDIUM'), item(true, 'CRITICAL'), item(false, 'CRITICAL')], quietTotal: 0, coverageState: 'COMPLETE', unknownScopeCount: 0, ledgerRef: ref };
    const e = alertFromLedger(out, '2026-06-01T11:00:00.000Z')!; expect(e).toMatchObject({ kind: 'ESCALATION_RAISED', severity: 'CRITICAL', count: 2, refs: [expect.stringMatching(/^cnd-[0-9a-f]{20}$/)] }); expect(JSON.stringify(e)).not.toContain('SECRETPROJ'); expect(validateAlertEvent(e).ok).toBe(true);
    expect(alertFromLedger({ ...out, items: [item(false, 'HIGH')] }, 'x')).toBeNull();
  });
  it('briefing: id and statement count only', () => {
    const b: any = { briefingId: 'brf-admin-i000012', contentHash: 'c'.repeat(64), generatedAtUtc: '2026-06-01T11:00:00.000Z', sections: [{ statements: [{ text: 'Jane Doe has access' }, { text: 'y' }] }, { statements: [] }] };
    const e = alertFromBriefing(b); expect(e).toMatchObject({ kind: 'BRIEFING_READY', count: 2, refs: ['brf-admin-i000012'] }); expect(JSON.stringify(e)).not.toContain('Jane'); expect(validateAlertEvent(e).ok).toBe(true);
  });
});
