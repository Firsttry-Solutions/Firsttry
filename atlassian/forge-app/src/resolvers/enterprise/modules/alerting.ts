/**
 * alertingModule (LMR-03). Three administrator-only keys; the in-product inbox is the default and sends nothing anywhere.
 *
 *  ft_alertInbox_v1       {action:'LIST', limit?} | {action:'ACK', alertId} | {action:'STATUS'}   FREE floor (VIEW_EVIDENCE): reading and acknowledging alerts that already exist, and the masked destination status. Never returns a URL.
 *  ft_alertConfig_v1      {action:'SET', destinationKind, webhookUrl, enabled, minSeverity, expectedSeq}   PAID (CONFIGURE; ADMIN_LICENSED): stores the external destination. REFUSED while ENTERPRISE_ALERT_EGRESS is not 'ON' or the egress
 *                         variant is not deployed, so in the shipped build no URL can be stored. The URL goes to SECRET storage; the response and the audit event carry no URL.
 *  ft_alertConfigClear_v1 {expectedSeq?}   FREE floor (DELETE_EVIDENCE): removes the destination, its secret (read back absent), pending deliveries and dead letters; works in every licence state and with the flag off.
 * SET and CLEAR are MANDATORY-audited (auditedKeys: ALERT_DESTINATION_CHANGED / ALERT_DESTINATION_CLEARED); the event is non-identifying and holds no destination data.
 */
import type { EnterpriseCall, EnterpriseResolverModule } from '../registry';
import { acknowledgeAlert, alertStatus, clearDestination, listGroupDigest, listInbox, setDestination, type AlertingDeps } from '../../../domain/enterprise/alerting/engine';
import { KIND_LABEL, type AlertKind } from '../../../domain/enterprise/alerting/model';

type Json = Record<string, unknown>;
const payloadOf = (request: unknown): Json => { const p = request && typeof request === 'object' ? (request as { payload?: unknown }).payload : undefined; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {}; };
const stamp = (call: EnterpriseCall): string => new Date(call.deps.clock.nowMs()).toISOString();
const ok = (call: EnterpriseCall, data: unknown) => ({ ok: true as const, data, generatedAtUtc: stamp(call) });
const bad = (call: EnterpriseCall, code: string, message: string, extra: Json = {}) => ({ ok: false as const, code, message, generatedAtUtc: stamp(call), ...extra });
const MSG: Readonly<Record<string, string>> = Object.freeze({
  INVALID_INPUT: 'Unsupported request.', ALERTING_NOT_WIRED: 'Alerting is not available in this deployment.', INBOX_UNAVAILABLE: 'The alert inbox cannot be read. Try again shortly.',
  EGRESS_NOT_ENABLED: 'External alert delivery is switched off for this app. Alerts stay in the in-product inbox; nothing is sent anywhere.',
  EGRESS_ADAPTER_NOT_DEPLOYED: 'External alert delivery is not part of this deployment. Alerts stay in the in-product inbox; nothing is sent anywhere.',
  STALE_VIEW: 'The setting changed since you opened it. Reload and review it again.', CONFIG_UNREADABLE: 'The stored setting could not be read. Try again shortly.',
  URL_REFUSED: 'That address is not accepted. Use the incoming-webhook address issued by Slack or Microsoft Teams (https, no port, no query).',
  SECRET_WRITE_FAILED: 'The destination could not be stored. Nothing was changed.', CONFIG_WRITE_FAILED: 'The destination settings could not be stored. The address was removed again.',
});
const deps = (call: EnterpriseCall): AlertingDeps | null => { const a = call.deps.alerting; return a ? { kv: call.deps.kv, secrets: a.secrets, clock: call.deps.clock, env: a.env, ...(a.delivery ? { delivery: a.delivery } : {}) } : null; };
const closed = (p: Json, allowed: string[]): boolean => Object.keys(p).every((k) => allowed.includes(k));

