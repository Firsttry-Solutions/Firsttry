/**
 * UNMOCKED query contract: listByPrefix drives the REAL @forge/kvs SDK (real KvsImpl, real StorageApi, real WhereConditions.beginsWith)
 * against a wire-level stand-in for the KVS HTTP API, so the request actually sent to the platform is inspected. The legacy
 * storage.query().where('key', startsWith(...)) sent STARTS_WITH; in KVS the same prefix match is BEGINS_WITH with a single value.
 * (A previous version used the legacy startsWith condition against the legacy query builder.) Not a Forge call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { installKvsWire } from '../__mocks__/kvs-wire-emulator';

// vitest.setup.ts replaces @forge/kvs with a fake for every test. This file deliberately swaps the REAL SDK back in.
vi.mock('@forge/kvs', async () => await vi.importActual('@forge/kvs'));
import { listByPrefix } from '../../src/infra/list_by_prefix';
import { WhereConditions } from '@forge/kvs';

let wire: ReturnType<typeof installKvsWire>;
beforeEach(() => { wire = installKvsWire(); });
afterEach(() => { wire.restore(); });

describe('listByPrefix against the real @forge/kvs query builder', () => {
  it('sends BEGINS_WITH with a single value, limit 100, and follows the cursor (sent as "after")', async () => {
    for (let i = 0; i < 250; i++) wire.seedLegacy(`p:${String(i).padStart(3, '0')}`, i);
    wire.seedLegacy('q:other', 'x');
    const out = await listByPrefix('p:');
    expect(out).toHaveLength(250);
    expect(out.every((r) => r.key.startsWith('p:'))).toBe(true);
    expect(out[0]).toEqual({ key: 'p:000', value: 0 });
    const queries = wire.requests.filter((r) => r.path === '/api/v1/query');
    expect(queries).toHaveLength(3);
    for (const q of queries) {
      expect(q.body.where).toEqual([{ property: 'key', condition: 'BEGINS_WITH', values: ['p:'] }]);
      expect(q.body.limit).toBe(100);
    }
    expect(queries[0].body.after).toBeUndefined();
    expect(queries[1].body.after).toBe('p:099');
    expect(queries[2].body.after).toBe('p:199');
  });
  it('the condition helper used is the KVS beginsWith clause, never the legacy STARTS_WITH', () => {
    expect(JSON.stringify(WhereConditions.beginsWith('x'))).toContain('BEGINS_WITH');
    expect(JSON.stringify(WhereConditions.beginsWith('x'))).not.toContain('STARTS_WITH');
  });
});
