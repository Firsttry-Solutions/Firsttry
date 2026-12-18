/**
 * Jira `mypermissions` ADMINISTER probe as the tri-state (R66 runtime builder F): GRANTED | DENIED | ERROR | MALFORMED.
 *  - 429, 5xx, any non-OK status, a thrown transport error and a TIMEOUT are ERROR, never DENIED (finding F06G): a failed check is "unknown", not "not an administrator".
 *  - The transport (`api.asUser().requestJira`) is injected. It is called only inside an invoking-user resolver context: `createRequestScopedProbe` refuses
 *    (ERROR, transport NOT called) when the server context carries no verified accountId (scheduled and queue invocations have none).
 *  - NOTHING is cached: every `administrator()` call is a fresh request. `onceProbe` memoises inside ONE authorisation decision of ONE invocation only (so the
 *    decision and the context issue use the same single answer); a new instance never sees an older answer.
 * Interpretation of the response is the shared pure function `interpretMyPermissionsResponse` (domain), not a second implementation.
 */
import { interpretMyPermissionsResponse, type MyPermissionsResponseLike, type PermissionProbe, type ProbeOutcome } from '../../domain/enterprise/assurance/authorize';

/** Injected timer: starts a timeout and returns its cancel function. */
export interface TimeoutPort { start(ms: number, onTimeout: () => void): () => void }
export const DEFAULT_PROBE_TIMEOUT_MS = 8_000;
const MAX_PROBE_TIMEOUT_MS = 25_000;
export type ProbeTransport = () => Promise<MyPermissionsResponseLike> | MyPermissionsResponseLike;
export interface ProbeOptions { timeoutMs?: number; timers?: TimeoutPort }

export function createAdminPermissionProbe(transport: ProbeTransport, opts: ProbeOptions = {}): PermissionProbe {
  const timers = opts.timers;
  const ms = opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  if (timers && (!Number.isInteger(ms) || ms < 1 || ms > MAX_PROBE_TIMEOUT_MS)) throw new Error('PROBE_TIMEOUT_INVALID');
  return Object.freeze({
    administrator: (): Promise<ProbeOutcome> => {
      let pending: Promise<MyPermissionsResponseLike>;
      try { pending = Promise.resolve(transport()); } catch (e) { return Promise.resolve('ERROR' as ProbeOutcome); }
      const answer = interpretMyPermissionsResponse(pending);
      if (!timers) return answer;
      return new Promise<ProbeOutcome>((resolve) => {
        const cancel = timers.start(ms, () => resolve('ERROR'));
        answer.then((o) => { cancel(); resolve(o); }, () => { cancel(); resolve('ERROR'); });
      });
    },
  });
}

const ACCOUNT_INPUT = /^[A-Za-z0-9:_.-]{1,128}$/;
/** Verified invoking user of THIS request, from the server context only (never payload or top-level fields). */
export function invokingUserAccountId(request: unknown): string | null {
  const c = request !== null && typeof request === 'object' ? (request as { context?: unknown }).context : undefined;
  const a = c !== null && typeof c === 'object' ? (c as { accountId?: unknown }).accountId : undefined;
  return typeof a === 'string' && a !== 'unknown' && ACCOUNT_INPUT.test(a) ? a : null;
}

export function createRequestScopedProbe(request: unknown, transport: ProbeTransport, opts: ProbeOptions = {}): PermissionProbe {
  const inner = createAdminPermissionProbe(transport, opts);
  return Object.freeze({ administrator: (): Promise<ProbeOutcome> => (invokingUserAccountId(request) === null ? Promise.resolve('ERROR' as ProbeOutcome) : Promise.resolve(inner.administrator())) });
}

export interface OnceProbe extends PermissionProbe { outcome(): Promise<ProbeOutcome> | null }
/** Scope: ONE authorisation decision in ONE invocation. Never share an instance between requests. */
export function onceProbe(probe: PermissionProbe): OnceProbe {
  let answer: Promise<ProbeOutcome> | null = null;
  return {
    administrator: () => { if (answer === null) answer = Promise.resolve(probe.administrator()); return answer; },
    outcome: () => answer,
  };
}
