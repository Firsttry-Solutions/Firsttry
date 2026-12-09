/** Shared builders for the Lane 1 enterprise contract tests. Synthetic values only; no real identifiers. */
import { createHmac } from 'crypto';

export const DATASETS = ['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes'] as const;

export const completeCoverage = (over: Record<string, unknown> = {}): any => ({
  legacy: false,
  overall: 'COMPLETE',
  datasets: { accounts: 'COMPLETE', projects: 'COMPLETE', projectSchemeMapping: 'COMPLETE', projectRoles: 'COMPLETE', permissionSchemes: 'COMPLETE' },
  projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID',
  historyTruncated: false,
  projectIdentityPresent: true,
  ...over,
});

export const coverageWith = (dataset: string, state: string, over: Record<string, unknown> = {}): any => {
  const c = completeCoverage(over);
  c.datasets = { ...c.datasets, [dataset]: state };
  const rank: Record<string, number> = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
  c.overall = Object.values(c.datasets as Record<string, string>).reduce((w, s) => (rank[s] > rank[w] ? s : w), 'COMPLETE');
  return c;
};

export const mkRef = (over: Record<string, unknown> = {}): any => ({
  snapshotId: '1764583200000',
  contentHash: 'a'.repeat(64),
  hashKind: 'CANONICAL_HASH',
  evidenceSchemaVersion: 'ecl.snapshot@1',
  collectionContext: 'ADMIN_INITIATED',
  collectedAtUtc: '2026-12-01T10:00:00.000Z',
  coverage: completeCoverage(),
  ...over,
});

/** Test HMAC: the secret lives inside this closure, exactly like a real provider would hold it. */
export const testHmac = (secret = 'unit-test-secret-not-real') => ({ hmacSha256Hex: (m: string) => createHmac('sha256', secret).update(m, 'utf8').digest('hex') });

/** Shapes of Atlassian identifiers used ONLY as hostile inputs; never stored. */
export const RAW_ACCOUNT_IDS = ['5b10ac8d82e05b22cc7d4ef5', '557058:f58131cb-b67d-4c39-b654-b7bd8b0bd5a8', '712020:0a1b2c3d-1111-2222-3333-444455556666'];
export const RAW_EMAIL = 'jane.doe@example.com';
