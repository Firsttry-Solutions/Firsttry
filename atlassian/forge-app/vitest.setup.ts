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

// S1b test-integrity: REAL production authority semantics are the default for every test. A test that genuinely needs ESTABLISHED downstream evidence (an isolated downstream-flow
// test of the remediation flows: auto-verification, human list, lifecycle, governance workflows) must opt in EXPLICITLY with
// `(globalThis as any).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true` at the top of the file; tests/ci/authoritySimulationIsExplicit.test.ts pins the exact set of such files.
// The simulation replaces ONLY the derivation of the authority basis of loaded evidence; evaluateVerification, the disclosure checks and the auditor gate always run for real.
delete (globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__;
vi.mock('./src/infra/enterprise/evidenceAuthorityBasis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./src/infra/enterprise/evidenceAuthorityBasis')>();
  return {
    ...actual,
    authorityBasisOfLoaded: (sharded: boolean, manifests: Parameters<typeof actual.authorityBasisOfLoaded>[1]) =>
      (globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ === true ? { established: true, gaps: [] } : actual.authorityBasisOfLoaded(sharded, manifests),
  };
});