export function createAlertingModule(): EnterpriseResolverModule {
  async function inbox(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request); const d = deps(call);
    if (!d) return bad(call, 'ALERTING_NOT_WIRED', MSG.ALERTING_NOT_WIRED);
    if (p.action === 'LIST' && closed(p, ['action', 'limit'])) { const r = await listInbox(d, p.limit); if (r.status !== 'OK') return bad(call, 'INBOX_UNAVAILABLE', MSG.INBOX_UNAVAILABLE, { retryable: true }); const g = await listGroupDigest(d, (k) => KIND_LABEL[k as AlertKind] ?? 'Alert'); return ok(call, { ...r, groups: g.status === 'OK' ? g.lines : [], groupsState: g.status === 'OK' ? (g.unreadable > 0 || g.truncated ? 'PARTIAL' : 'OK') : 'UNAVAILABLE' }); }
    if (p.action === 'ACK' && closed(p, ['action', 'alertId'])) {
      const r = await acknowledgeAlert(d, p.alertId);
      if (r.status === 'INVALID_INPUT') return bad(call, 'INVALID_INPUT', MSG.INVALID_INPUT);
      if (r.status === 'FAILED') return bad(call, 'INBOX_UNAVAILABLE', MSG.INBOX_UNAVAILABLE, { retryable: true });
      return r.status === 'NOT_FOUND' ? bad(call, 'NOT_FOUND', 'That alert no longer exists.') : ok(call, r);
    }
    if (p.action === 'STATUS' && closed(p, ['action'])) return ok(call, await alertStatus(d));
    return bad(call, 'INVALID_INPUT', MSG.INVALID_INPUT);
  }
  async function config(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request); const d = deps(call);
    if (!d) return bad(call, 'ALERTING_NOT_WIRED', MSG.ALERTING_NOT_WIRED);
    if (p.action !== 'SET' || !closed(p, ['action', 'destinationKind', 'webhookUrl', 'enabled', 'minSeverity', 'expectedSeq'])) return bad(call, 'INVALID_INPUT', MSG.INVALID_INPUT);
    const r = await setDestination(d, { kind: p.destinationKind, url: p.webhookUrl, enabled: p.enabled, minSeverity: p.minSeverity ?? 'HIGH', expectedSeq: p.expectedSeq });
    if (r.status === 'APPLIED') return ok(call, { status: 'APPLIED', status_view: await alertStatus(d) });
    if (r.status === 'REFUSED') return bad(call, r.code, MSG[r.code] ?? MSG.INVALID_INPUT, r.code === 'STALE_VIEW' ? { status: 'CONFLICT' } : r.detail ? { reason: r.detail } : {});
    return bad(call, r.code, MSG[r.code], { retryable: true, ...(r.secretRolledBack === false ? { warning: 'ADDRESS_REMOVAL_UNCONFIRMED' } : {}) });
  }
  async function clear(request: unknown, call: EnterpriseCall) {
    const p = payloadOf(request); const d = deps(call);
    if (!d) return bad(call, 'ALERTING_NOT_WIRED', MSG.ALERTING_NOT_WIRED);
    if (!closed(p, ['expectedSeq'])) return bad(call, 'INVALID_INPUT', MSG.INVALID_INPUT);
    const r = await clearDestination(d, p.expectedSeq);
    if (r.status === 'REFUSED') return bad(call, 'STALE_VIEW', MSG.STALE_VIEW, { status: 'CONFLICT' });
    if (r.status === 'PARTIAL') return bad(call, 'CLEAR_INCOMPLETE', 'Some alert data could not be removed. Run the removal again.', { retryable: true, failed: r.failed });
    return ok(call, r);
  }
  return {
    name: 'alerting',
    resolvers: { ft_alertInbox_v1: inbox, ft_alertConfig_v1: config, ft_alertConfigClear_v1: clear },
    classification: {
      ft_alertInbox_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_alertConfig_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' },
      ft_alertConfigClear_v1: { class: 'ADMIN', capability: 'DELETE_EVIDENCE' },
    },
  };
}
export const alertingModule: EnterpriseResolverModule = createAlertingModule();
