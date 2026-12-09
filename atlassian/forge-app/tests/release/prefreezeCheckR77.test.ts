// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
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
});
