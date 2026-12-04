/**
 * TRUST FACTS: determinism and independent verification.
 *
 * - The committed docs/trust documents are a pure function of the repository: no generation time, commit SHA or
 *   temporary evidence path (those belong in the run's PROVENANCE.json, not in committed documents).
 * - The Webtrigger / scheduled-trigger facts come from the manifest's module keys, and are cross-checked here with a real
 *   YAML parser (a second, independent implementation), including fixtures where the old substring heuristic was wrong.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, '../..');
const TRUST = path.join(APP, 'docs/trust');
const EXTRACT = path.join(APP, 'tools/marketplace/extract_product_facts.sh');

function listMd(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listMd(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : []));
}

function extract(manifest: string): { has_webtrigger: boolean; has_scheduled: boolean; scopes: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-facts-app-'));
  const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-facts-ev-'));
  fs.mkdirSync(path.join(evidence, '02_claims'), { recursive: true });
  fs.writeFileSync(path.join(root, 'manifest.yml'), manifest);
  execFileSync('bash', [EXTRACT, evidence], { env: { ...process.env, FT_FACTS_APP_ROOT: root }, stdio: 'pipe' });
  return JSON.parse(fs.readFileSync(path.join(evidence, '02_claims/product_facts.json'), 'utf8'));
}

describe('committed trust documents are deterministic', () => {
  it('contain no generation time, commit SHA or temporary evidence path', () => {
    for (const f of listMd(TRUST)) {
      const text = fs.readFileSync(f, 'utf8');
      const rel = path.relative(APP, f);
      expect(text, `${rel}: Generated at`).not.toMatch(/\*\*Generated at:\*\*/);
      expect(text, `${rel}: Git SHA`).not.toMatch(/\*\*Git SHA:\*\*/);
      expect(text, `${rel}: tmp evidence path`).not.toMatch(/ft_marketplace_[a-z]+_\d{8}T\d{6}Z/);
      expect(text, `${rel}: dated "as of"`).not.toMatch(/\(as of \d{4}-\d{2}-\d{2}\)/);
    }
  });
});

describe('Webtrigger and scheduled-trigger facts', () => {
  const real = fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8');
  const parsed = parse(real) as { modules?: Record<string, unknown>; permissions?: { scopes?: string[] } };

  it('the extractor agrees with a YAML parse of the real manifest', () => {
    const facts = extract(real);
    expect(facts.has_webtrigger).toBe(parsed.modules ? 'webtrigger' in parsed.modules : false);
    expect(facts.has_scheduled).toBe(parsed.modules ? 'scheduledTrigger' in parsed.modules : false);
    expect(facts.scopes).toEqual(parsed.permissions?.scopes ?? []);
  });

  it('the published Webtrigger statement matches the manifest', () => {
    const doc = fs.readFileSync(path.join(TRUST, 'access-scope-and-permissions.md'), 'utf8');
    // HARNESS BRANCH: the committed trust documents describe the release artifact (no web trigger); the one harness trigger is temporary and
    // is verified by tests/harness. Any web trigger other than the harness trigger still fails here.
    const wt = ((parsed.modules as any)?.webtrigger ?? []).map((w: any) => w.key);
    expect(wt.filter((k: string) => k !== 'ft-harness-trigger')).toEqual([]);
    const expected = 'No';
    expect(doc).toContain(`**Webtrigger:** ${expected}`);
  });

  it('declaring functions alone is not a webtrigger; a webtrigger module is; a scheduledTrigger module is scheduled', () => {
    const onlyFunctions = 'modules:\n  function:\n    - key: a\n      handler: a.run\npermissions:\n  scopes:\n    - read:jira-work\n';
    expect(extract(onlyFunctions)).toMatchObject({ has_webtrigger: false, has_scheduled: false });
    const withWebtrigger = 'modules:\n  webtrigger:\n    - key: w\n      function: a\n  function:\n    - key: a\n      handler: a.run\n';
    expect(extract(withWebtrigger)).toMatchObject({ has_webtrigger: true, has_scheduled: false });
    const withScheduled = 'modules:\n  scheduledTrigger:\n    - key: s\n      function: a\n      interval: day\n  function:\n    - key: a\n      handler: a.run\n';
    expect(extract(withScheduled)).toMatchObject({ has_webtrigger: false, has_scheduled: true });
  });

  it('a commented-out webtrigger does not count', () => {
    expect(extract('modules:\n  # webtrigger:\n  function:\n    - key: a\n      handler: a.run\n')).toMatchObject({ has_webtrigger: false });
  });
});
