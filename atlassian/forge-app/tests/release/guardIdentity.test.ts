// @ts-nocheck
// Guard identity: the PRODUCTION checker (tools/release/guard_identity.mjs) reads every place that names the release guard (binding, deploy + install + cli-compat + integration workflows,
// install_lib.mjs, OWNER_SETUP.md, the install header) and requires ONE full 40-hex commit and ONE full 64-hex file hash everywhere. Negative tests change one place in a COPY of the real text and
// call the same production checker. No short prefix is ever compared; a second, different value anywhere fails.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
// @ts-ignore
import { checkGuardIdentity, PLACES } from '../../tools/release/guard_identity.mjs';

const APP = join(__dirname, '..', '..'), ROOT = join(APP, '..', '..');
const real = () => Object.fromEntries(Object.values(PLACES).map((p) => [p, readFileSync(join(ROOT, p), 'utf8')]));
const SHA = real()[PLACES.binding].match(/^export const GUARD_SHA = '([0-9a-f]{40})';$/m)[1];
const FILE_HASH = real()[PLACES.deploy].match(/^  GUARD_FILE_SHA256: "([0-9a-f]{64})"$/m)[1];
const alter = (h) => h.replace(/.$/, h.endsWith('0') ? '1' : '0');
const withEdit = (path, fn) => { const f = real(); f[path] = fn(f[path]); return f; };

