// The strict TAP gate used by the integration-selftests workflow: the exact inventory must run and pass; a missing, skipped, failed, cancelled or todo test, a wrong suite count or a non-zero exit code all fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateTap, countDeclaredTests } from '../tap_gate.mjs';
const tapOf = (n, over = {}) => {
  const s = { tests: n, suites: 0, pass: n, fail: 0, cancelled: 0, skipped: 0, todo: 0, ...over };
  return [...Array.from({ length: n - (over.dropOk ?? 0) }, (_, i) => `ok ${i + 1} - t${i + 1}`), ...(over.extraLines ?? []), ...Object.entries(s).filter(([k]) => k !== 'dropOk').map(([k, v]) => `# ${k} ${v}`)].join('\n') + '\n';
};
test('the exact inventory passing with exit 0 is accepted', () => { assert.deepEqual(evaluateTap(tapOf(31), 0, 31), { ok: true, why: [] }); });
test('negative: one test fewer than the pinned inventory (missing test) fails', () => { assert.equal(evaluateTap(tapOf(30), 0, 31).ok, false); });
test('negative: one test more than the pinned inventory fails (the old pin of 29 against 31 tests)', () => { assert.equal(evaluateTap(tapOf(31), 0, 29).ok, false); });
test('negative: a skipped test fails, even when every count adds up', () => { const r = evaluateTap(tapOf(31, { pass: 30, skipped: 1 }), 0, 31); assert.equal(r.ok, false); assert.ok(r.why.some((w) => w.includes('skipped'))); });
test('negative: a test marked SKIP or TODO on its ok line fails', () => { assert.equal(evaluateTap(tapOf(31, { extraLines: ['ok 32 - x # SKIP gone'] }), 0, 31).ok, false); assert.equal(evaluateTap(tapOf(31, { extraLines: ['ok 32 - x # TODO later'] }), 0, 31).ok, false); });
test('negative: a failing, cancelled or todo count fails', () => { for (const o of [{ fail: 1, pass: 30 }, { cancelled: 1, pass: 30 }, { todo: 1 }, { suites: 1 }]) assert.equal(evaluateTap(tapOf(31, o), 0, 31).ok, false, JSON.stringify(o)); });
test('negative: a not ok line fails', () => { assert.equal(evaluateTap(tapOf(31, { extraLines: ['not ok 32 - broke'] }), 0, 31).ok, false); });
test('negative: a non-zero exit code fails an otherwise perfect report', () => { for (const rc of [1, 2, 78, '', 'x']) assert.equal(evaluateTap(tapOf(31), rc, 31).ok, false, String(rc)); });
test('negative: an empty or unreadable report, a repeated summary line and an invalid expected count fail', () => {
  assert.equal(evaluateTap('', 0, 31).ok, false);
  assert.equal(evaluateTap(tapOf(31) + '# tests 31\n', 0, 31).ok, false);
  for (const e of [0, -1, 2.5, NaN]) assert.equal(evaluateTap(tapOf(31), 0, e).ok, false);
});
test('negative: a pinned count that differs from the declared test inventory fails even when the report matches the pin', () => {
  assert.equal(evaluateTap(tapOf(29), 0, 29, 31).ok, false);
  assert.equal(evaluateTap(tapOf(31), 0, 31, 31).ok, true);
});
test('the pinned inventory of the integration workflow equals the real declarations in the two selftest files', () => {
  const dir = new URL('./', import.meta.url);
  const n = countDeclaredTests(['approval_integration.selftest.mjs', 'deploy_job_paths.selftest.mjs'].map((f) => readFileSync(new URL(f, dir), 'utf8')));
  const wf = readFileSync(new URL('../../workflows/forge-guarded-integration-selftests.yml', dir), 'utf8');
  assert.equal(Number(/^  EXPECTED_INTEGRATION_TESTS: "(\d+)"$/m.exec(wf)?.[1]), n);
  assert.match(wf, /tap_gate\.mjs "\$RUNNER_TEMP\/int\.tap" "\$rc" "\$EXPECTED_INTEGRATION_TESTS"/);
});
