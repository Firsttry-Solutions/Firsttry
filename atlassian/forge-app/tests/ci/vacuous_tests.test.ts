// Passing tests that check no production code are listed in tests/ci/vacuous_tests.json so that their pass is not counted as evidence. This test keeps the list honest:
// every entry is a real file, unchanged since it was reviewed, still imports no production code (otherwise it is stale and must leave the list), and its test count is right.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const register = JSON.parse(readFileSync(join(__dirname, 'vacuous_tests.json'), 'utf8')) as { files: Record<string, { tests: number; whyVacuous: string; wouldNeed: string; sha256: string }> };
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
// an import (or require) whose path leads into src/, dist/ or a sibling product module
const importsProductCode = (text: string) => /(?:from\s+|import\s*\(\s*|require\(\s*)['"](?:\.{1,2}\/)+(?:src|dist)\//.test(text) || /(?:from\s+|import\s*\(\s*|require\(\s*)['"]\.\.?\/(?!__mocks__)[^'"]*['"]/.test(text);
const countTests = (text: string) => (text.match(/^\s*(?:it|test)\(/gm) ?? []).length;

describe('vacuous passing tests are registered', () => {
  const entries = Object.entries(register.files);
  it('lists the 27 vacuous tests (6 + 18 + 3) and nothing is empty', () => {
    expect(entries.reduce((n, [, e]) => n + e.tests, 0)).toBe(27);
    for (const [p, e] of entries) { expect(e.whyVacuous.length, p).toBeGreaterThan(40); expect(e.wouldNeed.length, p).toBeGreaterThan(20); }
  });
  it('every entry is a real file, unchanged since it was reviewed', () => {
    for (const [p, e] of entries) expect(createHash('sha256').update(readFileSync(join(ROOT, p))).digest('hex'), `${p} changed: review it again and update the entry`).toBe(e.sha256);
  });
  it('no entry imports production code any more (such a file is not vacuous and must leave the list)', () => {
    for (const [p] of entries) expect(importsProductCode(read(p)), `${p} imports product code: remove the entry`).toBe(false);
  });
  it('the vitest files have the registered number of tests', () => {
    for (const [p, e] of entries.filter(([p]) => p.endsWith('.ts'))) expect(countTests(read(p)), p).toBe(e.tests);
  });
  it('NEGATIVE: the import check sees a production import in a synthetic file', () => {
    expect(importsProductCode("import { x } from '../../src/resolvers/y';")).toBe(true);
    expect(importsProductCode("import { x } from './helper';")).toBe(true);
    expect(importsProductCode("import crypto from 'crypto'; import { vi } from 'vitest';")).toBe(false);
  });
});
