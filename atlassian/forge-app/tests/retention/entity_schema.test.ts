/** Root cause of the hosted lease failure: a Custom Entity `integer` is 32-bit, epoch milliseconds are not. The fake now enforces manifest types. */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse } from 'yaml';
import { validateEntityValue } from '../__mocks__/kvs-fake';

const m: any = parse(fs.readFileSync(path.resolve(__dirname, '../../manifest.yml'), 'utf8'));
const lock = (m.app.storage.entities as any[]).find((e) => e.name === 'ftlock');

describe('custom entity attribute types', () => {
  it('the hosted failure is reproduced: epoch milliseconds cannot be stored in the retired integer attributes', () => {
    expect(() => validateEntityValue('ftlock', { acquiredMs: Date.now() })).toThrow('Data type for property "acquiredMs" is defined as "integer"');
    expect(() => validateEntityValue('ftlock', { expiresAtMs: Date.now() + 120_000 })).toThrow(/"integer"/);
  });
  it('the lease attributes that hold epoch milliseconds are floats, and a small generation is an integer', () => {
    expect(lock.attributes.acquiredAt.type).toBe('float');
    expect(lock.attributes.expiresAt.type).toBe('float');
    expect(lock.attributes.generation.type).toBe('integer');
    expect(() => validateEntityValue('ftlock', { owner: 'o', generation: 41, acquiredAt: Date.now(), expiresAt: Date.now() + 120_000, purpose: 'collect' })).not.toThrow();
  });
  it('no integer attribute of any declared entity is named like a timestamp except the retired, never-written pair', () => {
    const offenders: string[] = [];
    for (const e of m.app.storage.entities) for (const [k, v] of Object.entries(e.attributes) as any) if (v.type === 'integer' && /(ms|time|at|utc|epoch)$/i.test(k) && !(e.name === 'ftlock' && ['acquiredMs', 'expiresAtMs'].includes(k))) offenders.push(`${e.name}.${k}`);
    expect(offenders).toEqual([]);
  });
  it('the 32-bit bound itself is enforced', () => {
    expect(() => validateEntityValue('ftlock', { generation: 2147483647 })).not.toThrow();
    expect(() => validateEntityValue('ftlock', { generation: 2147483648 })).toThrow();
    expect(() => validateEntityValue('ftlock', { generation: 1.5 })).toThrow();
  });
});
