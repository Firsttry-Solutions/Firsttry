/**
 * Vitest global setup file
 * 
 * Registers mocks for modules that are not available in the test environment
 * but are required by source code (like @forge/api which comes from Forge CLI).
 */

import { vi } from 'vitest';

// Mock @forge/api globally for all tests (supports both import and require)
vi.mock('@forge/api', () => {
  // Create mockable functions
  const createMockRequestJira = () => vi.fn().mockResolvedValue({
    status: 200,
    ok: true,
    json: async () => ({}),
  });

  const createMockFetch = () => vi.fn().mockResolvedValue({
    status: 200,
    ok: true,
    json: async () => ({}),
  });

  const createMockStorageFn = () => vi.fn().mockResolvedValue(undefined);

  // Create comprehensive mock storage object
  const createMockStorage = () => ({
    get: createMockStorageFn(),
    set: createMockStorageFn(),
    delete: createMockStorageFn(),
    getRecordCache: vi.fn().mockResolvedValue(undefined),
    setRecordCache: vi.fn().mockResolvedValue(undefined),
    deleteRecordCache: vi.fn().mockResolvedValue(undefined),
  });

  // API object with chainable methods
  const api = {
    asUser: vi.fn(() => ({
      requestJira: createMockRequestJira(),
      fetch: createMockFetch(),
      requestStorage: vi.fn((callback) => callback(createMockStorage())),
      ...createMockStorage(),
    })),
    asApp: vi.fn(() => ({
      requestJira: createMockRequestJira(),
      fetch: createMockFetch(),
      requestStorage: vi.fn((callback) => callback(createMockStorage())),
      ...createMockStorage(),
    })),
    requestJira: createMockRequestJira(),
    fetch: createMockFetch(),
    storage: createMockStorage(),
  };

  // Scheduled object for scheduled handlers
  const scheduled = {
    on: vi.fn(),
    run: vi.fn(),
  };

  // Storage object
  const storage = {
    get: createMockStorageFn(),
    set: createMockStorageFn(),
    delete: createMockStorageFn(),
  };

  return {
    default: api,
    api,
    scheduled,
    storage,
  };
});

// Helper for resetting all mocks between tests
export function resetAllMocks() {
  vi.clearAllMocks();
}

// Default @forge/kvs mock for suites that predate the KVS retention work: it delegates to whatever @forge/api storage mock the suite
// installed, so snapshot reads and writes stay visible to the suite's own in-memory store. TTL and expiry metadata are not simulated here;
// tests/retention/retention.test.ts installs its own mock that does.
vi.mock('@forge/kvs', async () => {
  const mod: any = await import('@forge/api');
  const st = () => (mod.storage ?? mod.default?.storage);
  const kvs = {
    get: async (k: string, o?: unknown) => { const v = await st().get(k); if (v === undefined || v === null) return undefined; return o ? { value: v } : v; },
    set: async (k: string, v: unknown) => { await st().set(k, v); },
    delete: async (k: string) => { await st().delete(k); },
    query: () => {
      const q: any = { where: () => q, limit: () => q, cursor: () => q, getMany: async () => ({ results: [], nextCursor: undefined }) };
      return q;
    },
  };
  return { kvs, default: kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x } };
});
