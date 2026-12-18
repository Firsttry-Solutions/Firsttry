/**
 * Negative controls for required CI gates: each test proves a gate FAILS (and for the intended reason)
 * when a verifier, input or artifact is missing or a prohibited configuration is present.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO = path.resolve(__dirname, '../../../..');
const run = (script: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
  spawnSync('bash', [path.join(REPO, script), ...args], { encoding: 'utf8', env });

describe('1. missing verifier', () => {
  it('require_tools.sh fails with 127 and names the missing tool', () => {
    const r = run('tools/ci/require_tools.sh', ['definitely-not-installed-xyz']);
    expect(r.status).toBe(127);
    expect(r.stderr).toContain('MISSING_REQUIRED_TOOL: definitely-not-installed-xyz');
  });
  it('require_tools.sh succeeds when every tool exists', () => {
    expect(run('tools/ci/require_tools.sh', ['bash']).status).toBe(0);
  });
  it('forbid_pattern.sh fails with 127 when rg is not on PATH', () => {
    const r = spawnSync('/bin/bash', [path.join(REPO, 'tools/ci/forbid_pattern.sh'), 'x', 'abc', '.'], {
      encoding: 'utf8',
      env: { PATH: '/nonexistent' },
    });
    expect(r.status).toBe(127);
    expect(r.stderr).toContain('MISSING_REQUIRED_TOOL: rg');
  });
});

describe('2. invalid input and 4. missing generated artifact', () => {
  const required = () => {
    const src = fs.readFileSync(path.join(REPO, 'tools/reviewer_demo/verify_demo_results.sh'), 'utf8');
    const block = src.slice(src.indexOf('REQUIRED_FILES=('), src.indexOf('\n)\n', src.indexOf('REQUIRED_FILES=(')));
    return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  };
  it('verifier fails when the artifact directory does not exist', () => {
    const r = run('tools/reviewer_demo/verify_demo_results.sh', ['/nonexistent/artifact/dir']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('Artifact directory does not exist');
  });
  it('verifier fails on an empty artifact directory', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-empty-'));
    const r = run('tools/reviewer_demo/verify_demo_results.sh', [d]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Missing required file/);
  });
  it('verifier fails when every file exists but summary.json is not valid JSON', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-badjson-'));
    const files = required();
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) fs.writeFileSync(path.join(d, f), 'x\n');
    fs.writeFileSync(path.join(d, 'summary.json'), '{not json');
    const r = run('tools/reviewer_demo/verify_demo_results.sh', [d]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/summary\.json/);
  });
});

describe('3. deliberately failing validation', () => {
  const mk = (content: string) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-pat-'));
    fs.writeFileSync(path.join(d, 'f.txt'), content);
    return d;
  };
  it('forbid_pattern.sh fails (1) when the pattern is present', () => {
    const r = run('tools/ci/forbid_pattern.sh', ['demo', 'FORBIDDEN_TOKEN', mk('a FORBIDDEN_TOKEN b')]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FORBIDDEN_PATTERN_FOUND: demo');
  });
  it('forbid_pattern.sh passes (0) when the pattern is absent', () => {
    expect(run('tools/ci/forbid_pattern.sh', ['demo', 'FORBIDDEN_TOKEN', mk('clean')]).status).toBe(0);
  });
  it('forbid_pattern.sh fails (2), not silently passes, when ripgrep errors (invalid regex)', () => {
    const r = run('tools/ci/forbid_pattern.sh', ['demo', '(', mk('clean')]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('GATE_ERROR');
  });
});

/** 5. prohibited configuration: required workflows must not skip, swallow or soften mandatory checks. */
export function findSilentPass(file: string, text: string): string[] {
  const hits: string[] = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const at = `${file}:${i + 1}`;
    if (/command -v (shellcheck|rg|jq|yq)\b/.test(line) && !/require_tools/.test(line)) hits.push(`${at} optional tool probe`);
    if (/not available; skipping|skipping\s*$/i.test(line) && /echo/.test(line)) hits.push(`${at} skip-on-missing message`);
    if (/\bnpm (run )?test(:ci)?\b.*\|\|/.test(line)) hits.push(`${at} test failure swallowed`);
    if (/\bbash (atlassian\/forge-app\/)?tools\/[^\s]+\.sh\b.*\|\|\s*true\b/.test(line)) hits.push(`${at} gate script error suppressed`);
    if (/^\s*continue-on-error:\s*true\b/.test(line) && file !== 'docs-gate.yml') {
      // Narrow, temporary exception: main's docs.yml has a non-blocking prerequisite check that PR #14
      // removes together with the rest of that workflow. Delete this exception once #14 is merged.
      const ctx = lines.slice(Math.max(0, i - 4), i).join('\n');
      if (!(file === 'docs.yml' && ctx.includes('tools/check_tooling_prereqs.sh'))) hits.push(`${at} continue-on-error`);
    }
  });
  return hits;
}

describe('5. prohibited configuration', () => {
  const dir = path.join(REPO, '.github/workflows');
  it('flags each prohibited pattern in a synthetic workflow (the scanner works)', () => {
    const bad = [
      'if command -v shellcheck >/dev/null; then',
      '  echo "shellcheck not available; skipping"',
      'run: npm test || echo "none"',
      'run: bash tools/marketplace/x.sh || true',
      '    continue-on-error: true',
    ].join('\n');
    expect(findSilentPass('x.yml', bad)).toHaveLength(5);
  });
  it('no required workflow contains a silent-pass pattern', () => {
    const all = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.yml'))
      .flatMap((f) => findSilentPass(f, fs.readFileSync(path.join(dir, f), 'utf8')));
    expect(all).toEqual([]);
  });
});
