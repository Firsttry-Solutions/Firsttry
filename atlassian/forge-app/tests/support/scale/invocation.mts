/**
 * Invocation model: a Forge function run with a hard time limit, a response-size limit and the ability to be killed between two writes.
 *
 * A function that exceeds its limit is KILLED: from that instant every call it makes to a double throws PlatformKilledError and the invocation's result is
 * discarded, whatever the function would have returned. Storage writes that were already applied stay applied (a write in flight at the kill is applied:
 * ASSUMPTION, the platform documents no bound). A killed function cannot run its own `finally` blocks against the platform, so a lock it held stays held.
 * The calling context is tracked with AsyncLocalStorage, so several invocations can overlap in virtual time and each is killed independently.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TimerHandle, VirtualClock } from './clock.mts';
import type { PlatformLimits } from './limits.mts';

export class PlatformKilledError extends Error {
  readonly code = 'FORGE_INVOCATION_KILLED';
  constructor(readonly reason: string) { super(`Forge invocation killed: ${reason}`); this.name = 'PlatformKilledError'; }
}

export type InvocationKind = 'ui' | 'async' | 'scheduled';
export type InvocationStatus = 'COMPLETED' | 'THREW' | 'KILLED_TIMEOUT' | 'KILLED_FAULT' | 'RESPONSE_TOO_LARGE';

export interface InvocationResult<T> {
  status: InvocationStatus;
  kind: InvocationKind;
  limitMs: number;
  startedMs: number;
  endedMs: number;
  elapsedMs: number;
  /** The function's return value; present only when status is COMPLETED. */
  value?: T;
  /** The function's thrown error; present only when status is THREW. */
  error?: unknown;
  responseBytes: number | null;
  killedReason: string | null;
}

interface Active { id: number; kind: InvocationKind; killedReason: string | null; onKill: () => void }

export interface RunOptions { limitMs?: number; responseLimitBytes?: number }

export class InvocationRunner {
  private readonly als = new AsyncLocalStorage<Active>();
  private nextId = 1;
  readonly history: Array<InvocationResult<unknown>> = [];
  /** Errors thrown by a function after it had already been killed (kept so they cannot be mistaken for a result). */
  readonly postKillErrors: unknown[] = [];

  constructor(private readonly clock: VirtualClock, private readonly limits: PlatformLimits) {}

  limitFor(kind: InvocationKind): number {
    return kind === 'ui' ? this.limits.uiInvocationMs : this.limits.asyncInvocationMs;
  }

  /** Called by every double before it does anything: a killed invocation can make no further platform call. Outside any invocation it is a no-op. */
  assertAlive(): void {
    const a = this.als.getStore();
    if (a && a.killedReason !== null) throw new PlatformKilledError(a.killedReason);
  }

  /** Kills the invocation that is currently running (used by KVS fault rules). Returns the error for the caller to throw. */
  killCurrent(reason: string): PlatformKilledError {
    const a = this.als.getStore();
    if (a && a.killedReason === null) { a.killedReason = reason; a.onKill(); }
    return new PlatformKilledError(reason);
  }

  inInvocation(): boolean { return this.als.getStore() !== undefined; }

  async run<T>(kind: InvocationKind, fn: () => Promise<T>, opts: RunOptions = {}): Promise<InvocationResult<T>> {
    const limitMs = opts.limitMs ?? this.limitFor(kind);
    const startedMs = this.clock.now();
    let killedResolve: () => void = () => undefined;
    const killedP = new Promise<'killed'>((resolve) => { killedResolve = () => resolve('killed'); });
    const active: Active = { id: this.nextId++, kind, killedReason: null, onKill: killedResolve };
    let timer: TimerHandle | null = null;
    if (Number.isFinite(limitMs)) timer = this.clock.at(startedMs + limitMs, () => { if (active.killedReason === null) { active.killedReason = `TIMEOUT_${kind.toUpperCase()}_${limitMs}MS`; active.onKill(); } });
    const fnP: Promise<{ ok: true; v: T } | { ok: false; e: unknown }> = this.als.run(active, () => Promise.resolve().then(fn)).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e }));
    const first = await this.clock.run(Promise.race([fnP, killedP]));
    timer?.cancel();
    const endedMs = this.clock.now();
    const base = { kind, limitMs, startedMs, endedMs, elapsedMs: endedMs - startedMs, killedReason: active.killedReason };
    let result: InvocationResult<T>;
    if (first === 'killed' || active.killedReason !== null) {
      // The function may still be running its continuation; its outcome is not a result of the invocation.
      void fnP.then((r) => { if (!r.ok) this.postKillErrors.push(r.e); });
      const timeout = (active.killedReason ?? '').startsWith('TIMEOUT');
      result = { ...base, status: timeout ? 'KILLED_TIMEOUT' : 'KILLED_FAULT', responseBytes: null };
    } else if (!first.ok) {
      result = { ...base, status: 'THREW', error: first.e, responseBytes: null };
    } else {
      const limit = opts.responseLimitBytes ?? (kind === 'ui' ? this.limits.frontendResponseBytes : Number.POSITIVE_INFINITY);
      const bytes = first.v === undefined ? 0 : Buffer.byteLength(JSON.stringify(first.v), 'utf8');
      result = bytes > limit
        ? { ...base, status: 'RESPONSE_TOO_LARGE', responseBytes: bytes }
        : { ...base, status: 'COMPLETED', value: first.v, responseBytes: bytes };
    }
    this.history.push(result as InvocationResult<unknown>);
    return result;
  }
}
