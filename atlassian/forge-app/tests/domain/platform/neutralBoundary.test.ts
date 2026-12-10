/**
 * WS6 (XP21) platform-neutral boundary ratchet for src/domain (everything except src/domain/platform/adapters/).
 *
 * Rule: NEW or changed domain code must not carry platform vocabulary (jira, atlassian, forge, confluence, bitbucket, azure, devops, github, gitlab, entra, microsoft, m365, jsm) outside comments.
 * Existing offenders are listed in neutralBoundaryAllowlist.json. The list may only SHRINK: a file that no longer carries vocabulary MUST be removed from it (stale entries fail), a file
 * not on it that gains vocabulary fails, and the list length may never exceed the recorded ceiling. This slice refactors none of the listed files.
 * Registry exemption: src/domain/platform/contracts.ts names the platform ids (the enumeration itself is vocabulary by design); nothing else is exempt.
 * Measure: `node tools/measure_portability.mjs` counts "jira|atlassian" only and includes comments; this test uses the wider code-only pattern, so the figures differ by design.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const ROOT = join(__dirname, '../../..');
const DOMAIN = join(ROOT, 'src/domain');
const ADAPTERS = join(DOMAIN, 'platform/adapters');
const REGISTRY_EXEMPT = new Set(['src/domain/platform/contracts.ts']);
const ALLOWLIST_CEILING = 68;
const VOCAB = /jira|atlassian|forge|confluence|bitbucket|azure|devops|github|gitlab|entra|microsoft|m365|jsm/i;
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === '__tests__' || n === 'node_modules' ? [] : walk(p)) : /\.(ts|tsx|mts)$/.test(n) && !/\.(test|spec)\.tsx?$/.test(n) ? [p] : []; });
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const importsOf = (s: string) => [...strip(s).matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);
const rel = (f: string) => relative(ROOT, f);
const files = walk(DOMAIN).filter((f) => !f.startsWith(ADAPTERS));
const allow: string[] = JSON.parse(readFileSync(join(__dirname, 'neutralBoundaryAllowlist.json'), 'utf8')).files;
const carries = (f: string) => VOCAB.test(strip(readFileSync(f, 'utf8')));

describe('neutral domain boundary ratchet', () => {
  it('scans a meaningful number of files', () => { expect(files.length).toBeGreaterThan(150); });
  it('allowlist is well-formed: sorted, unique, every entry exists, ceiling respected', () => {
    expect([...allow].sort()).toEqual(allow); expect(new Set(allow).size).toBe(allow.length); expect(allow.length).toBeLessThanOrEqual(ALLOWLIST_CEILING);
    const all = new Set(files.map(rel)); for (const a of allow) expect(all.has(a), `${a} is not a domain file (renamed or deleted: remove it from the allowlist)`).toBe(true);
  });
  it('NEW code carries no platform vocabulary: every file with vocabulary is on the allowlist or is the registry', () => {
    for (const f of files) if (carries(f)) expect(allow.includes(rel(f)) || REGISTRY_EXEMPT.has(rel(f)), `${rel(f)} carries platform vocabulary and is not allowlisted: use neutral names or move the code to an adapter`).toBe(true);
  });
  it('the allowlist only shrinks: an entry whose file no longer carries vocabulary is stale and must be removed', () => {
    for (const a of allow) expect(carries(join(ROOT, a)), `${a} is now neutral: remove it from neutralBoundaryAllowlist.json`).toBe(true);
  });
  it('the registry exemption is exactly one file and is still needed', () => { expect([...REGISTRY_EXEMPT]).toEqual(['src/domain/platform/contracts.ts']); expect(carries(join(ROOT, 'src/domain/platform/contracts.ts'))).toBe(true); });
  it('the new neutral zone files (everything in src/domain/platform except contracts.ts and adapters/) are clean and not allowlisted', () => {
    const zone = files.filter((f) => f.startsWith(join(DOMAIN, 'platform')) && !REGISTRY_EXEMPT.has(rel(f)));
    expect(zone.length).toBeGreaterThanOrEqual(5);
    for (const f of zone) { expect(carries(f), rel(f)).toBe(false); expect(allow.includes(rel(f)), rel(f)).toBe(false); }
  });
  it('no domain file imports @forge/* and none outside src/domain/platform imports an adapter', () => {
    for (const f of files) for (const imp of importsOf(readFileSync(f, 'utf8'))) { expect(/^@forge\//.test(imp), `${rel(f)} imports ${imp}`).toBe(false); if (!f.startsWith(join(DOMAIN, 'platform'))) expect(/platform\/adapters/.test(imp), `${rel(f)} imports ${imp}`).toBe(false); }
  });
  it('self-check: the detector flags vocabulary in code but not in comments', () => {
    expect(VOCAB.test(strip('// jira only here\n/* Atlassian */ const x = 1;'))).toBe(false); expect(VOCAB.test(strip('const jiraIssue = 1;'))).toBe(true);
  });
});
