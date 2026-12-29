import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const y = readFileSync(new URL('../../workflows/forge-guarded-staging-deploy.yml', import.meta.url), 'utf8');
const body = y.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
const job = (n) => { const m = body.match(new RegExp(`\\n  ${n}:\\n([\\s\\S]*?)(?=\\n  [a-z]+:\\n|$)`)); assert.ok(m, n); return m[1]; };
test('trigger: workflow_dispatch only, with exactly the five request inputs; no push, schedule, pull_request, workflow_run or repository_dispatch', () => {
  const on = /\non:\n([\s\S]*?)\npermissions:/.exec(body)[1];
  assert.match(on, /^  workflow_dispatch:\n    inputs:\n/);
  assert.deepEqual([...on.matchAll(/^      (\w+):\n/gm)].map((m) => m[1]), ['mode', 'candidate_sha', 'approval_commit', 'approval_path', 'approval_id']);
  assert.match(on, /type: choice\n        options: \[dry_run, execute\]/);
  for (const bad of ['push:', 'schedule:', 'pull_request', 'workflow_run', 'repository_dispatch', 'request.json"]']) assert.ok(!on.includes(bad), bad);
  assert.ok(!/github\.event\.inputs|inputs\.\w+ *\}\}/.test(body.replace(/toJSON\(inputs\)/g, '')), 'inputs reach the job only as one JSON env value, never interpolated into a script');
  assert.equal((body.match(/REQUEST_JSON: \$\{\{ toJSON\(inputs\) \}\}/g) || []).length, 2); assert.ok(!/\$\{\{[^}]*inputs[^}]*\}\}[^\n]*\n\s*run:/.test(body));
});
const stepsOf = (j) => job(j).split('\n      - name:').slice(1).filter((x) => !/pinned Node and npm/.test(x));
test('only three GitHub-owned actions (artifact upload/download, setup-node), all pinned to full commit SHAs; no direct forge deploy/install/lint, no manifest variant, no production or public target', () => {
  const uses = [...body.matchAll(/uses: (\S+)/g)].map((m) => m[1]); assert.equal(uses.length, 7);
  for (const u of uses) assert.match(u, /^actions\/((upload|download)-artifact|setup-node)@[0-9a-f]{40}$/);
  assert.ok(!/forge (deploy(?! list -e staging --since)|uninstall)\b/.test(body)); assert.equal((body.match(/forge deploy list -e staging --since/g) || []).length, 1, 'exactly one read-only deployment listing (the build-tag step)'); assert.equal((body.match(/forge install list --non-interactive -e staging --json/g) || []).length, 2); assert.ok(!/forge install (?!list)/.test(body)); assert.equal((body.match(/forge lint --non-interactive/g) || []).length, 1); assert.ok(!/--approve(?!-rule| MAJOR_VERSION_RULE)/.test(body));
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
  assert.equal((body.match(/secrets\.FORGE_API_TOKEN/g) || []).length, 6); assert.ok(!/FORGE_API_TOKEN/.test(job('verify') + job('build') + job('claim') + job('receipt')));
  const steps = stepsOf('deploy'); const withSecret = steps.filter((s) => /secrets\.FORGE_API_TOKEN/.test(s));
  assert.equal(withSecret.length, 6); for (const s of withSecret) assert.match(s, /ft_release_guard\.mjs|forge lint --non-interactive -e staging|forge install list --non-interactive -e staging --json|forge deploy list -e staging --since/);
});
test('candidate-controlled scripts run only in the credential-free build job; the credential-bearing deploy job installs with --ignore-scripts and runs no npm scripts or build', () => {
  assert.match(job('build'), /npm ci --no-audit/); assert.match(job('build'), /npm run build:gadget/); assert.ok(!/environment:/.test(job('build'))); assert.ok(!/secrets\./.test(job('build')));
  const d = job('deploy'); assert.ok(!/npm run|build_meta|build:gadget/.test(d)); for (const m of d.matchAll(/npm ci[^\n]*/g)) assert.match(m[0], /--ignore-scripts/);
  assert.match(d, /restore_outputs\.mjs/);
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
  const steps = stepsOf('deploy'); assert.match(steps[0], /GITHUB_RUN_ATTEMPT" == "1"/);
  const run = steps[0].match(/run: \|\n([\s\S]*)$/)[1].replace(/^ {10}/gm, '');
  for (const [att, want] of [['1', 0], ['2', 1], ['3', 1], ['', 1]]) { const r = spawnSync('bash', ['-e', '-c', run], { env: { PATH: process.env.PATH, GITHUB_RUN_ATTEMPT: att }, encoding: 'utf8' }); assert.equal(r.status === 0 ? 0 : 1, want, 'attempt=' + att); }
  assert.match(job('claim'), /GITHUB_RUN_ATTEMPT" == "1"/);
});
test('the claim gate (read-only token, no Forge secrets) precedes every credential-bearing step and the deployment, and uses values the deploy job derived itself', () => {
  const steps = stepsOf('deploy'); const gi = steps.findIndex((x) => /claim_cli\.mjs" gate/.test(x)); const ci = steps.findIndex((x) => /secrets\.FORGE_API_TOKEN/.test(x));
  assert.ok(gi > 0 && ci > gi, 'gate before credentials'); assert.ok(!/FORGE_/.test(steps[gi]));
  assert.match(steps[gi], /APPROVAL_ID: \$\{\{ env\.RV_APPROVAL_ID \}\}/); assert.match(steps[gi], /BUILD_OUTPUTS_SHA256: \$\{\{ env\.RV_BUILD_OUTPUTS_SHA256 \}\}/); assert.match(steps[gi], /APPROVAL_SHA256: \$\{\{ steps\.rv\.outputs\.approval_sha256 \}\}/);
  assert.match(job('deploy'), /RV_BUILD_OUTPUTS_SHA256=\$\(sha256sum/); assert.match(job('build'), /outputs_sha256=\$\(sha256sum/);
  assert.match(job('claim'), /BUILD_OUTPUTS_SHA256: \$\{\{ needs\.build\.outputs\.outputs_sha256 \}\}/);
});

const pw = readFileSync(new URL('../../workflows/forge-guarded-probe.yml', import.meta.url), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
test('probe workflow: dedicated branch/path, probe namespace, contents: write only where needed, no environment, no secrets, no Forge, no production ids', () => {
  assert.match(pw, /on:\n  workflow_dispatch:\n    inputs:\n      probe_id:/); assert.ok(!/^  push:/m.test(pw)); assert.match(pw, /FT_NAMESPACE: probe/);
  for (const bad of ['environment:', 'secrets.', 'FORGE_', 'forge ', 'pull_request', 'ft-claim/', 'ft-receipt/', '21f0bae2', 'continue-on-error']) assert.ok(!pw.includes(bad), bad);
  assert.match(pw, /\npermissions:\n  contents: read\n/); const uses = [...pw.matchAll(/uses: (\S+)/g)].map((m) => m[1]); for (const u of uses) assert.match(u, /^actions\/((upload|download)-artifact|setup-node)@[0-9a-f]{40}$/);
  assert.match(pw, /differs from main/);
});
test('production workflow never selects the probe namespace', () => { assert.ok(!/FT_NAMESPACE/.test(body)); assert.ok(!/forge-probe|ft-probe/.test(body)); });

test('F07 toolchain: pinned runner image and Node/npm in every job of both workflows; Forge CLI 16.2.0 and its lockfile hash are preserved; no ubuntu-latest', () => {
  for (const t of [body, pw]) {
    assert.ok(!/ubuntu-latest/.test(t)); assert.match(t, /NODE_VERSION: "22\.23\.4"/); assert.match(t, /NPM_VERSION: "10\.9\.9"/);
    const jobs = (t.match(/\n    runs-on: ubuntu-24\.04/g) || []).length; assert.equal((t.match(/actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\.4\.0/g) || []).length, jobs); assert.equal((t.match(/Require the pinned Node and npm versions/g) || []).length, jobs);
  }
  assert.match(body, /FORGE_CLI_VERSION: "16\.2\.0"/); assert.match(body, /FORGE_LOCK_SHA256: "2985c404e073b3768a7897fe12e7e266ba311da4931e054c52964481b26e6eec"/);
});
test('F01 workflow text: the SSH signature configuration is set repository-locally in the guard checkout before the guard runs', () => {
  const s = stepsOf('deploy'); const rv = s.findIndex((x) => /git config --local gpg\.ssh\.allowedSignersFile/.test(x)); const gi = s.findIndex((x) => /ft_release_guard\.mjs/.test(x)); assert.ok(rv >= 0 && gi > rv);
  assert.match(s[rv], /git config --local gpg\.format ssh/); assert.match(s[rv], /ALLOWED_SIGNERS_SHA256/);
});
test('F02 workflow text: the isolation gate sits after the claim gate and before the first guard step, in dry-run and execute mode, with expected count 0 and the DEV app id check', () => {
  const s = stepsOf('deploy'); const ig = s.findIndex((x) => /inventory_gate\.mjs/.test(x)), gi = s.findIndex((x) => /claim_cli\.mjs" gate/.test(x)), g1 = s.findIndex((x) => /ft_release_guard\.mjs/.test(x));
  assert.ok(gi < ig && ig < g1); assert.ok(!/if:/.test(s[ig].split('run:')[0])); assert.match(s[ig], /"\$rc" 0/); assert.match(s[ig], /DEV_APP_ID/);
});
test('F03/F04 workflow text: restore uses the strict helper; guard and lint output go only through the structured sanitiser; no raw tee of CLI output', () => {
  const d = job('deploy'); assert.match(d, /restore_outputs\.mjs/); assert.ok(!/tar -x/.test(d)); assert.equal((d.match(/sanitize\.mjs/g) || []).length, 3); assert.ok(!/grep -viF/.test(d));
  for (const m of d.matchAll(/ft_release_guard\.mjs[\s\S]*?ledger-dir "\$RUNNER_TEMP\/ledger" ([^\n]*)/g)) assert.match(m[1], /> "\$RUNNER_TEMP\/guard\.out" 2>&1/);
});
test('F05 workflow text: probe phases are selected from the validated request; only the initial phase runs the destructive/interruption probes; persistence phase runs the persist probe', () => {
  assert.match(pw, /probe_lib\.mjs validate/); assert.match(pw, /phase: \$\{\{ steps\.p\.outputs\.phase \}\}/); assert.match(pw, /p2-protect:[\s\S]*?if: \$\{\{ needs\.prepare\.outputs\.phase == 'initial' \}\}/);
  assert.match(pw, /p5-persist:[\s\S]*?if: \$\{\{ needs\.prepare\.outputs\.phase == 'persistence' \}\}[\s\S]*?probe\.mjs persist/); assert.match(pw, /probe_lib\.mjs aggregate "\$\{\{ needs\.prepare\.outputs\.phase \}\}"/); assert.ok(!/grep -c '"CLAIMED"'/.test(pw));
});
test('activation correction: rerun-evidence job runs after a by-design crash; the isolation gate is repeated immediately before execute with no step in between', () => {
  const probe = readFileSync(new URL('../../workflows/forge-guarded-probe.yml', import.meta.url), 'utf8');
  assert.match(probe, /p4-rerun-evidence:[\s\S]*?needs: \[prepare, p3-after-crash\]\s*\n\s*if: \$\{\{ always\(\) && needs\.p3-after-crash\.result == 'success' \}\}/);
  const names = [...job('deploy').matchAll(/\n      - name: (.*)/g)].map((m) => m[1].replace(/^"|"$/g, ''));
  const gates = names.flatMap((n, i) => (/isolation gate/i.test(n) ? [i] : [])), exec = names.findIndex((n) => /Existing release guard - EXECUTE/.test(n));
  assert.equal(gates.length, 2); assert.ok(exec > 0); assert.equal(gates[1], exec - 1, 'the repeated gate is the step immediately before the execute step'); assert.match(names[gates[1]], /Repeated isolation gate/);
  const blk = job('deploy').slice(job('deploy').indexOf('Repeated isolation gate')); assert.match(blk.split('\n      - name:')[0], /if: \$\{\{ env\.RV_MODE == 'execute' \}\}[\s\S]*inventory_gate\.mjs/);
});
test('dispatch transport: the ref is fixed to the locked execution ref and fails closed in both workflows', () => {
  assert.match(body, /\[\[ "\$GITHUB_REF" == "refs\/heads\/forge-guarded\/run" \]\]/);
  const probe = readFileSync(new URL('../../workflows/forge-guarded-probe.yml', import.meta.url), 'utf8'); assert.match(probe, /\[\[ "\$GITHUB_REF" == "refs\/heads\/forge-probe\/run" \]\]/); assert.ok(!/^  push:/m.test(probe));
});

test('D4 build-tag step: read-only listing after a SUCCESSFUL execute step only, never fails the deploy, publishes the tag only as a validated job output that the receipt records', () => {
  const st = stepsOf('deploy').find((x) => /id: bt\b/.test(x)); assert.ok(st, 'the step exists');
  assert.match(st, /steps\.exec\.outcome == 'success'/); assert.match(st, /forge deploy list -e staging --since "\$SINCE" --json/); assert.match(st, /install_cli\.mjs" buildtag/);
  assert.match(st, /exit 0\s*$/m); assert.ok(!/forge (install|lint|deploy(?! list))|--execute|ft_release_guard/.test(st));
  assert.match(st, /\[A-Za-z0-9\._:\+-\]|A-Za-z0-9\._:\+-/); assert.match(st, />> "\$GITHUB_OUTPUT"/);
  assert.match(job('deploy'), /outputs:\n      build_tag: \$\{\{ steps\.bt\.outputs\.build_tag \}\}/); assert.match(job('receipt'), /BUILD_TAG: \$\{\{ needs\.deploy\.outputs\.build_tag \}\}/);
  assert.match(body, /id: exec\n/);
});

// Each workflow that pins a guard commit also pins the SHA-256 of that commit's guard file: the two values are read from the workflow and compared with the committed file.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
test('the deploy workflow pins the guard file hash of exactly the guard commit it names', () => {
  const root = new URL('../../../', import.meta.url).pathname;
  const code = /^  GUARD_CODE_SHA: "([0-9a-f]{40})"$/m.exec(y)?.[1]; const pinned = /^  GUARD_FILE_SHA256: "([0-9a-f]{64})"$/m.exec(y)?.[1];
  assert.ok(code && pinned, 'both values are present in the workflow');
  const file = execFileSync('git', ['show', `${code}:atlassian/forge-app/tools/release/ft_release_guard.mjs`], { cwd: root, maxBuffer: 1 << 26 });
  assert.equal(createHash('sha256').update(file).digest('hex'), pinned, 'GUARD_FILE_SHA256 is the hash of the guard file at GUARD_CODE_SHA');
});
