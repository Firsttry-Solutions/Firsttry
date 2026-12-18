/**
 * Test support (runtime builder F): captures EVERY console method and process.stdout/stderr writes while a callback runs, so the log-protection tests can
 * assert that identifiers, free text, secrets and seals never reach a log line. Restores everything in `finally` (also on a throw).
 */
export type Captured = { channel: string; text: string };
const METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;

export async function captureLogs<T>(fn: () => Promise<T>): Promise<{ result: T; lines: Captured[]; all: string }> {
  const lines: Captured[] = [];
  const c = console as unknown as Record<string, (...a: unknown[]) => void>;
  const saved: Record<string, (...a: unknown[]) => void> = {};
  const fmt = (a: unknown[]) => a.map((x) => (typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch (e) { return String(x); } })())).join(' ');
  for (const m of METHODS) { saved[m] = c[m]; c[m] = (...a: unknown[]) => { lines.push({ channel: m, text: fmt(a) }); }; }
  const out = process.stdout.write.bind(process.stdout); const err = process.stderr.write.bind(process.stderr);
  (process.stdout as any).write = (chunk: unknown) => { lines.push({ channel: 'stdout', text: String(chunk) }); return true; };
  (process.stderr as any).write = (chunk: unknown) => { lines.push({ channel: 'stderr', text: String(chunk) }); return true; };
  try {
    const result = await fn();
    return { result, lines, all: lines.map((l) => l.text).join('\n') };
  } finally {
    for (const m of METHODS) c[m] = saved[m];
    (process.stdout as any).write = out; (process.stderr as any).write = err;
  }
}
