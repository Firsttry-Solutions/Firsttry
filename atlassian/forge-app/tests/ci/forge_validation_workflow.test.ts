import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
// @ts-expect-error plain ESM module without types
import { validateRequest, verifyLock, REF } from '../../../../.github/forge-validation/validate_request.mjs';

const root = resolve(__dirname, '../../../..');
const text = readFileSync(resolve(root, '.github/workflows/forge-validation.yml'), 'utf8');
const code = text.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
const VAL = 'a'.repeat(40);
const CAND = 'b'.repeat(40);
const req = (o: object = {}) => JSON.stringify({ sha: CAND, app_dir: 'atlassian/forge-app', provenance_environment: 'none', ...o });

describe('forge-validation workflow safety contract (Option B: read-only, one dedicated branch, request-file driven)', () => {
  it('triggers only on a push to the one dedicated branch that changes request.json', () => {
    expect(code).toMatch(/^on:\n  push:\n    branches: \["forge-validation\/run"\]\n    paths: \[".github\/forge-validation\/request.json"\]\n/m);
    for (const t of ['pull_request', 'pull_request_target', 'schedule:', 'workflow_run', 'issue_comment', 'workflow_dispatch', 'repository_dispatch']) expect(code).not.toContain(t);
  });
  it('uses the protected environment, least privilege and no third-party actions', () => {
    expect(code).toContain('environment: firsttry-forge-validation');
    expect(code).toMatch(/permissions:\n  contents: read\n/);
    expect(code).not.toMatch(/^\s*-?\s*uses:/m);
    expect(code).toContain("github.event_name == 'push'");
  });
  it('runs no Forge mutation command; installs from the hash-pinned lockfile without lifecycle scripts', () => {
    expect(code).not.toMatch(/forge (deploy(?! list)|install(?! list)|uninstall|register|create|variables|storage|webtrigger|providers|login|logout|build|tunnel|module|custom-scopes)\b/);
    expect(code).not.toMatch(/--fix\b/);
    expect(code).toContain('npm ci --ignore-scripts');
    expect(code).not.toMatch(/npm (install|i)\b/);
    expect(code).toMatch(/FORGE_LOCK_SHA256: "[0-9a-f]{64}"/);
    expect(code).toContain('$RUNNER_TEMP/val/.github/forge-validation');
  });
  it('validates the request before any secret is in scope and keeps secrets to the three Forge steps', () => {
    const validateIdx = code.indexOf('validate_request.mjs');
    const firstSecret = code.indexOf('secrets.');
    expect(validateIdx).toBeGreaterThan(0);
    expect(validateIdx).toBeLessThan(firstSecret);
    expect(code.split('\n').filter((l) => l.includes('secrets.FORGE_API_TOKEN')).length).toBe(3);
    expect(code).toContain('forge install list --non-interactive');
    expect(code).toContain('counts only');
    expect(code).toContain('APP_ID_PRODUCTION: "21f0bae2-05f4-49ab-96a6-cc4f245bde86"');
    expect(code).not.toMatch(/echo[^\n]*\$\{?FORGE_API_TOKEN/);
    expect(code).not.toMatch(/--verbose/);
    expect(code).toMatch(/forge whoami --non-interactive > "\$RUNNER_TEMP\/who.out" 2>&1/);
    expect(code).toContain('rm -f "$RUNNER_TEMP/who.out"');
    expect(code).toContain('does NOT establish the production Git SHA');
  });
});

describe('request validator negative controls', () => {
  it('accepts exactly one well-formed request from the dedicated ref', () => {
    expect(validateRequest(req(), REF, VAL).ok).toBe(true);
    expect(validateRequest(req({ provenance_environment: 'production' }), REF, VAL).ok).toBe(true);
    expect((validateRequest(req(), REF, VAL) as any).value.app_identity).toBe('manifest');
    expect((validateRequest(req({ app_identity: 'production' }), REF, VAL) as any).value.app_identity).toBe('production');
  });
  it('refuses wrong ref, malformed JSON, extra or missing keys, bad sha, self-candidate, bad dir, bad environment', () => {
    expect(validateRequest(req(), 'refs/heads/main', VAL).ok).toBe(false);
    expect(validateRequest('{not json', REF, VAL).ok).toBe(false);
    expect(validateRequest(JSON.stringify([]), REF, VAL).ok).toBe(false);
    expect(validateRequest(req({ extra: 1 }), REF, VAL).ok).toBe(false);
    for (const app_identity of ['dev', 'Production', '', 'production; id', 7]) expect(validateRequest(req({ app_identity }), REF, VAL).ok).toBe(false);
    expect(validateRequest(JSON.stringify({ sha: CAND }), REF, VAL).ok).toBe(false);
    for (const sha of ['', 'ABC', 'b'.repeat(39), 'B'.repeat(40), 'g'.repeat(40), 'main']) expect(validateRequest(req({ sha }), REF, VAL).ok).toBe(false);
    expect(validateRequest(req({ sha: VAL }), REF, VAL).ok).toBe(false);
    for (const app_dir of ['../x', '/etc', 'a b', 'a;b', '$(id)', 'a'.repeat(81), '']) expect(validateRequest(req({ app_dir }), REF, VAL).ok).toBe(false);
    for (const provenance_environment of ['dev', 'Production', '', 'none; id']) expect(validateRequest(req({ provenance_environment }), REF, VAL).ok).toBe(false);
    expect(validateRequest(req(), REF, 'bad').ok).toBe(false);
  });
  it('lockfile verification refuses any byte change', () => {
    const lock = join(mkdtempSync(join(tmpdir(), 'lk-')), 'package-lock.json');
    writeFileSync(lock, '{"a":1}');
    const { createHash } = require('node:crypto');
    const good = createHash('sha256').update('{"a":1}').digest('hex');
    expect(verifyLock(lock, good)).toBe(true);
    writeFileSync(lock, '{"a":2}');
    expect(verifyLock(lock, good)).toBe(false);
  });
  it('the provenance step cannot run before the Forge CLI is installed and linted', () => {
    expect(code).toMatch(/always\(\) && env.IN_ENV != 'none' && env.LINT_RC != ''/);
  });
  it('the committed lockfile matches the hash pinned in the workflow', () => {
    const pinned = /FORGE_LOCK_SHA256: "([0-9a-f]{64})"/.exec(text)![1];
    expect(verifyLock(resolve(root, '.github/forge-validation/package-lock.json'), pinned)).toBe(true);
  });
});
