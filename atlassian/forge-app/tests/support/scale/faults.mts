/**
 * Declarative fault injection shared by the doubles.
 *
 * Jira:   rules match by endpoint path / identity and fire on the Nth (or from the Nth, `times` times) matching call:
 *           429 (with Retry-After), 5xx, timeout, truncated page, malformed body, duplicate page, empty-but-not-last page.
 * KVS:    failWrite / killAfterWrite / killBeforeWrite on the Nth WRITE operation, failRead on the Nth read. `when: 'before'` means the operation is
 *         rejected without effect; `when: 'after'` means it IS applied and the caller still receives an error (response lost).
 * Queue:  duplicateDelivery on the Nth delivery.
 * A rule that never fires is reported by `unfired()`, so a test cannot pass because its fault silently never happened.
 */
export type JiraFaultAction =
  | { kind: '429'; retryAfterSec?: number; reason?: string; /** answer 429 WITHOUT a Retry-After header */ noRetryAfter?: boolean }
  | { kind: '5xx'; status?: number }
  | { kind: 'timeout'; afterMs?: number }
  | { kind: 'truncated' }
  | { kind: 'malformed' }
  | { kind: 'duplicate' }
  | { kind: 'emptyNotLast' }
  /** one row of the page carries a string field of this many bytes (a value far above what one stored value may hold) */
  | { kind: 'oversized'; bytes: number };

export interface JiraFaultMatch {
  path?: RegExp;
  identity?: 'app' | 'user';
  /** 1-based: fire starting at the Nth matching call (default 1). */
  nth?: number;
  /** How many consecutive matching calls fire (default 1; Infinity = every matching call from nth on). */
  times?: number;
}
export interface JiraFaultRule { name: string; match: JiraFaultMatch; action: JiraFaultAction; seen: number; fired: number }

export type KvsWriteOpName = 'set' | 'delete' | 'batchDelete' | 'transact' | 'entitySet' | 'entityDelete';
export interface KvsFaultRule {
  name: string;
  kind: 'fail' | 'kill' | 'hang';
  target: 'write' | 'read';
  nth: number;
  when: 'before' | 'after';
  ops?: KvsWriteOpName[];
  /** READ rules only: the rule fires only for these kinds of read (for example 'query' = a list, 'entityGet'); absent = every read. */
  readOps?: string[];
  /** persistent rules only: stop after this many firings (absent = no end). */
  times?: number;
  error?: Error;
  /** From the Nth operation on, EVERY matching operation fires (a fault that stays until the test clears it). */
  persistent?: boolean;
  fired: number;
}
export interface QueueFaultRule { name: string; nth: number; times: number; fired: number }

export class FaultPlan {
  readonly jira: JiraFaultRule[] = [];
  readonly kvs: KvsFaultRule[] = [];
  readonly queue: QueueFaultRule[] = [];

  jiraFault(name: string, match: JiraFaultMatch, action: JiraFaultAction): this {
    this.jira.push({ name, match, action, seen: 0, fired: 0 });
    return this;
  }
  /** Every call to a matching endpoint from the first one is answered 429 (a pool that stays exhausted). */
  jiraRateLimitAlways(name: string, retryAfterSec: number, path?: RegExp): this {
    return this.jiraFault(name, { path, nth: 1, times: Number.POSITIVE_INFINITY }, { kind: '429', retryAfterSec });
  }
  /** The Nth write operation (1-based, in the order attempted) fails. */
  failWrite(nth: number, opts: { when?: 'before' | 'after'; ops?: KvsWriteOpName[]; error?: Error; name?: string } = {}): this {
    this.kvs.push({ name: opts.name ?? `failWrite#${nth}`, kind: 'fail', target: 'write', nth, when: opts.when ?? 'before', ops: opts.ops, error: opts.error, fired: 0 });
    return this;
  }
  /** The invocation is killed after the Nth write operation has been APPLIED (the caller never sees its response). */
  killAfterWrite(nth: number, name?: string): this {
    this.kvs.push({ name: name ?? `killAfterWrite#${nth}`, kind: 'kill', target: 'write', nth, when: 'after', fired: 0 });
    return this;
  }
  /** The invocation is killed just before the Nth write operation is applied. */
  killBeforeWrite(nth: number, name?: string): this {
    this.kvs.push({ name: name ?? `killBeforeWrite#${nth}`, kind: 'kill', target: 'write', nth, when: 'before', fired: 0 });
    return this;
  }
  failRead(nth: number, opts: { error?: Error; name?: string } = {}): this {
    this.kvs.push({ name: opts.name ?? `failRead#${nth}`, kind: 'fail', target: 'read', nth, when: 'before', error: opts.error, fired: 0 });
    return this;
  }
  /** Every write from the Nth on fails (a permanent store error, or with `error.status` 503 a store that stays unavailable). `when: 'after'` applies the write and still reports an error. */
  failWritesFrom(nth: number, opts: { when?: 'before' | 'after'; error?: Error; name?: string; ops?: KvsWriteOpName[] } = {}): this {
    this.kvs.push({ name: opts.name ?? `failWritesFrom#${nth}`, kind: 'fail', target: 'write', nth, when: opts.when ?? 'before', ops: opts.ops, error: opts.error, persistent: true, fired: 0 });
    return this;
  }
  /** From the Nth write on, the invocation is killed right after EVERY applied write (the work is done, the answer never arrives). */
  killAfterWritesFrom(nth: number, name?: string): this {
    this.kvs.push({ name: name ?? `killAfterWritesFrom#${nth}`, kind: 'kill', target: 'write', nth, when: 'after', persistent: true, fired: 0 });
    return this;
  }
  /** Every read from the Nth on never answers within the invocation (a hanging store call). */
  /** From the Nth read on, every read of these kinds (e.g. ['query'] for lists) fails, `times` times in all (absent: until cleared). */
  failReadKindsFrom(readOps: string[], nth: number, opts: { times?: number; error?: Error; name?: string } = {}): this {
    this.kvs.push({ name: opts.name ?? `failReadKindsFrom#${readOps.join('+')}#${nth}`, kind: 'fail', target: 'read', nth, when: 'before', readOps, times: opts.times, error: opts.error, persistent: true, fired: 0 });
    return this;
  }
  hangReadsFrom(nth: number, name?: string): this {
    this.kvs.push({ name: name ?? `hangReadsFrom#${nth}`, kind: 'hang', target: 'read', nth, when: 'before', persistent: true, fired: 0 });
    return this;
  }
  duplicateDelivery(nth: number, times = 1, name?: string): this {
    this.queue.push({ name: name ?? `duplicateDelivery#${nth}`, nth, times, fired: 0 });
    return this;
  }
  clear(): void { this.jira.length = 0; this.kvs.length = 0; this.queue.length = 0; }
  /** Names of rules that never fired. */
  unfired(): string[] {
    return [...this.jira, ...this.kvs, ...this.queue].filter((r) => r.fired === 0).map((r) => r.name);
  }
}
