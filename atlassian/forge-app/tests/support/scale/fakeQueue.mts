/**
 * Fake Forge async-events queue + consumer, on virtual time. Enforces the documented push limits (50 events and 200 KB per push, 100 KB per event for a
 * consumer with a timeout above 55 s, 500 events per virtual minute, delay <= 900 s, retryData <= 4 KB, 1,000 cyclic pushes per initial invocation) and
 * delivers AT LEAST ONCE: a duplicate delivery can be injected (faults.duplicateDelivery) and nothing guarantees ordering.
 *
 * ASSUMPTIONS (not documented in the sources reached): a consumer that throws or is killed at its timeout is NOT redelivered unless it returned
 * { retry: { retryAfterSec, retryData } } (the documented InvocationError / RetryOptions mechanism); queue concurrency is unbounded; hop latency
 * (push to first delivery) defaults to 5 s per the capacity model.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { HarnessContext } from './context.mts';
import type { InvocationResult } from './invocation.mts';

export class QueueError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'QueueError'; }
}

export type ConsumerOutcome = void | { retry: { retryAfterSec: number; retryData?: unknown } };
export type Consumer = (event: { body: unknown; attempt: number; retryData?: unknown; eventId: string }) => Promise<ConsumerOutcome>;
export interface DeliveryRecord { eventId: string; attempt: number; startedMs: number; status: InvocationResult<unknown>['status']; elapsedMs: number; duplicate: boolean }

interface Root { pushes: number }

export class FakeQueue {
  private readonly roots = new AsyncLocalStorage<Root>();
  private readonly perMinute = new Map<number, number>();
  private pending = 0;
  private waiters: Array<() => void> = [];
  private deliverySeq = 0;
  private nextEvent = 1;
  private readonly cancelled = new Set<string>();
  readonly deliveries: DeliveryRecord[] = [];
  /** The documented platform retry (async-events-api, 1 Sep 2026): a consumer run that throws, is killed or times out is retried with exponential backoff up to ~15 min apart inside the retention window (24 h, extended to at most 96 h). */
  private platformRetry: { retentionMs: number; backoffInitialMs: number; backoffMaxMs: number } | null = null;
  private readonly enqueuedAt = new Map<string, number>();
  enablePlatformRetry(o: { retentionMs?: number; backoffInitialMs?: number; backoffMaxMs?: number } = {}): void { this.platformRetry = { retentionMs: o.retentionMs ?? 24 * 3_600_000, backoffInitialMs: o.backoffInitialMs ?? 30_000, backoffMaxMs: o.backoffMaxMs ?? 900_000 }; }
  /** Total virtual seconds the consumer ran (every delivery), for the cost report. */
  runSeconds(): number { return this.deliveries.reduce((s, d) => s + d.elapsedMs, 0) / 1000; }

  constructor(private readonly ctx: HarnessContext, private consumer: Consumer, private readonly opts: { consumerTimeoutMs?: number; hopLatencyMs?: number } = {}) {}

  setConsumer(c: Consumer): void { this.consumer = c; }

  /** Validates and enqueues. Returns the event ids. */
  push(events: unknown[], o: { delayInSeconds?: number } = {}): string[] {
    const L = this.ctx.limits, m = this.ctx.meter.queue;
    const reject = (code: string, msg: string): never => { m.rejectedPushes++; throw new QueueError(code, msg); };
    if (!Array.isArray(events) || events.length === 0) reject('EMPTY_PUSH', 'A push needs at least one event');
    if (events.length > L.queueEventsPerPush) reject('TOO_MANY_EVENTS', `${events.length} events exceeds ${L.queueEventsPerPush} per push`);
    const sizes = events.map((e) => Buffer.byteLength(JSON.stringify({ body: e }), 'utf8'));
    if (sizes.reduce((a, b) => a + b, 0) > L.queueBytesPerPush) reject('PUSH_TOO_LARGE', `push exceeds ${L.queueBytesPerPush} bytes`);
    const longConsumer = (this.opts.consumerTimeoutMs ?? L.asyncInvocationMs) > L.asyncDefaultInvocationMs;
    if (longConsumer && sizes.some((s) => s > L.queueBytesPerEventLongConsumer)) reject('EVENT_TOO_LARGE', `an event exceeds ${L.queueBytesPerEventLongConsumer} bytes for a consumer with a timeout above ${L.asyncDefaultInvocationMs} ms`);
    const delay = o.delayInSeconds ?? 0;
    if (!(delay >= 0) || delay > L.queueMaxDelaySeconds) reject('DELAY_TOO_LARGE', `delay ${delay} s outside 0..${L.queueMaxDelaySeconds}`);
    const now = this.ctx.clock.now(), minute = Math.floor(now / 60_000);
    const used = this.perMinute.get(minute) ?? 0;
    if (used + events.length > L.queueEventsPerMinute) reject('EVENTS_PER_MINUTE', `more than ${L.queueEventsPerMinute} events pushed in one minute`);
    const root = this.roots.getStore();
    if (root) { root.pushes++; if (root.pushes > L.queueCyclicPushes) reject('CYCLIC_LIMIT', `more than ${L.queueCyclicPushes} cyclic pushes from one initial invocation`); m.maxCyclicDepth = Math.max(m.maxCyclicDepth, root.pushes); }
    this.perMinute.set(minute, used + events.length);
    m.pushes++; m.events += events.length;
    const ids = events.map((body) => { const id = `evt-${this.nextEvent++}`; this.enqueuedAt.set(id, now); this.schedule(id, body, 1, undefined, delay * 1000 + (this.opts.hopLatencyMs ?? 5_000), false); return id; });
    return ids;
  }

  cancel(eventId: string): void { this.cancelled.add(eventId); }

  private schedule(eventId: string, body: unknown, attempt: number, retryData: unknown, afterMs: number, duplicate: boolean): void {
    this.pending++;
    this.ctx.clock.at(this.ctx.clock.now() + afterMs, () => { void this.deliver(eventId, body, attempt, retryData, duplicate); });
  }

  private done(): void {
    this.pending--;
    if (this.pending === 0) { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
  }

  private async deliver(eventId: string, body: unknown, attempt: number, retryData: unknown, duplicate: boolean): Promise<void> {
    const m = this.ctx.meter.queue;
    if (this.cancelled.has(eventId)) { this.done(); return; }
    const seq = ++this.deliverySeq;
    m.deliveries++;
    if (duplicate) m.duplicateDeliveries++;
    const rule = this.ctx.faults.queue.find((r) => seq >= r.nth && r.fired < r.times && !duplicate);
    if (rule) { rule.fired++; this.schedule(eventId, body, attempt, retryData, 1_000, true); }
    const root: Root = { pushes: 0 };
    const res = await this.ctx.runner.run('async', () => this.roots.run(root, () => this.consumer({ body, attempt, retryData, eventId })), { limitMs: this.opts.consumerTimeoutMs });
    this.deliveries.push({ eventId, attempt, startedMs: res.startedMs, status: res.status, elapsedMs: res.elapsedMs, duplicate });
    if (res.status !== 'COMPLETED' && this.platformRetry && !duplicate) {
      const pr = this.platformRetry, delay = Math.min(pr.backoffMaxMs, pr.backoffInitialMs * 2 ** Math.min(30, attempt - 1));
      if (this.ctx.clock.now() + delay <= (this.enqueuedAt.get(eventId) ?? 0) + pr.retentionMs) this.schedule(eventId, body, attempt + 1, undefined, delay, false);
    }
    const out = res.status === 'COMPLETED' ? (res.value as ConsumerOutcome) : undefined;
    if (out && typeof out === 'object' && 'retry' in out) {
      const bytes = Buffer.byteLength(JSON.stringify(out.retry.retryData ?? null), 'utf8');
      if (bytes > this.ctx.limits.queueRetryDataBytes) this.ctx.meter.queue.rejectedPushes++;
      else this.schedule(eventId, body, attempt + 1, out.retry.retryData, Math.min(out.retry.retryAfterSec, this.ctx.limits.queueRetryMaxAfterSeconds) * 1000, false);
    }
    this.done();
  }

  /** Resolves when every enqueued event (and every retry or duplicate it caused) has been delivered. Drives virtual time. */
  idle(): Promise<void> {
    const wait = this.pending === 0 ? Promise.resolve() : new Promise<void>((resolve) => { this.waiters.push(resolve); });
    return this.ctx.clock.run(wait);
  }
}
