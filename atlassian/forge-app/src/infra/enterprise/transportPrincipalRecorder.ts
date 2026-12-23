/**
 * S1b attestation: records WHICH principal actually executed each Jira request, at the transport object that performs it (never the planner's intended identity).
 * `recordingApi(realApi, recorder)` returns an object with the same asUser()/asApp() surface whose requestJira results are observed; the ports built from it therefore report
 * the principal that really ran, including an unplanned asApp fallback. A span is one dataset of one job; a span that was not opened at the dataset's first page (a resumed
 * process) yields NO summary, so nothing is attested from a partially observed read. Not imported by any production entry: the disabled attestation boundary only.
 */
export type ObservedPrincipal = 'USER' | 'APP';
export interface SpanSummary { readonly principals: readonly ObservedPrincipal[]; readonly calls: number; readonly okCalls: number; readonly failedCalls: number }
export interface TransportRecorder {
  begin(jobId: string, key: string): void;
  has(jobId: string, key: string): boolean;
  observe(principal: ObservedPrincipal, ok: boolean): void;
  finish(jobId: string, key: string): SpanSummary | null;
}
export function createTransportRecorder(): TransportRecorder {
  let cur: { id: string; ps: Set<ObservedPrincipal>; calls: number; ok: number; bad: number } | null = null;
  const id = (j: string, k: string) => `${j}\u0000${k}`;
  return {
    begin(jobId, key) { cur = { id: id(jobId, key), ps: new Set(), calls: 0, ok: 0, bad: 0 }; },
    has(jobId, key) { return cur !== null && cur.id === id(jobId, key); },
    observe(principal, ok) { if (cur === null) return; cur.ps.add(principal); cur.calls++; if (ok) cur.ok++; else cur.bad++; },
    finish(jobId, key) {
      if (cur === null || cur.id !== id(jobId, key)) return null;
      const s: SpanSummary = { principals: [...cur.ps].sort(), calls: cur.calls, okCalls: cur.ok, failedCalls: cur.bad };
      cur = null; return s;
    },
  };
}
interface JiraRequester { requestJira(route: unknown, init?: unknown): Promise<{ ok?: boolean; status?: number }> }
interface ApiLike { asUser(...a: unknown[]): JiraRequester; asApp(...a: unknown[]): JiraRequester }
export function recordingApi<T extends ApiLike>(real: T, rec: TransportRecorder): T {
  const wrap = (principal: ObservedPrincipal, get: () => JiraRequester): JiraRequester => ({
    requestJira: async (route, init) => {
      try { const res = await get().requestJira(route, init); rec.observe(principal, !!res && (res.ok === true || (typeof res.status === 'number' && res.status >= 200 && res.status < 300))); return res; }
      catch (e) { rec.observe(principal, false); throw e; }
    },
  });
  return new Proxy(real, { get(t, p, r) {
    if (p === 'asUser') return (...a: unknown[]) => wrap('USER', () => t.asUser(...a));
    if (p === 'asApp') return (...a: unknown[]) => wrap('APP', () => t.asApp(...a));
    return Reflect.get(t, p, r);
  } }) as T;
}
