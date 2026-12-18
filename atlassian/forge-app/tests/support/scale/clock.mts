/**
 * Virtual time for the scale harness: nothing here ever sleeps for real.
 *
 * Doubles call `clock.sleep(ms)` to model latency; the driver `clock.run(promise)` lets all pending microtasks run (one real setImmediate turn), then jumps
 * virtual time to the earliest pending timer, and repeats until `promise` settles. Concurrent calls therefore overlap in virtual time exactly like concurrent
 * requests (a Promise.all of ten 161 ms calls costs 161 ms, not 1.61 s).
 *
 * `onTick` lets a test keep the JavaScript `Date` in step with the clock: `new VirtualClock({ onTick: (ms) => vi.setSystemTime(ms) })` after
 * `vi.useFakeTimers({ toFake: ['Date'] })`. Fake timers must NOT fake setImmediate (the driver needs the real one).
 */
export class VirtualClockDeadlock extends Error {
  constructor(message: string) { super(message); this.name = 'VirtualClockDeadlock'; }
}

export interface TimerHandle { cancel(): void }

interface Timer { at: number; seq: number; fire: () => void; cancelled: boolean }

export interface VirtualClockOptions {
  startMs?: number;
  onTick?: (ms: number) => void;
  /**
   * When true, a timer registered while no driver (`run`) is active is advanced by a background step as soon as the event loop is idle, so test code can
   * `await world.kvs.kvs.set(...)` directly. Off by default: with it on, leftover timers of a killed invocation can move virtual time between statements.
   */
  autoDrive?: boolean;
}

export class VirtualClock {
  private t: number;
  private seq = 0;
  private timers: Timer[] = [];
  private depth = 0;
  private readonly onTick?: (ms: number) => void;
  private readonly autoDrive: boolean;
  private kicking = false;

  constructor(opts: VirtualClockOptions = {}) {
    this.t = opts.startMs ?? Date.UTC(2026, 11, 5, 10, 0, 0);
    this.onTick = opts.onTick;
    this.autoDrive = opts.autoDrive === true;
    this.onTick?.(this.t);
  }

  now(): number { return this.t; }

  /** Jump forward (never backward) without running timers; for tests that need "an hour later". Timers due by then fire on the next run(). */
  setNow(ms: number): void {
    if (ms < this.t) throw new Error(`VirtualClock cannot move backwards (${ms} < ${this.t})`);
    this.t = ms;
    this.onTick?.(this.t);
  }

  at(ms: number, fire: () => void): TimerHandle {
    const timer: Timer = { at: ms, seq: this.seq++, fire, cancelled: false };
    this.timers.push(timer);
    this.kick();
    return { cancel: () => { timer.cancelled = true; } };
  }

  sleep(ms: number): Promise<void> {
    if (!(ms > 0)) return Promise.resolve();
    return new Promise<void>((resolve) => { this.at(this.t + ms, resolve); });
  }

  pendingTimers(): number { return this.timers.filter((x) => !x.cancelled).length; }

  /**
   * Drives virtual time until `p` settles. Re-entrant: inside a driver, run() just returns p (the outer driver advances time).
   * Pass a FACTORY (`clock.run(() => Promise.all([...]))`) when the promise starts several invocations: the driver is then active before any of them starts,
   * so it keeps advancing time until all of them have settled. A promise created before run() is called is driven only until it alone settles.
   */
  async run<T>(input: Promise<T> | (() => Promise<T>)): Promise<T> {
    if (this.depth > 0) return typeof input === 'function' ? input() : input;
    this.depth++;
    const p = typeof input === 'function' ? input() : input;
    try {
      let done = false, ok = false, value: T | undefined, error: unknown;
      p.then((v) => { done = true; ok = true; value = v; }, (e) => { done = true; error = e; });
      let idle = 0;
      while (!done) {
        await new Promise<void>((r) => setImmediate(r));
        if (done) break;
        const due = this.nextDue();
        if (due === null) {
          if (++idle > 8) throw new VirtualClockDeadlock(`nothing is pending and the promise has not settled (virtual time ${new Date(this.t).toISOString()})`);
          continue;
        }
        idle = 0;
        this.fireDue(due);
      }
      if (ok) return value as T;
      throw error;
    } finally {
      this.depth--;
      if (this.depth === 0) this.kick();
    }
  }

  private kick(): void {
    if (!this.autoDrive || this.kicking || this.depth > 0) return;
    this.kicking = true;
    setImmediate(() => this.autoStep());
  }

  private autoStep(): void {
    if (this.depth > 0) { this.kicking = false; return; }
    const due = this.nextDue();
    if (due === null) { this.kicking = false; return; }
    this.fireDue(due);
    setImmediate(() => this.autoStep());
  }

  private fireDue(due: number): void {
    if (due > this.t) { this.t = due; this.onTick?.(this.t); }
    const batch = this.timers.filter((x) => !x.cancelled && x.at <= this.t).sort((a, b) => a.at - b.at || a.seq - b.seq);
    this.timers = this.timers.filter((x) => !x.cancelled && x.at > this.t);
    for (const timer of batch) timer.fire();
  }

  private nextDue(): number | null {
    let min: number | null = null;
    for (const x of this.timers) if (!x.cancelled && (min === null || x.at < min)) min = x.at;
    return min;
  }
}
