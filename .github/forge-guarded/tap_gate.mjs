// Strict gate for a `node --test` TAP report: the exact number of tests must have run, all passed, nothing failed, was skipped, cancelled or left todo, and the exit code was 0.
// usage: node tap_gate.mjs <tap-file> <exit-code> <expected-tests> [test-source-file ...]
// When source files are given, the number of top-level test( ) declarations in them must equal the expected number too, so the pinned number cannot silently drift from the real inventory.
import { readFileSync } from 'node:fs';
export function evaluateTap(tap, rc, expected, sourceCount = null) {
  const why = [];
  if (!Number.isInteger(expected) || expected < 1) return { ok: false, why: ['expected test count is not a positive integer'] };
  if (String(rc) !== '0') why.push(`node --test exit code ${rc}`);
  const summary = (k) => { const m = [...tap.matchAll(new RegExp(`^# ${k} (\\d+)$`, 'gm'))]; return m.length === 1 ? Number(m[0][1]) : null; };
  const want = { tests: expected, suites: 0, pass: expected, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  for (const [k, v] of Object.entries(want)) { const got = summary(k); if (got !== v) why.push(`'# ${k}' is ${got === null ? 'missing or repeated' : got}, expected ${v}`); }
  const ok = (tap.match(/^ok \d+ - /gm) ?? []).length; if (ok !== expected) why.push(`${ok} top-level ok lines, expected ${expected}`);
  const bad = (tap.match(/^not ok /gm) ?? []).length; if (bad !== 0) why.push(`${bad} not ok lines`);
  const marked = (tap.match(/^(ok|not ok) \d+ - .*# (SKIP|TODO)\b/gm) ?? []).length; if (marked !== 0) why.push(`${marked} tests marked SKIP or TODO`);
  if (sourceCount !== null && sourceCount !== expected) why.push(`the test sources declare ${sourceCount} top-level tests, the pinned inventory is ${expected}`);
  return { ok: why.length === 0, why };
}
export const countDeclaredTests = (texts) => texts.reduce((n, t) => n + (t.match(/^test\(/gm) ?? []).length, 0);
if (import.meta.url === 'file://' + process.argv[1]) {
  const [, , tapFile, rc, expected, ...sources] = process.argv;
  let tap = ''; try { tap = readFileSync(tapFile, 'utf8'); } catch { /* an unreadable report fails every count */ }
  const n = sources.length ? countDeclaredTests(sources.map((f) => readFileSync(f, 'utf8'))) : null;
  const v = evaluateTap(tap, rc, Number(expected), n);
  console.log(v.ok ? `tap_gate=PASS tests=${expected} skipped=0` : `tap_gate=FAIL ${v.why.join('; ')}`); process.exit(v.ok ? 0 : 1);
}
