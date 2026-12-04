/** The synthetic harness actor and harness code can never be reached from a commercial resolver, and no caller input can change identity. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SRC = path.resolve(__dirname, '../../src');
const walk = (d: string, out: string[] = []): string[] => { for (const n of fs.readdirSync(d)) { if (n === 'node_modules' || n === 'dist' || n === '__tests__') continue; const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p, out) : /\.ts$/.test(n) && out.push(p); } return out; };
const files = walk(SRC);
const text = (f: string) => fs.readFileSync(f, 'utf8');

describe('harness isolation', () => {
  it('the synthetic actor string appears only in the harness', () => {
    const hits = files.filter((f) => text(f).includes('harness:app-context')).map((f) => path.relative(SRC, f));
    expect(hits).toEqual(['ft-harness.ts']);
  });
  it('no commercial resolver, entry point or module other than the manifest function imports the harness', () => {
    const hits = files.filter((f) => /ft-harness/.test(text(f)) && !f.endsWith('ft-harness.ts')).map((f) => path.relative(SRC, f));
    expect(hits).toEqual([]);
  });
  it('the gadget resolver registers no harness operation and exposes no way to choose an actor', () => {
    const g = text(path.join(SRC, 'gadget-resolver.ts'));
    expect(g).not.toMatch(/harness|legacy_hashChain/i);
  });
  it('the harness takes environment, installation and actor only from the runtime context and constants, never from the request body', () => {
    const h = text(path.join(SRC, 'ft-harness.ts'));
    expect(h).toMatch(/getAppContext\(\)/);
    expect(h).not.toMatch(/body\??\.(environment|installation|actor|accountId|context)/);
    expect(h).not.toMatch(/args\??\.(environment|installation|actor|accountId|context)/);
    expect((h.match(/accountId: HARNESS_ACTOR/g) || []).length).toBe(5);
    expect(h).not.toMatch(/accountId: (body|args|a)\b/);
  });
});
