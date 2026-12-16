import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const text = readFileSync(resolve(__dirname, '../../../../.github/workflows/forge-validation.yml'), 'utf8');
const code = text.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');

describe('forge-validation workflow safety contract (read-only, manual, isolated)', () => {
  it('triggers only on workflow_dispatch', () => {
    expect(code).toMatch(/^on:\n  workflow_dispatch:/m);
    for (const t of ['push:', 'pull_request:', 'pull_request_target', 'schedule:', 'workflow_run', 'issue_comment']) expect(code).not.toContain(t);
  });
  it('uses the protected environment, least privilege and no third-party actions', () => {
    expect(code).toContain('environment: firsttry-forge-validation');
    expect(code).toMatch(/permissions:\n  contents: read\n/);
    expect(code).not.toMatch(/^\s*-?\s*uses:/m);
  });
  it('runs no Forge mutation command and installs without lifecycle scripts', () => {
    expect(code).not.toMatch(/forge (deploy(?! list)|install|uninstall|register|create|variables|storage|webtrigger|providers|login|logout|build|tunnel|module|custom-scopes)\b/);
    expect(code).not.toMatch(/--fix\b/);
    expect(code).toContain('--ignore-scripts');
    expect(code).toContain('npm ci --ignore-scripts');
    expect(code).not.toMatch(/npm (install|i)\b/);
    expect(code).toMatch(/FORGE_LOCK_SHA256: "[0-9a-f]{64}"/);
  });
  it('scopes secrets to the Forge steps only and never echoes them', () => {
    const secretLines = code.split('\n').filter((l) => l.includes('secrets.'));
    expect(secretLines.length).toBeGreaterThan(0);
    expect(code).not.toMatch(/echo[^\n]*\$\{?FORGE_API_TOKEN/);
    expect(code).not.toMatch(/--verbose/);
    expect(code).toMatch(/forge whoami --non-interactive >\/dev\/null/);
  });
  it('requires the dispatched ref SHA to equal the validated SHA and never infers production SHA', () => {
    expect(code).toContain('"$IN_SHA" == "$GITHUB_SHA"');
    expect(code).toContain('does NOT establish the production Git SHA');
  });
});
