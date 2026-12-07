/** Forge manifest key limits that `forge lint` enforces and a deploy would refuse (R68): found when `forge lint` rejected 'ft-collection-consumer-fn' (25 characters; the function key maximum is 23). Pins every module key. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';

const m = YAML.parse(readFileSync(join(__dirname, '../../manifest.yml'), 'utf8'));
const FUNCTION_KEY_MAX = 23;
const KEY_CHARS = /^[A-Za-z0-9_-]+$/;
const allKeys: Array<{ module: string; key: string }> = [];
for (const [mod, list] of Object.entries(m.modules ?? {})) for (const e of Array.isArray(list) ? list : []) if (e && typeof e === 'object' && typeof (e as { key?: unknown }).key === 'string') allKeys.push({ module: mod, key: (e as { key: string }).key });

describe('manifest module keys', () => {
  it('every function key is at most 23 characters (forge lint: Function key too long)', () => {
    const fns = allKeys.filter((k) => k.module === 'function');
    expect(fns.length).toBeGreaterThan(0);
    for (const f of fns) expect(f.key.length, `${f.key} is ${f.key.length} characters`).toBeLessThanOrEqual(FUNCTION_KEY_MAX);
  });
  it('every module key uses only letters, digits, hyphen and underscore, and keys are unique per module type', () => {
    for (const k of allKeys) expect(k.key, `${k.module}:${k.key}`).toMatch(KEY_CHARS);
    expect(new Set(allKeys.map((k) => `${k.module}:${k.key}`)).size).toBe(allKeys.length);
  });
  it('every function referenced by a trigger, consumer or module exists, so a rename cannot leave a dangling reference', () => {
    const fnKeys = new Set(allKeys.filter((k) => k.module === 'function').map((k) => k.key));
    const refs: string[] = [];
    for (const [mod, list] of Object.entries(m.modules ?? {})) for (const e of Array.isArray(list) ? list : []) { const f = (e as { function?: unknown }).function; if (typeof f === 'string' && mod !== 'function') refs.push(f); }
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(fnKeys.has(r), r).toBe(true);
  });
});
