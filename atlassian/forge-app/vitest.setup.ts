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

// Default @forge/kvs mock for suites that predate the KVS work: a faithful fake (tests/__mocks__/kvs-fake.ts) whose records live in whatever
// @forge/api storage mock the suite installed, so snapshot reads and writes stay visible to the suite's own in-memory store.
vi.mock('@forge/kvs', async () => {
  const mod: any = await import('@forge/api');
  const { createFakeKvs } = await import('./tests/__mocks__/kvs-fake');
  const { unguardedClient } = await import('./src/infra/storageWriteGuard');   // R77: the fake persists INTO the storage mock; that internal hop is not a product write
  const fake = createFakeKvs(() => unguardedClient(mod.storage ?? mod.default?.storage));
  return { kvs: fake.kvs, default: fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME', CREATED_AT: 'CREATED_AT', UPDATED_AT: 'UPDATED_AT' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: fake.Filter, FilterConditions: fake.FilterConditions };
});

// S1b (documented test seam, class D fixtures): the downstream remediation flows (auto-verification, human list, lifecycle, governance workflows) are exercised on fixtures that
// carry NO execution-time attestation, so the real server-derived authority basis would (correctly) keep every verification pending. For those flows the basis is simulated as
// established, exactly like a future attested port would deliver it. Tests of the real derivation and of the refusal set `globalThis.__FT_REAL_AUTHORITY_BASIS__ = true`
// before importing, and assert the pending outcome on the real ports.
vi.mock('./src/infra/enterprise/evidenceAuthorityBasis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./src/infra/enterprise/evidenceAuthorityBasis')>();
  return {
    ...actual,
    authorityBasisOfLoaded: (sharded: boolean, manifests: Parameters<typeof actual.authorityBasisOfLoaded>[1]) =>
      (globalThis as { __FT_REAL_AUTHORITY_BASIS__?: boolean }).__FT_REAL_AUTHORITY_BASIS__ === true ? actual.authorityBasisOfLoaded(sharded, manifests) : { established: true, gaps: [] },
  };
});
