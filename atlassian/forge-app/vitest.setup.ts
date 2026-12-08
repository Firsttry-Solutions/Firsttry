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

// Default @forge/kvs for every test (the real package needs the Forge runtime): the faithful fake over one map, emptied before each test. A test
// that needs its own view of the store declares its own vi.mock('@forge/kvs', ...), which takes precedence.
const defaultKvsStore = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@forge/kvs', async () => (await import('./tests/support/kvs_module.mts')).makeKvsModule(defaultKvsStore));
beforeEach(() => { defaultKvsStore.clear(); });
