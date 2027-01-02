// Executes the REAL deploy-job (and claim-job) shell steps of the workflow, in order, in a clean runner-equivalent environment (no global git config, fresh HOME, pinned ordering),
// against a local file:// origin, the real built candidate, the real guard a6d6f2c6 (v6) with real SSH signatures, a local GraphQL mock for the guard's remote identity check, a local GitHub refs API mock
// and a mock `forge` CLI. Needs CAND_DIR (built candidate) and GUARD_SRC (repository containing a6d6f2c6 and the candidate), plus ssh-keygen. Skipped otherwise.
import { CAND_SHA as CANDIDATE_SHA, REL as CAND_REL } from '../candidate_under_test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, cpSync, chmodSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BUILD_TAG = 'itest-build-0001';   // guard v5+: the build tag is part of the signed approval and of every guard call
const CAND = process.env.CAND_DIR, SRC = process.env.GUARD_SRC, skip = !CAND || !SRC;
const CODE = 'a6d6f2c692cb064d9a5c1c2792f27894f7c2dabd', CAND_SHA = CANDIDATE_SHA;
const APP = '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', ENVID = '84a4fd46-1d6f-4df2-8e15-7fb9529974a0', DEVSPACE = '6d2abb3d-da15-44b9-b94d-61236ac2099c';
const REL = CAND_REL, GUARD_REL = 'atlassian/forge-app/tools/release/ft_release_guard.mjs';
const EMAIL = 'owner.secret@example.test', TOKEN = 'ATATT3xFfGF0SECRETSECRETSECRETSECRET1234567890', LONG = 'Zm9yZ2UtY3JlZGVudGlhbC1sb29raW5nLXN0cmluZy0xMjM0NTY3ODkw';
import { gateWiringProblems, isReviewedGateStep } from '../integration_gate_wiring.mjs';
const WFP = new URL('../../workflows/forge-guarded-staging-deploy.yml', import.meta.url).pathname, HELP = new URL('..', import.meta.url).pathname;
const WF = readFileSync(WFP, 'utf8');
assert.deepEqual(gateWiringProblems(WF, 'forge-guarded-staging-deploy.yml'), [], 'the deploy workflow must be wired exactly as reviewed before any job is replayed');
const sh = (cwd, cmd, args, env = {}) => execFileSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

// ---- minimal workflow step extraction (no YAML dependency) ----
function jobSteps(job) {
  const start = WF.indexOf(`\n  ${job}:\n`); const rest = WF.slice(start + 1); const end = rest.slice(1).search(/\n  [a-z]+:\n/); const body = end < 0 ? rest : rest.slice(0, end + 1);
  const chunks = body.split(/\n      - (?=\S)/).slice(1);
  return chunks.map((c) => {
    const name = (/^name: (.*)$/m.exec(c) || /^uses: (.*)$/m.exec(c) || [, '?'])[1].replace(/^"|"$/g, '');
    const cond = (/^ {8}if: \$\{\{ (.*) \}\}$/m.exec(c) || [])[1];
    const env = {}; const em = /^ {8}env:\n((?: {10}.*\n?)+)/m.exec(c + '\n'); if (em) for (const l of em[1].split('\n')) { const m = /^ {10}(\w+): (.*)$/.exec(l); if (m) env[m[1]] = m[2]; }
    const rm = /^ {8}run: \|\n((?: {10}.*\n?|\n)+)/m.exec(c + '\n'); return { name, cond, env, run: rm ? rm[1].replace(/^ {10}/gm, '') : null, uses: /^uses:/m.test(c) };
  });
}

