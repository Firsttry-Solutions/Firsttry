import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { triggersPullRequest, pullRequestWorkflows, evaluateAcceptance } from './pr_acceptance.mjs';
const H = 'a'.repeat(40);
const TEN = ['ci-core.yml', 'ci-marketplace-pack.yml', 'forge-guarded-cli-compat.yml', 'forge-guarded-integration-selftests.yml', 'marketplace-readiness.yml', 'pages-validate.yml', 'required-gate.yml', 'reviewer_demo_guard.yml', 'security-history.yml', 'static-scan-selftests.yml'].map((f) => `.github/workflows/${f}`);
const run = (path, o = {}) => ({ id: 1, path, event: 'pull_request', head_sha: H, status: 'completed', conclusion: 'success', jobs: [{ name: 'j', conclusion: 'success' }], ...o });
const all = () => TEN.map((p, i) => run(p, { id: 100 + i }));
test('trigger detection: block form, flow form, other events only', () => {
  assert.ok(triggersPullRequest('name: x\non:\n  pull_request:\n    paths: [a]\n'));
  assert.ok(triggersPullRequest('on: [push, pull_request]\n')); assert.ok(triggersPullRequest('on:\n  push:\n  pull_request: {}\n'));
  assert.equal(triggersPullRequest('on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n'), false);
  assert.equal(triggersPullRequest('on:\n  workflow_dispatch:\n# pull_request is only mentioned here\njobs: {}\n'), false);
});
test('the repository has exactly the ten pull_request workflows, and the guarded integration selftests are one of them', () => {
  const dir = new URL('../../.github/workflows/', import.meta.url);
  const wf = pullRequestWorkflows(readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => ({ path: `.github/workflows/${f}`, text: readFileSync(new URL(f, dir), 'utf8') })));
  assert.deepEqual(wf, TEN);
});
test('all ten successful for the head commit is accepted', () => { assert.equal(evaluateAcceptance(TEN, all(), H).ok, true); });
test('negative: integration missing, failed or in progress fails acceptance even though the gate treats it as pending', () => {
  const integ = '.github/workflows/forge-guarded-integration-selftests.yml';
  assert.equal(evaluateAcceptance(TEN, all().filter((r) => r.path !== integ), H).ok, false);
  assert.equal(evaluateAcceptance(TEN, all().map((r) => (r.path === integ ? { ...r, conclusion: 'failure' } : r)), H).ok, false);
  assert.equal(evaluateAcceptance(TEN, all().map((r) => (r.path === integ ? { ...r, status: 'in_progress', conclusion: null } : r)), H).ok, false);
});
test('negative: skipped or cancelled job inside a successful run, run for another commit, push-event run, empty job list, stale failure latest run', () => {
  const p = TEN[0];
  assert.equal(evaluateAcceptance(TEN, all().map((r) => (r.path === p ? { ...r, jobs: [{ name: 'a', conclusion: 'success' }, { name: 'b', conclusion: 'skipped' }] } : r)), H).ok, false);
  assert.equal(evaluateAcceptance(TEN, all().map((r) => (r.path === p ? { ...r, head_sha: 'b'.repeat(40) } : r)), H).ok, false);
  assert.equal(evaluateAcceptance(TEN, all().map((r) => (r.path === p ? { ...r, event: 'push' } : r)), H).ok, false);
  assert.equal(evaluateAcceptance(TEN, all().map((r) => (r.path === p ? { ...r, jobs: [] } : r)), H).ok, false);
  assert.equal(evaluateAcceptance(TEN, [...all(), run(p, { id: 999, conclusion: 'failure' })], H).ok, false, 'the latest run decides');
  assert.equal(evaluateAcceptance(TEN, [...all(), run(p, { id: 1, conclusion: 'failure' })], H).ok, true, 'an older failed run is superseded by the later success');
  assert.equal(evaluateAcceptance([], [], H).ok, false);
});
