/**
 * Structured outcome of one storage operation (hotfix5). An operation that can fail is run through `attempt`, which returns `{ ok: true, value }` or
 * `{ ok: false, code }` where `code` is `<LABEL>:<error class>` (never the error message, which can carry key names or tenant data). The CALLER must check
 * `ok` explicitly and account for a failure (count it, record its code, downgrade the final status). There is no "ignore" form: a failure is data, not an exception swallowed.
 */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };

function errorClassOf(e: unknown): string {
  const n = e && typeof e === 'object' ? (e as { constructor?: { name?: unknown } }).constructor?.name : typeof e;
  return typeof n === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(n) ? n : 'Error';
}

export async function attempt<T>(label: string, op: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await op() };
  } catch (e) {
    return { ok: false, code: `${label}:${errorClassOf(e)}` };
  }
}

/** Synchronous form of `attempt`: the same structured outcome, for an operation that can throw but is not asynchronous. The caller checks `ok`. */
export function attemptSync<T>(label: string, op: () => T): Outcome<T> {
  try {
    return { ok: true, value: op() };
  } catch (e) {
    return { ok: false, code: `${label}:${errorClassOf(e)}` };
  }
}

/** Collects distinct failure codes (bounded) so a final result and the log can say WHAT failed without listing keys. */
export function failureLedger(max = 5) {
  const codes: string[] = [];
  let count = 0;
  return {
    record(code: string): void { count++; if (codes.length < max && !codes.includes(code)) codes.push(code); },
    get count(): number { return count; },
    get codes(): string[] { return codes.slice(); },
  };
}