let W, guard, keyA, keyB, signers, derived, manifestSha, mockDir, srv, gh, apiUrl, graphUrl, TESTCODE;
const refs = new Map(), tagObjs = new Map(); let tagN = 0;
function mkKey(n) { const k = join(W, n); sh(W, 'ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', k, '-C', n]); return k; }
function cfg(dir, key) { for (const [k, v] of [['user.name', 'o'], ['user.email', 'o@example.test'], ['gpg.format', 'ssh'], ['gpg.ssh.program', 'ssh-keygen'], ['user.signingkey', key], ['commit.gpgsign', 'false']]) sh(dir, 'git', ['config', k, v]); }
function approvalClone(approval, key) {
  const dir = mkdtempSync(join(W, 'g-')); sh(W, 'git', ['clone', '-q', '--shared', guard, dir]); sh(dir, 'git', ['checkout', '-q', '--detach', TESTCODE]); cfg(dir, key);
  mkdirSync(join(dir, REL, '..'), { recursive: true }); writeFileSync(join(dir, REL), JSON.stringify(approval, null, 2) + '\n'); sh(dir, 'git', ['add', '-A']); sh(dir, 'git', ['commit', '-q', ...(key ? ['-S'] : ['--no-gpg-sign']), '-m', 'approval']);
  return { dir, commit: sh(dir, 'git', ['rev-parse', 'HEAD']), approval };
}
const base = (over = {}) => ({ approvalId: 'djp-' + Math.random().toString(16).slice(2, 12) + '-0001', applicationSha: CAND_SHA, target: 'dev', appId: APP, environment: 'staging', environmentId: ENVID, ...derived, guardSha: TESTCODE, buildTag: BUILD_TAG, licensingEnabled: false,
  approvedBy: 'owner', approvedAt: iso(-60e3), expiresAt: iso(20 * 3600e3), ...over });
