/**
 * Forge adapter of the alert DELIVERY port (LMR-03, VARIANT: not part of src/, not built, not wired in the shipped app). It is the ONLY place that can make an outbound request for alerting, and it can only exist in a
 * deployment that ALSO uses variants/alerting-egress/manifest.alerting-egress.example.yml (permissions.external.fetch.backend), which needs an owner permission decision and a privacy review (docs/enterprise/ALERTING_LMR03_R77.md).
 *
 * Guarantees: POST only; the URL is re-validated against the destination allowlist immediately before the request (the stored value is never trusted); redirects are never followed (a 3xx is a permanent refusal);
 * the response BODY is never read, stored or logged; no error text from the network is propagated (fixed codes only); a hard timeout; the URL is never put in a log or an error.
 */
import api from '@forge/api';
import type { DeliveryPort, DeliveryResult } from '../../src/domain/enterprise/alerting/engine';
import { validateWebhookUrl } from '../../src/domain/enterprise/alerting/model';

interface Resp { readonly status: number; readonly headers: { get(n: string): string | null } }
type Fetch = (url: string, init: Record<string, unknown>) => Promise<Resp>;
export function forgeWebhookPort(fetchImpl: Fetch = (api as unknown as { fetch: Fetch }).fetch): DeliveryPort {
  return {
    async post(req): Promise<DeliveryResult> {
      const v = validateWebhookUrl(req.url, req.kind);
      if (v.ok === false) return { status: 'PERMANENT', code: `URL_${v.code}` };
      if (Buffer.byteLength(req.body, 'utf8') > 2048) return { status: 'PERMANENT', code: 'PAYLOAD_TOO_LARGE' };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_r, rej) => { timer = setTimeout(() => rej(new Error('TIMEOUT')), req.timeoutMs); });
        const res = await Promise.race([fetchImpl(v.url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' }, body: req.body }), timeout]);
        const s = res.status;
        if (s >= 200 && s < 300) return { status: 'OK' };
        if (s === 429) { const raw = res.headers.get('Retry-After'); const ra = raw !== null && /^\d{1,6}$/.test(raw.trim()) ? Number(raw.trim()) : null; return { status: 'RATE_LIMITED', retryAfterSec: ra }; }
        if (s >= 300 && s < 400) return { status: 'PERMANENT', code: 'REDIRECT_REFUSED' };
        if (s === 408 || s >= 500) return { status: 'RETRYABLE', code: `HTTP_${s}` };
        return { status: 'PERMANENT', code: `HTTP_${s}` };
      } catch { return { status: 'RETRYABLE', code: 'NETWORK_OR_TIMEOUT' }; }
      finally { if (timer) clearTimeout(timer); }
    },
  };
}
