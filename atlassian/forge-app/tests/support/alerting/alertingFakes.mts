/** LMR-03 test harness: in-memory KvStore (create-only, list, optional fault injection), secret port with spy, and a FAKE FETCH / delivery port that records every outbound request and answers from a script. Synthetic data only. */
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import type { AlertSecretPort, AlertingDeps, DeliveryPort, DeliveryResult } from '../../../src/domain/enterprise/alerting/engine';

export interface Faults { failSet?: (key: string) => boolean; failGet?: (key: string) => boolean; failDelete?: (key: string) => boolean; failList?: boolean }
export function memKv(faults: Faults = {}): KvStore & { m: Map<string, unknown>; faults: Faults } {
  const m = new Map<string, unknown>();
  return {
    m, faults,
    async get(k) { if (faults.failGet?.(k)) throw new Error('KV_DOWN'); return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : undefined; },
    async set(k, v, o) { if (faults.failSet?.(k)) throw new Error('KV_DOWN'); if (o?.failIfExists && m.has(k)) throw Object.assign(new Error('KEY_EXISTS'), { code: 'KEY_EXISTS' }); m.set(k, JSON.parse(JSON.stringify(v))); },
    async delete(k) { if (faults.failDelete?.(k)) throw new Error('KV_DOWN'); m.delete(k); },
    async list(prefix, cursor, limit) { if (faults.failList) throw new Error('KV_DOWN'); const all = [...m.keys()].filter((k) => k.startsWith(prefix) && (cursor === null || k > cursor)).sort(); const keys = all.slice(0, limit); return { keys, nextCursor: all.length > limit ? keys[keys.length - 1] : null }; },
  };
}
export function memSecretPort(opts: { failSet?: boolean; failDelete?: boolean } = {}): AlertSecretPort & { m: Map<string, string>; opts: { failSet?: boolean; failDelete?: boolean } } {
  const m = new Map<string, string>();
  return { m, opts, async get(k) { return m.get(k); }, async set(k, v) { if (opts.failSet) throw new Error('SECRET_DOWN'); m.set(k, v); }, async delete(k) { if (opts.failDelete) throw new Error('SECRET_DOWN'); m.delete(k); } };
}
export interface Sent { url: string; body: string; kind: string }
export function fakeDelivery(script: (n: number, req: Sent) => DeliveryResult | Error = () => ({ status: 'OK' })): DeliveryPort & { sent: Sent[] } {
  const sent: Sent[] = [];
  return { sent, async post(req) { sent.push({ url: req.url, body: req.body, kind: req.kind }); const r = script(sent.length, { url: req.url, body: req.body, kind: req.kind }); if (r instanceof Error) throw r; return r; } };
}
export const SLACK_URL = 'https://hooks.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000';
export const TEAMS_URL = 'https://contoso.webhook.office.com/webhookb2/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee@ffffffff-0000-1111-2222-333333333333/IncomingWebhook/0123456789abcdef0123456789abcdef/11111111-2222-3333-4444-555555555555';
export function world(o: { flag?: 'ON' | undefined; delivery?: DeliveryPort; startMs?: number; faults?: Faults; secrets?: ReturnType<typeof memSecretPort>; kv?: ReturnType<typeof memKv> } = {}) {
  const kv = o.kv ?? memKv(o.faults); const secrets = o.secrets ?? memSecretPort(); const clock = { ms: o.startMs ?? Date.UTC(2026, 5, 1, 12, 0, 0), nowMs() { return this.ms; } };
  const deps: AlertingDeps = { kv, secrets, clock, env: () => ({ ENTERPRISE_ALERT_EGRESS: o.flag }), ...(o.delivery ? { delivery: o.delivery } : {}) };
  return { kv, secrets, clock, deps };
}
export const evt = (over: Record<string, unknown> = {}) => ({ kind: 'ESCALATION_RAISED', severity: 'HIGH', count: 3, refs: [], sourceId: 'src-0001', occurredAtUtc: '2026-06-01T11:00:00.000Z', ...over });
