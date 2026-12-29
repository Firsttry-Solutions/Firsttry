/**
 * Queue seam of the collection plane over Forge Queues (R66 integration B): the `QueueAdapter` of Lane 2 and the consumer handler wrapper.
 *
 * BLOCKED, ONE PIECE: the real Forge binding. `Queue` and `InvocationError` live in `@forge/events`, which is NOT a dependency of this app (no `node_modules/@forge/events`,
 * not in package.json or the lockfile). Adding a dependency needs owner approval, so this file imports nothing from Forge: the adapter and the consumer wrapper are written
 * against two injected ports (`QueuePort`, `InvocationErrorFactory`) and the production composition root binds `createUnboundQueuePort()`, which FAILS LOUDLY with
 * `QUEUE_DEPENDENCY_NOT_APPROVED` the first time a push is attempted. Once the dependency is approved the binding is ~10 lines (`new Queue({ key }).push(payload, { delayInSeconds })`
 * and `new InvocationError({ retryOptions })`), written in the composition root only. Everything else here is proven locally against the harness FakeQueue.
 *
 * Rules enforced before anything is pushed (a violation throws, nothing is clamped or truncated silently):
 *   - every event passes `validateWakeEvent` (ids and counters only: never Jira data or personal data);
 *   - at most `queueEventsPerPush` events per push, each at most `queueBytesPerEventLongConsumer` bytes (the consumer runs above 55 s), `0 <= delayInSeconds <= queueMaxDelaySeconds`.
 * The consumer wrapper never treats a quota wait as a retry (SCALE 1.11): the runner persists WAITING_QUOTA and returns normally. A retry is requested ONLY for a transient platform
 * fault (a rate-limited or 5xx storage call) and ONLY through the documented InvocationError mechanism, bounded by the delivery's retry count; without the factory the error propagates and
 * the hourly pump recovers the job (a delay, never a loss).
 */
import { PLATFORM_LIMITS } from '../../domain/enterprise/platformLimits';
import { validateWakeEvent, type QueueAdapter, type WakeEvent } from '../../domain/enterprise/collection/queueAdapter';

export interface QueuePort {
  /** Pushes the payloads to the wake queue and returns one event id per payload. */
  push(payloads: readonly unknown[], opts?: { delayInSeconds?: number }): Promise<readonly string[]>;
}

export class QueueDependencyNotApprovedError extends Error {
  readonly code = 'QUEUE_DEPENDENCY_NOT_APPROVED';
  constructor() { super('QUEUE_DEPENDENCY_NOT_APPROVED: @forge/events is not a dependency of this app; adding it needs owner approval'); this.name = 'QueueDependencyNotApprovedError'; }
}
export class QueuePushRefusedError extends Error {
  constructor(readonly code: 'QUEUE_EVENT_INVALID' | 'QUEUE_EMPTY_PUSH' | 'QUEUE_TOO_MANY_EVENTS' | 'QUEUE_EVENT_TOO_LARGE' | 'QUEUE_DELAY_OUT_OF_RANGE') { super(code); this.name = 'QueuePushRefusedError'; }
}

/** The production queue port until the dependency is approved: every push fails loudly. Nothing is dropped silently. */
export function createUnboundQueuePort(): QueuePort {
  return { push: async () => { throw new QueueDependencyNotApprovedError(); } };
}

export interface QueueLimits { readonly queueEventsPerPush: number; readonly queueBytesPerEventLongConsumer: number; readonly queueMaxDelaySeconds: number }
const DEFAULT_LIMITS: QueueLimits = PLATFORM_LIMITS;

export class ForgeQueueAdapter implements QueueAdapter {
  constructor(private readonly port: QueuePort, private readonly limits: QueueLimits = DEFAULT_LIMITS) {
    if (!port || typeof port.push !== 'function') throw new Error('QUEUE_PORT_INVALID');
  }
  async push(events: readonly WakeEvent[], opts: { delayInSeconds?: number } = {}): Promise<{ eventIds: string[] }> {
    if (!Array.isArray(events) || events.length === 0) throw new QueuePushRefusedError('QUEUE_EMPTY_PUSH');
    if (events.length > this.limits.queueEventsPerPush) throw new QueuePushRefusedError('QUEUE_TOO_MANY_EVENTS');
    const delay = opts?.delayInSeconds ?? 0;
    if (!Number.isFinite(delay) || delay < 0 || delay > this.limits.queueMaxDelaySeconds) throw new QueuePushRefusedError('QUEUE_DELAY_OUT_OF_RANGE');
    const payloads: WakeEvent[] = [];
    for (const e of events) {
      const v = validateWakeEvent(e);
      if (!v.ok) throw new QueuePushRefusedError('QUEUE_EVENT_INVALID');
      if (Buffer.byteLength(JSON.stringify(v.value), 'utf8') > this.limits.queueBytesPerEventLongConsumer) throw new QueuePushRefusedError('QUEUE_EVENT_TOO_LARGE');
      payloads.push(v.value);
    }
    const ids = await this.port.push(payloads, delay > 0 ? { delayInSeconds: Math.ceil(delay) } : undefined);
    return { eventIds: [...ids] };
  }
}

// ---- consumer wrapper -----------------------------------------------------------------------------------------------------------------------------

/** What the platform hands a consumer. The exact property that carries the pushed body (`payload` or `body`) and the retry counter are UNVERIFIED until a deployment; both spellings are read. */
export interface ConsumerEvent { readonly payload?: unknown; readonly body?: unknown; readonly retryContext?: { readonly retryCount?: number }; readonly retryCount?: number }

