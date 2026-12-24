import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const y = readFileSync(new URL('../../workflows/forge-guarded-staging-deploy.yml', import.meta.url), 'utf8');
const body = y.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
const job = (n) => { const m = body.match(new RegExp(`\\n  ${n}:\\n([\\s\\S]*?)(?=\\n  [a-z]+:\\n|$)`)); assert.ok(m, n); return m[1]; };
test('trigger: push to the one dedicated branch and path only; no dispatch, inputs, schedule, pull_request', () => {
  assert.match(body, /on:\n  push:\n    branches: \["forge-guarded\/run"\]\n    paths: \["\.github\/forge-guarded\/request\.json"\]/);
  for (const bad of ['workflow_dispatch', 'inputs:', 'schedule:', 'pull_request', 'workflow_run', 'repository_dispatch']) assert.ok(!body.includes(bad), bad);
});
test('only two GitHub-owned actions, both pinned to full commit SHAs; no direct forge deploy/install/lint, no manifest variant, no production or public target', () => {
  const uses = [...body.matchAll(/uses: (\S+)/g)].map((m) => m[1]); assert.equal(uses.length, 2);
  for (const u of uses) assert.match(u, /^actions\/(upload|download)-artifact@[0-9a-f]{40}$/);
  assert.ok(!/forge (deploy|install|uninstall)\b/.test(body)); assert.equal((body.match(/forge lint --non-interactive/g) || []).length, 1); assert.ok(!/--approve(?!-rule| MAJOR_VERSION_RULE)/.test(body));
  for (const bad of ['--manifest', '--env production', '--target public', 'ENTERPRISE_', 'continue-on-error', 'retry', 'nick-fields', '21f0bae2']) assert.ok(!body.includes(bad), bad);
  assert.ok(!/--approve(?!-rule| MAJOR_VERSION_RULE)/.test(body)); assert.equal((body.match(/--approve-rule MAJOR_VERSION_RULE/g) || []).length, 1);
});
test('lint acknowledgement is only ever derived from the verified signed approval output, never from the request', () => {
  assert.match(body, /extra=\(\); \[\[ "\$RV_APPROVE_RULE" == "MAJOR_VERSION_RULE" \]\] && extra=\(--approve-rule MAJOR_VERSION_RULE\)/);
  assert.match(body, /RV_APPROVE_RULE: \$\{\{ steps\.rv\.outputs\.approve_rule \}\}/);
  assert.match(body, /approve_rule: \$\{\{ steps\.vc\.outputs\.approve_rule \}\}/);
});
test('permissions: read-only by default; contents: write only in claim and receipt, which hold no Forge secrets and no candidate code', () => {
  assert.match(body, /\npermissions:\n  contents: read\n/);
  for (const j of ['claim', 'receipt']) { assert.match(job(j), /contents: write/); assert.ok(!/FORGE_/.test(job(j))); assert.ok(!/npm (ci|run)/.test(job(j))); }
  for (const j of ['verify', 'build', 'deploy']) assert.ok(!/contents: write/.test(job(j)), j);
});
test('Forge secrets appear only in the two existing-guard steps and the acknowledged-lint step of the deploy job', () => {
  assert.equal((body.match(/secrets\.FORGE_API_TOKEN/g) || []).length, 3); assert.ok(!/FORGE_API_TOKEN/.test(job('verify') + job('build') + job('claim') + job('receipt')));
  const steps = job('deploy').split('\n      - name:').slice(1); const withSecret = steps.filter((s) => /secrets\.FORGE_API_TOKEN/.test(s));
  assert.equal(withSecret.length, 3); for (const s of withSecret) assert.match(s, /ft_release_guard\.mjs|forge lint --non-interactive -e staging/);
});
test('candidate-controlled scripts run only in the credential-free build job; the credential-bearing deploy job installs with --ignore-scripts and runs no npm scripts or build', () => {
  assert.match(job('build'), /npm ci --no-audit/); assert.match(job('build'), /npm run build:gadget/); assert.ok(!/environment:/.test(job('build'))); assert.ok(!/secrets\./.test(job('build')));
  const d = job('deploy'); assert.ok(!/npm run|build_meta|build:gadget/.test(d)); for (const m of d.matchAll(/npm ci[^\n]*/g)) assert.match(m[0], /--ignore-scripts/);
  assert.match(d, /allow-list/); assert.match(d, /\^\[lh\]/);
});
test('protected environments and ordering: claim and deploy bind dedicated environments; deploy needs claim; verify and build have no environment', () => {
  assert.match(job('claim'), /environment: firsttry-guarded-claim/); assert.match(job('deploy'), /environment: firsttry-guarded-deploy/);
  assert.ok(!/environment:/.test(job('verify'))); assert.match(job('deploy'), /needs: \[verify, build, claim\]/); assert.match(job('claim'), /needs: \[verify, build\]/);
});
test('dry runs never claim: claim runs only in execute mode; deploy runs on a dry run or after a SUCCESSFUL claim', () => {
  assert.match(job('claim'), /if: \$\{\{ needs\.verify\.outputs\.mode == 'execute' \}\}/);
  assert.match(job('deploy'), /needs\.verify\.result == 'success' && needs\.build\.result == 'success' && \(needs\.verify\.outputs\.mode == 'dry_run' \|\| needs\.claim\.result == 'success'\)/);
  assert.ok(!/continue-on-error/.test(body));
});
test('the existing guard always runs with signed approval and remote verification; execute is gated on mode', () => {
  const all = body.split('\n      - name:').filter((s) => s.includes('ft_release_guard.mjs" --target')); assert.equal(all.length, 2);
  for (const s of all) for (const f of ['--require-signed-approval', '--verify-remote', '--expect-sha', '--expect-guard-sha', '--target dev --env staging']) assert.ok(s.includes(f), f);
  const ex = all.find((s) => s.includes('--execute')); assert.match(ex, /if: \$\{\{ env\.RV_MODE == 'execute' \}\}/);
});
test('reviewed code identity (workflow and helpers equal to main) is checked in every job that executes helper code', () => {
  for (const j of ['verify', 'claim', 'deploy', 'receipt']) assert.match(job(j), /git diff --quiet "\$MAIN" -- \.github\/workflows\/forge-guarded-staging-deploy\.yml \.github\/forge-guarded/);
});
test('receipt runs after any claim, including failure or cancellation, and never before a claim succeeded', () => {
  assert.match(job('receipt'), /if: \$\{\{ always\(\) && needs\.claim\.result == 'success' \}\}/);
});
test('concurrency does not cancel in progress; fixed identities are the DEV app and staging environment', () => {
  assert.match(body, /cancel-in-progress: false/); assert.match(body, /59d86182-c1c6-49ea-b2fb-6ee5be52b7fc/); assert.match(body, /84a4fd46-1d6f-4df2-8e15-7fb9529974a0/);
});

