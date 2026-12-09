// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP = join(__dirname, '..', '..');
const P = await import(join(APP, 'tools/release/prefreeze_check.mjs'));

describe('R77 prefreeze_check helpers (negative controls)', () => {
  it('flags function keys longer than 23 chars and ignores short ones', () => {
    const m = { modules: { function: [{ key: 'ok-key' }, { key: 'x'.repeat(24) }, { key: 'y'.repeat(23) }] } };
    expect(P.longFunctionKeys(m)).toEqual(['x'.repeat(24)]);
    expect(P.longFunctionKeys({})).toEqual([]);
  });
  it('stale-SHA scan finds a superseded SHA in a tracked live path and fails closed on bad input', () => {
    const d = mkdtempSync(join(tmpdir(), 'ft-pf-'));
    const g = (...a) => execFileSync('git', a, { cwd: d });
    g('init', '-q'); writeFileSync(join(d, 'live.md'), 'candidate DB8B0100 is current\n'); writeFileSync(join(d, 'ok.md'), 'nothing\n');
    g('add', '.');
    expect(P.scanSuperseded(['db8b0100'], ['live.md', 'ok.md'], d)).toEqual(['live.md:1']);
    expect(P.scanSuperseded(['aaaaaaaa'], ['live.md', 'ok.md'], d)).toEqual([]);
    expect(() => P.scanSuperseded([], ['live.md'], d)).toThrow(/empty/);
    expect(() => P.scanSuperseded(['zz'], ['live.md'], d)).toThrow(/invalid/);
  });
  it('the shipped tree has no superseded SHA in live surfaces', () => {
    const cfg = JSON.parse(execFileSync('cat', [join(APP, 'tools/release/prefreeze_superseded.json')], { encoding: 'utf8' }));
    expect(P.scanSuperseded(cfg.superseded, cfg.scanPaths, APP)).toEqual([]);
  });
  it('wording scan flags candidate names, honours the path allowlist and the Wording notice header', () => {
    const d = mkdtempSync(join(tmpdir(), 'ft-pw-'));
    const g = (...a) => execFileSync('git', a, { cwd: d });
    g('init', '-q'); mkdirSync(join(d, 'site')); mkdirSync(join(d, 'docs/enterprise'), { recursive: true });
    writeFileSync(join(d, 'site/a.html'), 'ok\nsee Candidate 7 here\n');
    writeFileSync(join(d, 'site/b.html'), 'branch prep/candidate8\n');
    writeFileSync(join(d, 'site/c.html'), 'Wording notice: historical\nCandidate 6\n');
    writeFileSync(join(d, 'docs/enterprise/r.md'), 'Candidate 2\n'); writeFileSync(join(d, 'site/d.html'), 'clean Candidate list\n');
    g('add', '.');
    const cfg = { scanRoots: ['site', 'docs'], excludePathRegex: '(^|/)enterprise(/|$)', headerMarker: 'Wording notice', patterns: ['Candidate [0-9]+[a-z]?\\b', 'prep/candidate', 'dev/r77'] };
    expect(P.scanWording(cfg, d, d).map((h) => h.split(':').slice(0, 2).join(':'))).toEqual(['site/a.html:2', 'site/b.html:1']);
  });
  it('wording scan: label uses are flagged, ordinary deletion-registry wording is not', () => {
    const cfg = JSON.parse(execFileSync('cat', [join(APP, 'tools/release/prefreeze_superseded.json')], { encoding: 'utf8' })).wording;
    const d = mkdtempSync(join(tmpdir(), 'ft-pw2-'));
    const g = (...a) => execFileSync('git', a, { cwd: d });
    g('init', '-q'); mkdirSync(join(d, 'site'));
    const benign = ['Deletion by the app is bounded by the deletion registry, the deletion receipt and the candidate list of keys.', 'Each candidate for deletion is checked against the registry.', 'Candidate keys are enumerated first.'];
    const labels = ['In production 3.0.0 and Candidate 7, delete-all left 13', 'Candidate 8b corrects this', 'branch prep/candidate8c', 'dev/r77-prefreeze'];
    writeFileSync(join(d, 'site/ok.md'), benign.join('\n') + '\n'); writeFileSync(join(d, 'site/bad.md'), labels.join('\n') + '\n');
    g('add', '.');
    const hits = P.scanWording({ ...cfg, scanRoots: ['site'] }, d, d);
    expect(hits.filter((h) => h.startsWith('site/ok.md'))).toEqual([]);
    expect(hits.filter((h) => h.startsWith('site/bad.md')).length).toBe(4);
  });
});