/** Builds the documented retry request (`new InvocationError({ retryOptions: { retryAfter, retryReason, retryData } })`). Injected: `@forge/events` is not available (see the file header). */
export interface InvocationErrorFactory { retry(o: { retryAfterSeconds: number; retryData?: unknown }): unknown }

export interface ConsumerDeps {
  /** Processes one validated-by-the-runner wake event. Its report is returned to the caller only for tests; the platform ignores a consumer's return value. */
  handle(event: unknown): Promise<unknown>;
  readonly invocationError?: InvocationErrorFactory;
  readonly maxPlatformRetries?: number;
  /**
   * The product's own limit on the deliveries of ONE wake message (the platform redelivers a run that throws, is killed or times out for up to 24 h). The delivery whose number
   * (retry counter + 1) reaches the limit does no work, leaves one visible reason (a log line) and returns normally: this delivery ends normally, which Atlassian documents as delivered; repeats after a
   * platform error are outside the app's control. The next scheduled wake starts a new message and the durable job record decides what is left to do. Absent: no limit (as before).
   */
  readonly deliveryLimit?: number;
  /** Where the one-line reasons go (the entry passes the platform log; this layer writes no console statements). */
  readonly report?: (line: string) => void;
}

/** A storage call refused with a rate limit or a 5xx: the only faults worth a platform retry. An invocation kill, a validation failure or a bug is NEVER retried (it propagates). */
export function isTransientPlatformFault(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const x = e as { code?: unknown; status?: unknown; responseDetails?: { status?: unknown } };
  const status = typeof x.status === 'number' ? x.status : typeof x.responseDetails?.status === 'number' ? x.responseDetails.status : null;
  return x.code === 'RATE_LIMITED' || status === 429 || (status !== null && status >= 500 && status <= 599);
}

/**
 * The retry counter of a delivery: how many times this message was delivered BEFORE. The platform documents `retryContext.retryCount` (typed in the pinned `@forge/events` as `AsyncEvent.retryContext?.retryCount`)
 * and sends the context only on repeats, so an event with NO `retryContext` is the normal INITIAL delivery (counter 0). Whether the hosted platform really sends that name is UNPROVEN until a hosted S0 run.
 * Returns null only when a `retryContext` is present without a whole-number `retryCount` (an invalid counter); nothing is then assumed.
 */
export function deliveryCounter(event: ConsumerEvent | undefined | null): number | null {
  const ctx = event?.retryContext as { retryCount?: unknown } | undefined | null;
  if (ctx === undefined || ctx === null) return Number.isInteger(event?.retryCount) ? (event!.retryCount as number) : 0;
  return typeof ctx === 'object' && Number.isInteger(ctx.retryCount) && (ctx.retryCount as number) >= 0 ? (ctx.retryCount as number) : null;
}
/**
 * The delivery limit, decided from the event alone (no storage, port or module is touched): true = this delivery is the last one allowed, do nothing and end it (one log line through `report`).
 * An initial delivery (no `retryContext`) is counter 0 and is silent. A `retryContext` without a whole-number `retryCount` is let through and says so: the limit cannot be applied to it.
 */
/** The counter exactly as the platform sent it (a whole non-negative `retryContext.retryCount`), or null when there is none: used for the quick-retry rule, which never assumes a counter. */
export function explicitCounter(event: ConsumerEvent | undefined | null): number | null {
  const ctx = event?.retryContext as { retryCount?: unknown } | undefined | null;
  if (ctx !== undefined && ctx !== null) return typeof ctx === 'object' && Number.isInteger(ctx.retryCount) && (ctx.retryCount as number) >= 0 ? (ctx.retryCount as number) : null;
  return Number.isInteger(event?.retryCount) && (event!.retryCount as number) >= 0 ? (event!.retryCount as number) : null;
}
export function deliveryRefused(event: ConsumerEvent | undefined | null, limit: number | undefined, report?: (line: string) => void): boolean {
  if (limit === undefined) return false;
  const counter = deliveryCounter(event);
  if (counter === null) { report?.('CONSUMER_RETRY_COUNTER_INVALID: the delivery carries a retry context without a whole-number retry count; the delivery limit cannot be applied to this message'); return false; }
  if (counter + 1 >= limit) { report?.(`CONSUMER_DELIVERY_LIMIT: delivery ${counter + 1} of one wake message reached the limit of ${limit}; no work was done; the next scheduled wake continues from the durable job record`); return true; }
  return false;
}

export function createConsumerHandler(d: ConsumerDeps): (event: ConsumerEvent, context?: unknown) => Promise<unknown> {
  if (!d || typeof d.handle !== 'function') throw new Error('CONSUMER_DEPS_INVALID');
  const maxRetries = d.maxPlatformRetries ?? 5;
  return async (event) => {
    if (deliveryRefused(event, d.deliveryLimit, d.report)) return undefined;
    const body = event === null || typeof event !== 'object' ? undefined : (event.payload !== undefined ? event.payload : event.body);
    try {
      await d.handle(body);
      return undefined;
    } catch (e) {
      const count = explicitCounter(event);   // a quick retry is asked for ONLY when the delivery carries an explicit counter: without one (an initial delivery or a counter that never arrives) every delivery would look like the first and ask for a new try after 30 s for ever (about 2,850 tries a day), so the error goes through instead
      if (d.invocationError && isTransientPlatformFault(e) && count !== null && count < maxRetries) {
        return d.invocationError.retry({ retryAfterSeconds: Math.min(PLATFORM_LIMITS.queueRetryMaxAfterSeconds, 30 * 2 ** count) });
      }
      throw e;
    }
  };
}
