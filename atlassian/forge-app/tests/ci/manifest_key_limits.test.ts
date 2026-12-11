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

describe('manifest storage entities (forge lint: "Storage entity named index must include exactly one range attribute")', () => {
  const entities: Array<{ name: string; attributes: Record<string, unknown>; indexes?: Array<{ name: string; range?: string[]; partition?: string[] }> }> = m.app?.storage?.entities ?? m.storage?.entities ?? [];
  it('declares entities, at most 20, with at most 50 attributes and at most 7 indexes each', () => {
    expect(entities.length).toBeGreaterThan(0); expect(entities.length).toBeLessThanOrEqual(20);
    for (const e of entities) { expect(Object.keys(e.attributes).length, e.name).toBeLessThanOrEqual(50); expect((e.indexes ?? []).length, e.name).toBeLessThanOrEqual(7); }
  });
  it('every index has exactly one range attribute that the entity declares, and unique names', () => {
    expect(entities.flatMap((e) => e.indexes ?? []).length).toBeGreaterThanOrEqual(2);
    for (const e of entities) {
      const names = (e.indexes ?? []).map((i) => i.name); expect(new Set(names).size, e.name).toBe(names.length);
      for (const i of e.indexes ?? []) {
        expect(Array.isArray(i.range) && i.range.length === 1, `${e.name}.${i.name} needs exactly one range attribute`).toBe(true);
        for (const a of [...(i.range ?? []), ...(i.partition ?? [])]) expect(Object.keys(e.attributes), `${e.name}.${i.name}: ${a}`).toContain(a);
        expect(i.name, `${e.name} index name`).toMatch(/^[A-Za-z0-9_-]+$/);
      }
    }
  });
  it('the job index is the one-attribute phase index the code queries', () => {
    const job = entities.find((e) => e.name === 'ftjob')!; expect(job.indexes).toEqual([{ name: 'by-phase', range: ['phase'] }]);
    expect(entities.find((e) => e.name === 'ftgov')!.indexes).toEqual([{ name: 'by-family', range: ['family'] }]);
  });
});