describe('guard identity: one full commit and one full file hash everywhere (production checker)', () => {
  it('the repository as committed passes: every place carries the same full guard commit and file hash', () => { expect(checkGuardIdentity(real())).toEqual([]); });
  it('the checker covers every place: binding, deploy, install, cli-compat, integration, install_lib, OWNER_SETUP', () => { expect(Object.keys(PLACES).sort()).toEqual(['binding', 'cliCompat', 'deploy', 'install', 'installLib', 'integration', 'owner']); });
  for (const [key, path] of Object.entries(PLACES)) {
    if (key === 'binding') continue;
    it(`NEGATIVE ${key}: changing the guard commit in ${path} (in a copy) fails the production checker`, () => {
      const why = checkGuardIdentity(withEdit(path, (t) => t.split(SHA).join(alter(SHA))));
      expect(why.length, key).toBeGreaterThan(0);
    });
    it(`NEGATIVE ${key}: a 8-character prefix instead of the full commit in ${path} fails`, () => {
      const why = checkGuardIdentity(withEdit(path, (t) => t.split(SHA).join(SHA.slice(0, 8))));
      expect(why.length, key).toBeGreaterThan(0);
    });
  }
  it('NEGATIVE: a changed GUARD_FILE_SHA256 in each workflow / OWNER_SETUP (in a copy) fails', () => {
    for (const k of ['deploy', 'install', 'cliCompat', 'owner']) expect(checkGuardIdentity(withEdit(PLACES[k], (t) => t.split(FILE_HASH).join(alter(FILE_HASH)))).length, k).toBeGreaterThan(0);
  });
  it('NEGATIVE: a SECOND guard hash beside the right one fails (no "accept both")', () => {
    const other = 'e'.repeat(64);
    for (const k of ['deploy', 'install', 'cliCompat']) expect(checkGuardIdentity(withEdit(PLACES[k], (t) => t + `\n  GUARD_FILE_SHA256: "${other}"\n`)).join(' | '), k).toMatch(/GUARD_FILE_SHA256 has/);
  });
  it('NEGATIVE: a SECOND guard commit beside the right one fails (workflow env, install_lib, binding)', () => {
    const other = 'f'.repeat(40);
    for (const k of ['deploy', 'install', 'cliCompat', 'integration']) expect(checkGuardIdentity(withEdit(PLACES[k], (t) => t + `\n  GUARD_CODE_SHA: ${other}\n`)).join(' | '), k).toMatch(/guard commit field/);
    expect(checkGuardIdentity(withEdit(PLACES.installLib, (t) => t + `\nconst x = { guardSha: '${other}' };\n`)).join(' | ')).toMatch(/guard commit field/);
    expect(checkGuardIdentity(withEdit(PLACES.owner, (t) => t + `\nrelease guard commit ${other}\n`)).join(' | ')).toMatch(/different guard commit/);
  });
  it('NEGATIVE: the six ways of putting a second value BESIDE the right one are all refused by the production checker (alternative commit, second hash, "may also be", a second constant, the same in the header)', () => {
    const o40 = 'e'.repeat(40), o64 = 'd'.repeat(64);
    const cases: Array<[string, string, (t: string) => string]> = [
      ['OWNER_SETUP "<commit> or <other>"', PLACES.owner, (t) => t.replace(SHA, `${SHA} or ${o40}`)],
      ['install header "<commit> or <other>"', PLACES.install, (t) => t.replace(SHA, `${SHA} or ${o40}`)],
      ['a second file hash', PLACES.deploy, (t) => t + `\n# alternative file hash ${o64}\n`],
      ['"guard commit may also be ..."', PLACES.owner, (t) => t + `\nThe guard commit may also be ${o40}.\n`],
      ['a second constant in install_lib', PLACES.installLib, (t) => t + `\nconst ALT_CONSTANT = '${o40}';\n`],
      ['a short form of another commit beside the words guard commit', PLACES.owner, (t) => t + `\nguard commit b0b0b0b0b0 is also accepted\n`],
    ];
    for (const [name, path, fn] of cases) expect(checkGuardIdentity(withEdit(path, fn)).join(' | '), name).toMatch(/second hex value|short hex value|different guard|guard commit field|GUARD_FILE_SHA256/);
  });
  it('the named pinned inputs and action pins stay accepted; the historical candidate only in the integration workflow', () => {
    expect(checkGuardIdentity(real())).toEqual([]);
    const hist = '89d1026a69f7f82c545f55cb76c55cbfa4a20b01';
    expect(checkGuardIdentity(withEdit(PLACES.deploy, (t) => t + `\n# ${hist}\n`)).join(' | ')).toMatch(/second hex value/);
  });
  it('NEGATIVE: the full superseded guard commits (v5 7ad87b9d…, b13b39af…, ee1ffd4e…) are refused wherever they appear', () => {
    for (const old of ['7ad87b9df9118551a6bb75b093c9d5656487aaf8', 'b13b39af71c051d574c7af86b6f1cc4103062293', 'ee1ffd4e' + '1'.repeat(32)])
      for (const k of ['deploy', 'install', 'owner', 'installLib', 'cliCompat']) expect(checkGuardIdentity(withEdit(PLACES[k], (t) => t + `\n${old}\n`)).join(' | '), `${k} ${old.slice(0, 8)}`).toMatch(/superseded/);
  });
  it('NEGATIVE: the install header must name the full commit and hash (removing either from the header, in a copy, fails)', () => {
    const f1 = withEdit(PLACES.install, (t) => { const i = t.indexOf('name:'); return t.slice(0, i).split(SHA).join('') + t.slice(i); }); expect(checkGuardIdentity(f1).join(' | ')).toMatch(/header/);
    const f2 = withEdit(PLACES.install, (t) => { const i = t.indexOf('name:'); return t.slice(0, i).split(FILE_HASH).join('') + t.slice(i); }); expect(checkGuardIdentity(f2).join(' | ')).toMatch(/header/);
  });
  it('NEGATIVE: a binding GUARD_SHA that is a prefix or not 40-hex fails', () => {
    expect(checkGuardIdentity(withEdit(PLACES.binding, (t) => t.replace(SHA, SHA.slice(0, 8)))).join(' | ')).toMatch(/GUARD_SHA is not exactly one full/);
  });
  const guardBytes = () => {
    const gf = process.env.FT_GUARD_FILE;
    if (gf && existsSync(gf)) return readFileSync(gf);
    // no skip: without FT_GUARD_FILE the file is read from the guard commit in the local history; a checkout that has neither FAILS here
    return execFileSync('git', ['show', `${SHA}:atlassian/forge-app/tools/release/ft_release_guard.mjs`], { cwd: ROOT, maxBuffer: 1 << 24 });
  };
  it('CI provides the guard file (FT_GUARD_FILE must be set so the drift and bind comparisons run instead of being skipped)', () => { if (process.env.CI) { expect(process.env.FT_GUARD_FILE, 'FT_GUARD_FILE must be set in CI').toBeTruthy(); expect(existsSync(process.env.FT_GUARD_FILE)).toBe(true); } });
  it('the pinned file hash is the SHA-256 of the guard file at the pinned guard commit', () => {
    expect(createHash('sha256').update(guardBytes()).digest('hex')).toBe(FILE_HASH);
  });
});