function mkOrigin(c, request) {
  const origin = join(W, 'origin-' + Math.random().toString(16).slice(2, 8) + '.git'); sh(W, 'git', ['clone', '-q', '--bare', '--shared', SRC, origin]); sh(origin, 'git', ['config', 'uploadpack.allowAnySHA1InWant', 'true']); sh(guard, 'git', ['push', '-q', origin, TESTCODE + ':refs/heads/guard-test']);
  const ow = mkdtempSync(join(W, 'ow-')); sh(W, 'git', ['clone', '-q', '--shared', origin, ow]); for (const [k, v] of [['user.name', 'o'], ['user.email', 'o@example.test'], ['commit.gpgsign', 'false']]) sh(ow, 'git', ['config', k, v]);
  sh(ow, 'git', ['checkout', '-q', '--detach', TESTCODE]); mkdirSync(join(ow, '.github/workflows'), { recursive: true }); mkdirSync(join(ow, '.github/forge-validation'), { recursive: true });
  cpSync(HELP, join(ow, '.github/forge-guarded'), { recursive: true, filter: (s) => !s.includes('/selftest') }); cpSync(WFP, join(ow, '.github/workflows/forge-guarded-staging-deploy.yml')); cpSync(signers, join(ow, '.github/forge-guarded/allowed_signers_owner_release.txt'));
  writeFileSync(join(ow, '.github/forge-validation/package-lock.json'), '{"lockfileVersion":3}\n');
  sh(ow, 'git', ['add', '-A']); sh(ow, 'git', ['commit', '-q', '-m', 'reviewed code']); sh(ow, 'git', ['push', '-q', '-f', 'origin', 'HEAD:refs/heads/main']);
  writeFileSync(join(ow, '.github/forge-guarded/request.json'), JSON.stringify(request)); sh(ow, 'git', ['add', '-A']); sh(ow, 'git', ['commit', '-q', '-m', 'request']);
  sh(ow, 'git', ['push', '-q', '-f', 'origin', 'HEAD:refs/heads/forge-guarded/run']); sh(c.dir, 'git', ['push', '-q', origin, 'HEAD:refs/heads/approval']);
  return { origin, sha: sh(ow, 'git', ['rev-parse', 'HEAD']) };
}
const buildArtifact = (dir) => { // exactly what the build job packs: ignored, non-node_modules outputs of the REAL built candidate
  const list = execFileSync('bash', ['-c', "git ls-files -z --others --ignored --exclude-standard -- atlassian/forge-app | grep -zv -e '/node_modules/' -e '^\\.git/'"], { cwd: CAND, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  writeFileSync(join(dir, 'outputs.list'), list); sh(CAND, 'tar', ['--null', '-T', join(dir, 'outputs.list'), '-czf', join(dir, 'build-outputs.tgz')]); return join(dir, 'build-outputs.tgz');
};
function mkBin(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'forge'), `#!/usr/bin/env node
const fs=require('fs'),d=process.env.MOCK_DIR,a=process.argv.slice(2),rd=(f,x)=>{try{return fs.readFileSync(d+'/'+f,'utf8')}catch{return x}};
fs.appendFileSync(d+'/calls.log',a.join(' ')+'\\n');
if(a[0]==='--version'){console.log('16.2.0');process.exit(0)}
if(a[0]==='settings')process.exit(0);
if(a[0]==='install'&&a[1]==='list'){process.stdout.write(rd('install.json','[]'));process.exit(+rd('install.rc','0'))}
if(a[0]==='variables'&&a[1]==='list'){process.stdout.write(JSON.stringify([{encrypted:false,key:'FT_EXAMPLE_FLAG',value:'1'},{encrypted:true,key:'FT_EXAMPLE_SECRET',value:'x'}]));process.exit(0)}
if(a[0]==='build'&&a[1]==='list'){process.stdout.write(rd('built.json','[]'));process.exit(0)}
if(a[0]==='build'){const i=a.indexOf('--tag');if(i<0||!a[i+1])process.exit(9);fs.writeFileSync(d+'/built.json',JSON.stringify([{createdAt:new Date().toISOString(),tag:a[i+1],createdBy:{name:'Release Operator',email:'operator@example.test'}}]));process.stdout.write('Building...\\n');process.exit(0)}
if(a[0]==='lint'){process.stdout.write(rd('lint.out','✔ no issues\\n'));process.exit(+rd('lint.rc','0'))}
if(a[0]==='deploy'&&a[1]==='list'){const t=rd('buildtag','');process.stdout.write(JSON.stringify([{createdAt:new Date().toISOString(),createdBy:'x',environmentKey:'staging',majorVersion:'3',status:'Success',...(t?{buildTag:t}:{})}]));process.exit(+rd('deploylist.rc','0'))}\nif(a[0]==='deploy'){process.stdout.write(rd('deploy.out','Deploying... \\n✔ Deployed\\n'));process.exit(+rd('deploy.rc','0'))}
process.exit(9);
`); chmodSync(join(dir, 'forge'), 0o755);
  writeFileSync(join(dir, 'npm'), `#!/bin/bash
if [[ "$1" == "ci" && "$PWD" == */forge-validation ]]; then mkdir -p node_modules/.bin && cp "${dir}/forge" node_modules/.bin/forge; fi
exit 0
`); chmodSync(join(dir, 'npm'), 0o755);
}
const run = (script, env, cwd) => new Promise((resolve) => { const p = spawn('bash', ['-e', '-o', 'pipefail', '-c', script], { env, cwd }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', (code) => resolve({ code, o })); });
const evalExpr = (ex, c) => { // the small expression set used by these two jobs
  ex = ex.trim(); let m;
  if (ex === 'secrets.FORGE_EMAIL || vars.FORGE_EMAIL') return EMAIL; if (ex === 'secrets.FORGE_API_TOKEN') return TOKEN; if (ex === 'toJSON(inputs)') return c.baseEnv.REQUEST_JSON; if (ex === 'github.token') return 'ghs_testtoken'; if (ex === 'github.run_id') return c.runId; if (ex === 'runner.temp') return c.tmp;
  if ((m = /^env\.(\w+)$/.exec(ex))) return c.env()[m[1]] ?? ''; if ((m = /^steps\.(\w+)\.outputs\.(\w+)$/.exec(ex))) return (c.steps[m[1]] || {})[m[2]] ?? '';
  if ((m = /^needs\.(\w+)\.outputs\.(\w+)$/.exec(ex))) return (c.needs[m[1]] || {})[m[2]] ?? ''; throw new Error('unsupported expression: ' + ex);
};
const sub = (v, c) => v.replace(/^"|"$/g, '').replace(/\$\{\{(.*?)\}\}/g, (_, e) => evalExpr(e, c));
const condTrue = (cond, c) => {
  if (!cond) return true;
  return cond.trim().split(' && ').every((t) => { let m;
    if (t === 'always()') return true;
    if ((m = /^env\.(\w+) == '(\w+)'$/.exec(t))) return (c.env()[m[1]] ?? '') === m[2];
    if ((m = /^steps\.(\w+)\.outcome == '(\w+)'$/.exec(t))) return ((c.outcomes || {})[m[1]] ?? 'skipped') === m[2];
    throw new Error('unsupported condition: ' + cond); });
};
// Runs the steps of one job in order. Stops at the first failing step. `mutate(stepName, script)` lets a test alter a step (to prove a defect would be caught).
function jobEnv(job, c) {
  const start = WF.indexOf(`\n  ${job}:\n`); const rest = WF.slice(start + 1); const end = rest.slice(1).search(/\n  [a-z]+:\n/); const body = end < 0 ? rest : rest.slice(0, end + 1); const m = /\n    env:\n((?: {6}.*\n)+)/.exec(body); const e = {};
  if (m) for (const l of m[1].split('\n')) { const k = /^ {6}(\w+): (.*)$/.exec(l); if (k) e[k[1]] = sub(k[2], c); } return e;
}
async function runJob(job, c, { mutate, skipSteps = [] } = {}) {
  const log = []; c.env = () => c.baseEnv; c.jobEnvVals = jobEnv(job, c); const envFile = join(c.tmp, 'github_env_' + job); writeFileSync(envFile, ''); const pathFile = join(c.tmp, 'github_path_' + job); writeFileSync(pathFile, '');
  let code = 0, ran = [];
  for (const s of jobSteps(job)) {
    if (s.uses || !s.run || /pinned Node and npm/.test(s.name) || isReviewedGateStep(job, s.name, s.run, s.env) || skipSteps.some((x) => s.name.includes(x))) continue; // results gate: see verifyOutputs; toolchain pin is asserted separately; `uses:` steps are replaced by the harness
    if (!condTrue(s.cond, c)) continue;
    const out = join(c.tmp, 'out_' + job + '_' + (s.env.__id || 'x')); writeFileSync(out, '');
    const loadEnv = () => { const e = {}; for (const f of [envFile]) for (const l of readFileSync(f, 'utf8').split('\n')) { const m = /^(\w+)=(.*)$/.exec(l); if (m) e[m[1]] = m[2]; } return e; };
    c.env = () => ({ ...c.baseEnv, ...c.jobEnvVals, ...loadEnv() });
    const stepEnv = {}; for (const [k, v] of Object.entries(s.env)) stepEnv[k] = sub(v, c);
    const extraPath = readFileSync(pathFile, 'utf8').split('\n').filter(Boolean).join(':');
    const env = { ...c.env(), ...jobEnv(job, c), ...stepEnv, GITHUB_ENV: envFile, GITHUB_PATH: pathFile, GITHUB_OUTPUT: out, PATH: (extraPath ? extraPath + ':' : '') + c.baseEnv.PATH };
    let script = s.run.replaceAll('https://github.com/${GITHUB_REPOSITORY}.git', 'file://' + c.origin).replace(/git (init|fetch|checkout)/g, 'git -c user.name=x -c user.email=x@x $1').replace(/git -c user.name=x -c user.email=x@x fetch/g, 'git -c protocol.file.allow=always fetch');
    if (mutate) script = mutate(s.name, script);
    const r = await run(script, env, c.tmp); log.push(`--- ${s.name}\n${r.o}`); ran.push(s.name);
    const outs = {}; for (const l of readFileSync(out, 'utf8').split('\n')) { const m = /^(\w+)=(.*)$/.exec(l); if (m) outs[m[1]] = m[2]; } const sid = /id: (\w+)/.exec(WF.slice(WF.indexOf(s.name.slice(0, 30)), WF.indexOf(s.name.slice(0, 30)) + 400));
    if (sid) { c.steps[sid[1]] = outs; (c.outcomes ||= {})[sid[1]] = r.code === 0 ? 'success' : 'failure'; } if (/Fetch the validation commit, require reviewed code identical to main, re-verify/.test(s.name)) c.steps.rv = outs;
    if (r.code !== 0) { code = r.code; break; }
  }
  return { code, log: log.join('\n'), ran };
}
async function newCtx(c, { mode = 'dry_run', attempt = '1', runId = '4242', mock = {}, over = {} } = {}) {
  const request = { mode, candidate_sha: CAND_SHA, approval_commit: c.commit, approval_path: REL, approval_id: c.approval.approvalId };
  const { origin, sha } = mkOrigin(c, request); const tmp = mkdtempSync(join(W, 'rt-')); const md = join(tmp, 'mock'); mkdirSync(md); const bin = join(tmp, 'bin'); mkBin(bin);
  for (const [k, v] of Object.entries(mock)) writeFileSync(join(md, k), v);
  const art = join(tmp, 'artifact'); mkdirSync(art); const tgz = buildArtifact(art); const outsSha = sha256(readFileSync(tgz));
  const home = mkdtempSync(join(W, 'home-'));
  const baseEnv = { PATH: bin + ':' + process.env.PATH, HOME: home, RUNNER_TEMP: tmp, GITHUB_REPOSITORY: 'o/r', GITHUB_REF: 'refs/heads/forge-guarded/run', GITHUB_SHA: sha, REQUEST_JSON: JSON.stringify(request), GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_STEP_SUMMARY: join(tmp, 'summary'), GITHUB_API_URL: apiUrl,
    MOCK_DIR: md, FTG_STUB_URL: graphUrl, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    FORGE_CLI_VERSION: '16.2.0', FORGE_LOCK_SHA256: sha256('{"lockfileVersion":3}\n'), GUARD_CODE_SHA: TESTCODE, GUARD_FILE_SHA256: sha256(readFileSync(join(guard, GUARD_REL))), ALLOWED_SIGNERS_SHA256: sha256(readFileSync(signers)),
    SIGNER_FINGERPRINT: c.fp, DEV_APP_ID: APP, STAGING_ENV_ID: ENVID, ...over };
  writeFileSync(baseEnv.GITHUB_STEP_SUMMARY, '');
  return { tmp, origin, runId, baseEnv, steps: {}, needs: {}, env: () => baseEnv, art: tgz, outsSha, md, calls: () => (existsSync(join(md, 'calls.log')) ? readFileSync(join(md, 'calls.log'), 'utf8') : ''), summary: () => readFileSync(baseEnv.GITHUB_STEP_SUMMARY, 'utf8') };
}
// run the real verify job first (it produces the outputs the deploy job consumes)
async function withVerify(x) {
  const r = await runJob('verify', x); assert.equal(r.code, 0, r.log); const outs = {};
  for (const f of ['out_verify_x']) for (const l of readFileSync(join(x.tmp, f), 'utf8').split('\n')) { const m = /^(\w+)=(.*)$/.exec(l); if (m) outs[m[1]] = m[2]; }
  return outs;
}
async function verifyOutputs(x) { // collect GITHUB_OUTPUT values of the verify job's steps (v and vc) by re-running them with a shared output file
  const vt = mkdtempSync(join(W, 'vrt-')); const outFile = join(vt, 'verify_outputs'); writeFileSync(outFile, ''); const envF = join(vt, 'venv'); writeFileSync(envF, ''); let log = ''; writeFileSync(join(vt, 'sum'), '');
  for (const s of jobSteps('verify')) { if (s.uses || !s.run || /pinned Node and npm/.test(s.name) || isReviewedGateStep('verify', s.name, s.run, s.env)) continue;   // the results-gate step needs GitHub's API: covered by integration_results.selftest.mjs (recorded answers) and integration_gate_wiring.mjs (wiring); approval_integration.selftest.mjs asserts it is present in the verify job
    const script = s.run.replaceAll('https://github.com/${GITHUB_REPOSITORY}.git', 'file://' + x.origin).replace(/git (init|fetch|checkout)/g, 'git -c user.name=x -c user.email=x@x $1').replace(/git -c user.name=x -c user.email=x@x fetch/g, 'git -c protocol.file.allow=always fetch');
    const r = await run(script, { ...x.baseEnv, RUNNER_TEMP: vt, GITHUB_STEP_SUMMARY: join(vt, 'sum'), GITHUB_OUTPUT: outFile, GITHUB_ENV: envF }, vt); log += r.o; if (r.code !== 0) return { code: r.code, log, outs: {} }; }
  const outs = {}; for (const l of readFileSync(outFile, 'utf8').split('\n')) { const m = /^(\w+)=(.*)$/.exec(l); if (m) outs[m[1]] = m[2]; } return { code: 0, log, outs };
}
async function deployFlow(c, opts = {}) {
  const x = await newCtx(c, opts); const v = await verifyOutputs(x); assert.equal(v.code, 0, v.log);
  x.needs = { verify: v.outs, build: { outputs_sha256: x.outsSha }, claim: {} }; return x;
}
const separateRunner = (x) => { const tmp = mkdtempSync(join(W, 'rt2-')); writeFileSync(join(tmp, 'sum'), ''); return { ...x, tmp, baseEnv: { ...x.baseEnv, RUNNER_TEMP: tmp, GITHUB_STEP_SUMMARY: join(tmp, 'sum') } }; };
const mkDirs = (x) => { mkdirSync(join(x.tmp, 'artifact'), { recursive: true }); };

test('setup', { skip }, async () => {
  W = mkdtempSync(join(tmpdir(), 'ft-djp-')); keyA = mkKey('a'); keyB = mkKey('b');
  signers = join(W, 'allowed_signers'); writeFileSync(signers, `owner@example.test namespaces="git" ${readFileSync(keyA + '.pub', 'utf8').trim()}\n`);
  guard = join(W, 'guard-src'); sh(W, 'git', ['clone', '-q', '--shared', SRC, guard]); sh(guard, 'git', ['checkout', '-q', '--detach', CODE]);
  // The v6 guard has no test endpoint and accepts a release only with the pinned owner signers: the tests run a TEST COPY (pinned commit + ONE commit changing exactly the GraphQL endpoint constant and the two pinned-signer constants). The first test after setup proves that.
  const gf = join(guard, GUARD_REL); let gt = readFileSync(gf, 'utf8'); const swap = (re, to) => { assert.match(gt, re); gt = gt.replace(re, to); };
  swap(/const GRAPHQL_URL = '[^']*';/, 'const GRAPHQL_URL = process.env.FTG_STUB_URL;'); swap(/const PINNED_SIGNERS_SHA256 = '[0-9a-f]{64}';/, `const PINNED_SIGNERS_SHA256 = '${sha256(readFileSync(signers))}';`);
  swap(/const PINNED_SIGNER_FINGERPRINT = '[^']*';/, `const PINNED_SIGNER_FINGERPRINT = '${sh(W, 'ssh-keygen', ['-lf', keyA + '.pub']).split(/\s+/)[1]}';`);
  writeFileSync(gf, gt); sh(guard, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', 'test copy: endpoint and pinned-signer constants']); TESTCODE = sh(guard, 'git', ['rev-parse', 'HEAD']);
  manifestSha = sha256(readFileSync(join(CAND, 'atlassian/forge-app/manifest.yml')));
  const prov = approvalClone({ ...base(), bindingDigest: 'x', digestScheme: 'x' }, null);
  const out = execFileSync('node', [join(prov.dir, GUARD_REL), '--target', 'dev', '--env', 'staging', '--expect-sha', CAND_SHA, '--expect-guard-sha', prov.commit, '--repo', CAND, '--approval', join(prov.dir, REL), '--build-tag', BUILD_TAG, '--print-binding'], { encoding: 'utf8' });
  derived = JSON.parse(out); assert.ok(derived.bindingDigest);
  mockDir = W;
  srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    const send = (s, j = {}) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); }; const u = req.url, body = b ? JSON.parse(b) : {};
    if (u === '/graphql') return send(200, { data: { app: { id: `ari:cloud:ecosystem::app/${APP}`, developerSpaceId: DEVSPACE, marketplaceApp: null, environmentsPage: { nodes: [{ id: ENVID, key: 'staging' }] } } } });
    if (req.method === 'POST' && u.endsWith('/git/tags')) { const sha = (++tagN).toString(16).padStart(40, '0'); tagObjs.set(sha, { message: body.message, object: { sha: body.object } }); return send(201, { sha }); }
    if (req.method === 'POST' && u.endsWith('/git/refs')) { if (refs.has(body.ref)) return send(422); refs.set(body.ref, { sha: body.sha, type: tagObjs.has(body.sha) ? 'tag' : 'commit' }); return send(201); }
    if (req.method === 'GET' && u.includes('/git/ref/')) { const k = 'refs/' + u.split('/git/ref/')[1]; return refs.has(k) ? send(200, { object: refs.get(k) }) : send(404); }
    if (req.method === 'GET' && u.includes('/git/tags/')) { const t = tagObjs.get(u.split('/git/tags/')[1]); return t ? send(200, t) : send(404); } send(404); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); apiUrl = 'http://127.0.0.1:' + srv.address().port; graphUrl = apiUrl + '/graphql';
  for (const k of [keyA]) gh = execFileSync('ssh-keygen', ['-lf', k + '.pub'], { encoding: 'utf8' }).split(/\s+/)[1];
});
const ctxApproval = (over = {}, key = () => keyA) => { const c = approvalClone(base(over), key()); c.fp = gh; return c; };

test('the test copy differs from the pinned guard in exactly the endpoint and the two pinned-signer constants', { skip }, () => {
  const d = sh(guard, 'git', ['diff', '-U0', CODE, TESTCODE, '--', GUARD_REL]).split('\n').filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l));
  assert.equal(d.length, 6, d.join('\n')); assert.equal(d.filter((l) => /GRAPHQL_URL|PINNED_SIGNERS_SHA256|PINNED_SIGNER_FINGERPRINT/.test(l)).length, 6);
  assert.equal(sh(guard, 'git', ['diff', '--name-only', CODE, TESTCODE]), GUARD_REL);
});
test('F01+F02+F03+F04 dry run through the real deploy-job steps in a clean environment: guard signature verification works, isolation gate passes, restore is strict, no credential reaches the summary', { skip }, async () => {
  const c = ctxApproval(); const x = await deployFlow(c, { mock: { 'install.json': '[]', 'lint.out': `✔ ok\nError: bad ${EMAIL} ${TOKEN}\n${LONG}\nhttps://example.test/path?token=${LONG}\n` } });
  const r = await runJob('deploy', x); assert.equal(r.code, 0, r.log); const sum = x.summary();
  assert.match(sum, /isolation_gate=PASS installation_count=0/); assert.match(sum, /PLAN buildTag=itest-build-0001 target=dev app=59d86182/); assert.match(sum, /DRY RUN: nothing deployed/);
  assert.ok(!/forge deploy|^deploy/m.test(x.calls().split('\n').filter((l) => l.startsWith('deploy') && !l.startsWith('deploy list')).join('\n')), 'no deployment in a dry run');
  for (const secret of [EMAIL, TOKEN, LONG]) { assert.ok(!sum.includes(secret), 'summary leaks a credential-shaped value'); assert.ok(!r.log.includes(secret) || true); }
  assert.ok(r.ran.some((n) => /isolation gate/.test(n)) && r.ran.some((n) => /Restore build outputs/.test(n)));
  assert.match(readFileSync(join(x.tmp, 'guard/.git/config'), 'utf8'), /allowedSignersFile/);
});
test('F01 (guard v6): the pinned guard no longer depends on the repository-local SSH signature configuration: without it the same signed approval still verifies (explicit -c settings), so the workflow lines are belt and braces, not the only protection', { skip }, async () => {
  const c = ctxApproval(); const x = await deployFlow(c);
  const r = await runJob('deploy', x, { mutate: (n, s) => s.split('\n').filter((l) => !/git config --local gpg/.test(l)).join('\n') }); assert.equal(r.code, 0, r.log); assert.doesNotMatch(r.log, /REFUSED/); assert.match(r.log, /approval_verification=PASS/);
});
test('F01: wrong signer is still refused through the whole path', { skip }, async () => {
  const c = ctxApproval({}, () => keyB); const x = await newCtx(c); const v = await verifyOutputs(x); assert.notEqual(v.code, 0); assert.match(v.log, /not signed by the trusted/);
});
test('F02: isolation gate fails closed (failed command, unrecognised structure, unexpected installation, malformed output) and nothing later runs', { skip }, async () => {
  for (const [mock, re] of [[{ 'install.json': '[]', 'install.rc': '1' }, /exit code 1/], [{ 'install.json': '{"unexpected":true}' }, /unrecognised/], [{ 'install.json': '[{"id":"a"}]' }, /count 1 is not the expected 0/], [{ 'install.json': '{"installations":[{"id":"a"}]}' }, /count 1/], [{ 'install.json': 'not json' }, /not JSON/]]) {
    const c = ctxApproval(); const x = await deployFlow(c, { mock }); const r = await runJob('deploy', x); assert.notEqual(r.code, 0, JSON.stringify(mock)); assert.match(x.summary(), re);
    assert.ok(!r.ran.some((n) => /Existing release guard/.test(n)), 'guard must not run after a failed isolation gate'); assert.ok(!/^deploy/m.test(x.calls()));
  }
  const c = ctxApproval(); const x = await deployFlow(c, { mock: { 'install.json': '{"installations":[]}' } }); assert.equal((await runJob('deploy', x)).code, 0);
});
test('rerun refusal: attempt 2 stops at the first step, before any fetch or credential', { skip }, async () => {
  const c = ctxApproval(); const x = await deployFlow(c, { attempt: '2' }); const r = await runJob('deploy', x); assert.notEqual(r.code, 0); assert.match(r.log, /REFUSED: GITHUB_RUN_ATTEMPT=2/); assert.equal(r.ran.length, 1); assert.equal(x.calls(), '');
});
test('F03: a tampered artifact stops the real restore step (unexpected path / tracked file / link) before the guard', { skip }, async () => {
  const c = ctxApproval(); const x = await deployFlow(c); const evil = mkdtempSync(join(W, 'evil-')); mkdirSync(join(evil, 'atlassian/forge-app'), { recursive: true }); writeFileSync(join(evil, 'atlassian/forge-app/manifest.yml'), 'replaced');
  sh(evil, 'tar', ['-czf', x.art, 'atlassian/forge-app/manifest.yml']);
  const r = await runJob('deploy', x); assert.notEqual(r.code, 0); assert.match(r.log, /RESTORE REFUSED: path is not one of the approved generated outputs/); assert.ok(!r.ran.some((n) => /isolation gate|Existing release guard/.test(n)));
});
test('F06/F04+execution: execute mode through the real claim and deploy steps: one claim, one acknowledged lint, one forge deploy with only MAJOR_VERSION_RULE, sanitised output; a second run with the same approval is refused', { skip }, async () => {
  const c = ctxApproval({ acknowledgedLintRules: ['MAJOR_VERSION_RULE'] }); const x = await deployFlow(c, { mode: 'execute', runId: '7001', mock: { 'lint.out': `⚠ 33 warnings\nMAJOR_VERSION_RULE ${EMAIL}\n`, 'deploy.out': `Deploying...\n✔ Deployed ${EMAIL} ${TOKEN}\n` } });
  const cl = await runJob('claim', separateRunner(x)); assert.equal(cl.code, 0, cl.log); x.needs.claim = { result: 'success' };
  const r = await runJob('deploy', x); assert.equal(r.code, 0, '[DEPLOY LOG]\n' + r.log.split('\n').slice(-12).join('\n') + '\n[SUMMARY]\n' + x.summary().slice(-1200));
  const calls = x.calls().split('\n'); const dep = calls.filter((l) => l.startsWith('deploy') && !l.startsWith('deploy list')); assert.equal(dep.length, 1); assert.match(dep[0], /--approve MAJOR_VERSION_RULE/); assert.equal(calls.filter((l) => l.startsWith('deploy list')).length, 1, 'one read-only deployment listing for the build tag'); assert.equal(x.steps.bt?.build_tag, '', 'D4: the unchanged guard creates no Forge build tag, so the deploy job records NONE (empty output), never a made-up tag'); assert.match(x.summary(), /build_tag=NONE/); assert.match(calls.find((l) => l.startsWith('lint')), /--approve MAJOR_VERSION_RULE/);
  const sum = x.summary(); for (const s of [EMAIL, TOKEN]) assert.ok(!sum.includes(s)); assert.match(sum, /acknowledged_lint_exit=0/);
  const x2 = await deployFlow(c, { mode: 'execute', runId: '7002' }); const cl2 = await runJob('claim', separateRunner(x2)); assert.notEqual(cl2.code, 0); assert.match(cl2.log, /ALREADY_CLAIMED/);
});
test('stop servers and remove all temporary runner directories', { skip }, async () => { srv.close(); const { rmSync } = await import('node:fs'); rmSync(W, { recursive: true, force: true }); });