import { spawnSync } from 'node:child_process';
test('RERUN CONTROL: the deploy job refuses GITHUB_RUN_ATTEMPT != 1 in its FIRST step (real step executed), and the claim job and claim CLI refuse it too', () => {
  const d = job('deploy'); const steps = d.split('\n      - name:').slice(1); assert.match(steps[0], /GITHUB_RUN_ATTEMPT" == "1"/);
  const run = steps[0].match(/run: \|\n([\s\S]*)$/)[1].replace(/^ {10}/gm, '');
  for (const [att, want] of [['1', 0], ['2', 1], ['3', 1], ['', 1]]) { const r = spawnSync('bash', ['-e', '-c', run], { env: { PATH: process.env.PATH, GITHUB_RUN_ATTEMPT: att }, encoding: 'utf8' }); assert.equal(r.status === 0 ? 0 : 1, want, 'attempt=' + att); }
  assert.match(job('claim'), /GITHUB_RUN_ATTEMPT" == "1"/);
});
test('the claim gate (read-only token, no Forge secrets) precedes every credential-bearing step and the deployment, and uses values the deploy job derived itself', () => {
  const steps = job('deploy').split('\n      - name:').slice(1); const gi = steps.findIndex((x) => /claim_cli\.mjs" gate/.test(x)); const ci = steps.findIndex((x) => /secrets\.FORGE_API_TOKEN/.test(x));
  assert.ok(gi > 0 && ci > gi, 'gate before credentials'); assert.ok(!/FORGE_/.test(steps[gi]));
  assert.match(steps[gi], /APPROVAL_ID: \$\{\{ env\.RV_APPROVAL_ID \}\}/); assert.match(steps[gi], /BUILD_OUTPUTS_SHA256: \$\{\{ env\.RV_BUILD_OUTPUTS_SHA256 \}\}/); assert.match(steps[gi], /APPROVAL_SHA256: \$\{\{ steps\.rv\.outputs\.approval_sha256 \}\}/);
  assert.match(job('deploy'), /RV_BUILD_OUTPUTS_SHA256=\$\(sha256sum/); assert.match(job('build'), /outputs_sha256=\$\(sha256sum/);
  assert.match(job('claim'), /BUILD_OUTPUTS_SHA256: \$\{\{ needs\.build\.outputs\.outputs_sha256 \}\}/);
});

const pw = readFileSync(new URL('../../workflows/forge-guarded-probe.yml', import.meta.url), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
test('probe workflow: dedicated branch/path, probe namespace, contents: write only where needed, no environment, no secrets, no Forge, no production ids', () => {
  assert.match(pw, /branches: \["forge-probe\/run"\]/); assert.match(pw, /paths: \["\.github\/forge-probe\/request\.json"\]/); assert.match(pw, /FT_NAMESPACE: probe/);
  for (const bad of ['environment:', 'secrets.', 'FORGE_', 'forge ', 'workflow_dispatch', 'pull_request', 'ft-claim/', 'ft-receipt/', '21f0bae2', 'continue-on-error']) assert.ok(!pw.includes(bad), bad);
  assert.match(pw, /\npermissions:\n  contents: read\n/); const uses = [...pw.matchAll(/uses: (\S+)/g)].map((m) => m[1]); for (const u of uses) assert.match(u, /^actions\/(upload|download)-artifact@[0-9a-f]{40}$/);
  assert.match(pw, /differs from main/);
});
test('production workflow never selects the probe namespace', () => { assert.ok(!/FT_NAMESPACE/.test(body)); assert.ok(!/forge-probe|ft-probe/.test(body)); });