// ---- shared guard setup precedes every test entry point (direct and indirect) in every workflow job ----
// @ts-ignore
import { checkGuardSetupOrder, deriveEntryPoints, isEntryRun } from '../../tools/release/guard_setup_order.mjs';
import { readdirSync } from 'node:fs';
describe('shared guard setup runs before every test entry point', () => {
  const dir = join(ROOT, '.github', 'workflows');
  const ENTRY = deriveEntryPoints(ROOT);
  const check = (w: Record<string, string>, e: any = ENTRY) => checkGuardSetupOrder(w, e);
  const wf = () => Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.yml')).map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
  it('every job that can start the suite (npm test, vitest, prove_clean_install.sh, the readiness audit) has the guard-file step first, unconditionally', () => { expect(check(wf())).toEqual([]); });
  it('the four workflows that run the suite use the shared action (ci-core, marketplace-readiness, forge-app-repro-proof, release-manual)', () => {
    for (const f of ['ci-core.yml', 'marketplace-readiness.yml', 'forge-app-repro-proof.yml', 'release-manual.yml']) expect(wf()[f], f).toContain('uses: ./.github/actions/guard-file');
  });
  it('the entry points are DERIVED from the scripts and include every indirect route named by the review (npm scripts and shell scripts, any depth)', () => {
    for (const n of ['test', 'test:ci', 'verify:backbone:l0', 'predeploy:prod']) expect(ENTRY.npmScripts.has(n), `npm script ${n}`).toBe(true);
    const has = (b: string) => [...ENTRY.shellScripts].some((x: string) => x.endsWith(b));
    for (const b of ['tools/prove_clean_install.sh', 'tools/audit/v3_1/run_stability_5x.sh', 'tools/audit/v3_1/run_f100_hostile_audit_v3_1.sh', 'tools/production/verify_tests_clean.sh', 'tools/proof_backbone_l0.sh', 'tools/marketplace/readiness/run_marketplace_readiness_audit.sh', 'tools/marketplace/readiness/lib/10_check_build_and_tests.sh']) expect(has(b), b).toBe(true);
  });
  it('every workflow step form that starts the suite is an entry point: npm test with flags / --prefix / --silent, npm run <derived script>, a derived shell script, vitest', () => {
    for (const run of ['npm test', 'npm run test', 'npm run --silent test', 'npm run -s test', 'npm --prefix atlassian/forge-app test', 'npm --prefix atlassian/forge-app run test:ci', 'npm run verify:backbone:l0', 'npm run predeploy:prod', 'bash tools/audit/v3_1/run_stability_5x.sh', 'bash tools/production/verify_tests_clean.sh', 'npx vitest run', 'vitest']) expect(isEntryRun(run, ENTRY), run).toBe(true);
    for (const run of ['npm ci', 'npm run build:gadget', 'node tools/build_meta.mjs', '# npm test']) expect(isEntryRun(run, ENTRY), run).toBe(false);
  });
  it('NEGATIVE: a NEW script that starts the suite (also through another script) is an entry point the moment it exists, and a workflow that runs it without the guard step is red', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const t = mkdtempSync(join(tmpdir(), 'ft-entry-')); mkdirSync(join(t, 'app/tools'), { recursive: true });
    writeFileSync(join(t, 'app/package.json'), JSON.stringify({ scripts: { test: 'vitest run', 'newgate': 'bash tools/new_runner.sh', 'outer': 'npm run newgate' } }));
    writeFileSync(join(t, 'app/tools/new_runner.sh'), '#!/bin/bash\nnpm --prefix app run --silent test\n'); writeFileSync(join(t, 'app/tools/wrapper.sh'), '#!/bin/bash\nbash app/tools/new_runner.sh\n');
    const e = deriveEntryPoints(t); expect([...e.npmScripts].sort()).toEqual(['newgate', 'outer', 'test']); expect([...e.shellScripts].sort()).toEqual(['app/tools/new_runner.sh', 'app/tools/wrapper.sh']);
    const w = (cmd: string, guard: boolean) => ({ 'x.yml': `on: push\njobs:\n  j:\n    runs-on: x\n    steps:\n${guard ? '      - uses: ./.github/actions/guard-file\n' : ''}      - run: ${cmd}\n` });
    for (const cmd of ['npm run outer', 'bash app/tools/wrapper.sh', 'bash app/tools/new_runner.sh']) { expect(check(w(cmd, false), e).join('\n'), cmd).toContain('not preceded by the guard-file step'); expect(check(w(cmd, true), e), cmd).toEqual([]); }
  });
  it('JavaScript entry points are derived too: the two release checkers, `npm run release:consistency`, and both path forms of vitest', () => {
    const has = (b: string) => [...ENTRY.shellScripts].some((x: string) => x.endsWith(b));
    for (const b of ['tools/release/prefreeze_check.mjs', 'tools/release/release_consistency_check.mjs']) expect(has(b), b).toBe(true);
    expect(ENTRY.npmScripts.has('release:consistency')).toBe(true);
    for (const run of ['node tools/release/prefreeze_check.mjs', 'node atlassian/forge-app/tools/release/release_consistency_check.mjs', 'npm run release:consistency', 'npm --prefix atlassian/forge-app run release:consistency', './node_modules/.bin/vitest run', 'node_modules/.bin/vitest', 'node node_modules/vitest/vitest.mjs run', 'node ./node_modules/vitest/vitest.mjs run tests/ci']) expect(isEntryRun(run, ENTRY), run).toBe(true);
    for (const run of ['node tools/gen_build_artifacts.mjs', 'node tools/release/guard_setup_order.mjs', 'node tools/release/mirror_isolation_check.mjs', 'echo vitest.config.mjs']) expect(isEntryRun(run, ENTRY), run).toBe(false);
  });
  it('NEGATIVE: a NEW .mjs / .js file that starts vitest or npm test (spawn, list form, wrapper, or through another JS file) is an entry point; one that only spawns git or mentions vitest in a comment is not', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const t = mkdtempSync(join(tmpdir(), 'ft-entryjs-')); mkdirSync(join(t, 'app/tools'), { recursive: true }); const put = (n: string, body: string) => writeFileSync(join(t, 'app/tools', n), body);
    writeFileSync(join(t, 'app/package.json'), JSON.stringify({ scripts: { build: 'node tools/build.mjs', gate: 'node tools/gate_runner.js' } }));
    put('a_spawn.mjs', "import { spawnSync } from 'node:child_process';\nspawnSync('npx', ['vitest', 'run']);\n");
    put('b_npm_test.js', "const { execSync } = require('node:child_process');\nexecSync('npm test --silent');\n");
    put('c_wrapper.mjs', "const sh = (c, a) => run(c, a);\nsh('npm', ['run', 'test:ci']);\n");
    put('d_path.cjs', "require('child_process').execFileSync('./node_modules/.bin/vitest', ['run']);\n");
    put('e_via_js.mjs', "import { spawnSync } from 'node:child_process';\nspawnSync('node', ['tools/a_spawn.mjs']);\n");
    put('gate_runner.js', "require('child_process').spawnSync('node', ['tools/e_via_js.mjs']);\n");
    put('f_git_only.mjs', "import { spawnSync } from 'node:child_process';\n// vitest and npm test are mentioned here only\nspawnSync('git', ['status']);\n");
    put('g_text_only.mjs', "export const text = 'we run vitest in CI';\n");
    const e = deriveEntryPoints(t); const got = [...e.shellScripts].map((x: string) => x.replace('app/tools/', '')).sort();
    expect(got).toEqual(['a_spawn.mjs', 'b_npm_test.js', 'c_wrapper.mjs', 'd_path.cjs', 'e_via_js.mjs', 'gate_runner.js']); expect([...e.npmScripts]).toEqual(['gate']);
    const w = (cmd: string, guard: boolean) => ({ 'x.yml': `on: push\njobs:\n  j:\n    runs-on: x\n    steps:\n${guard ? '      - uses: ./.github/actions/guard-file\n' : ''}      - run: ${cmd}\n` });
    for (const cmd of ['node app/tools/a_spawn.mjs', 'node app/tools/b_npm_test.js', 'node app/tools/c_wrapper.mjs', 'node app/tools/d_path.cjs', 'node app/tools/e_via_js.mjs', 'npm run gate']) { expect(check(w(cmd, false), e).join('\n'), cmd).toContain('not preceded by the guard-file step'); expect(check(w(cmd, true), e), cmd).toEqual([]); }
    for (const cmd of ['node app/tools/f_git_only.mjs', 'node app/tools/g_text_only.mjs']) expect(check(w(cmd, false), e), cmd).toEqual([]);
  });
  it('NEGATIVE: the guard-file step carries NO if and NO continue-on-error key, whatever the value (false, empty text, an expression, true, false)', () => {
    const w = (extra: string) => ({ 'x.yml': `on: push\njobs:\n  j:\n    runs-on: x\n    steps:\n      - uses: ./.github/actions/guard-file\n${extra}      - run: npm test\n` });
    expect(check(w(''))).toEqual([]);
    for (const extra of ['        if: false\n', "        if: ''\n", '        if: ${{ always() }}\n', '        if: true\n', '        continue-on-error: true\n', '        continue-on-error: false\n'])
      expect(check(w(extra)).join('\n'), extra).toContain('must be unconditional and must fail the job');
  });
  it('every further step form that starts the suite is an entry point: bash -c "npm test", a bracketed (cd x && npm test), yarn / pnpm test and run test; npm ci, yarn install, pnpm build are not', () => {
    for (const run of ['bash -c "npm test"', "sh -c 'npm test'", '(cd atlassian/forge-app && npm test)', 'yarn test', 'pnpm test', 'pnpm run test', 'yarn run test', 'yarn --cwd atlassian/forge-app test', 'pnpm --dir atlassian/forge-app test', 'pnpm --filter app run test'])
      expect(isEntryRun(run, ENTRY), run).toBe(true);
    for (const run of ['npm ci', 'yarn install', 'pnpm build', 'pnpm run build', 'yarn add vitest-reporter-x']) expect(isEntryRun(run, ENTRY), run).toBe(false);
  });
  it('NEGATIVE: a NEW .ts / .mts file that starts the suite through startVitest, createVitest or an import of vitest/node is an entry point; one that only mentions them in a comment or a string is not', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
    const t = mkdtempSync(join(tmpdir(), 'ft-entryts-')); mkdirSync(join(t, 'app/tools'), { recursive: true }); const put = (n: string, body: string) => writeFileSync(join(t, 'app/tools', n), body);
    writeFileSync(join(t, 'app/package.json'), JSON.stringify({ scripts: { go: 'node --import tsx tools/a_api.ts' } }));
    put('a_api.ts', "import { startVitest } from 'vitest/node';\nawait startVitest('test', []);\n");
    put('b_create.mts', "const { createVitest } = await import('vitest/node');\nawait createVitest('test');\n");
    put('c_spawn.ts', "import { spawnSync } from 'node:child_process';\nspawnSync('npx', ['vitest', 'run']);\n");
    put('d_comment.ts', "// startVitest and vitest/node are only talked about here\nexport const x = 1;\n");
    const e = deriveEntryPoints(t); const got = [...e.shellScripts].map((x: string) => x.replace('app/tools/', '')).sort();
    expect(got).toEqual(['a_api.ts', 'b_create.mts', 'c_spawn.ts']); expect([...e.npmScripts]).toEqual(['go']);
    const w = (cmd: string, guard: boolean) => ({ 'x.yml': `on: push\njobs:\n  j:\n    runs-on: x\n    steps:\n${guard ? '      - uses: ./.github/actions/guard-file\n' : ''}      - run: ${cmd}\n` });
    for (const cmd of ['node --import tsx app/tools/a_api.ts', 'node --import tsx app/tools/b_create.mts', 'npm run go']) { expect(check(w(cmd, false), e).join('\n'), cmd).toContain('not preceded by the guard-file step'); expect(check(w(cmd, true), e), cmd).toEqual([]); }
    expect(check(w('node app/tools/d_comment.ts', false), e)).toEqual([]);
  });
  for (const f of ['ci-core.yml', 'marketplace-readiness.yml', 'forge-app-repro-proof.yml', 'release-manual.yml']) {
    it(`NEGATIVE ${f}: removing the guard-file step (in a copy) is caught`, () => {
      const w = wf(); w[f] = w[f].replace(/      - name: Guard file for the tests[^\n]*\n        uses: \.\/\.github\/actions\/guard-file\n\n/g, '');
      expect(w[f]).not.toContain('actions/guard-file'); expect(check(w).join('\n')).toContain(f);
    });
    it(`NEGATIVE ${f}: moving the guard-file step after the first test entry point (in a copy) is caught`, () => {
      const w = wf(); const m = w[f].match(/      - name: Guard file for the tests[^\n]*\n        uses: \.\/\.github\/actions\/guard-file\n\n/); const block = m[0];
      const without = w[f].replace(block, ''); const tail = without.lastIndexOf('\n      - '); w[f] = without.slice(0, tail + 1) + block + without.slice(tail + 1);
      expect(check(w).join('\n')).toContain(f);
    });
  }
  it('NEGATIVE: a conditional guard-file step is refused', () => { const w = wf(); w['ci-core.yml'] = w['ci-core.yml'].replace('uses: ./.github/actions/guard-file\n', "uses: ./.github/actions/guard-file\n        if: github.event_name == 'push'\n"); expect(check(w).join('\n')).toMatch(/unconditional/); });
});
