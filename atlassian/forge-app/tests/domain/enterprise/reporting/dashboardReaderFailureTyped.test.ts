/**
 * P2 silent-failure fix (dashboardService safe#1): a throwing reader is a typed outcome, never a silent default.
 *  - the exceptions overlay read failing must not render risk rows as if no risk were accepted (risks => ERROR READER_FAILED)
 *  - the exportable-run read failing must not say "no run to export" (code READER_FAILED, unknown text)
 */
import { describe, it, expect } from 'vitest';
import { buildGovernanceDashboard } from '../../../../src/domain/enterprise/reporting/dashboardService';
import { UNAVAILABLE_CAMPAIGNS, UNAVAILABLE_DECISIONS, NO_GOVERNANCE_EXPORT } from '../../../../src/domain/enterprise/reporting/readerPorts';

const NOW = Date.parse('2026-12-10T00:00:00Z');
const gate = (d: { allow: boolean }) => (d.allow ? null : { status: 'DENIED' as const, reason: 'NOT_ADMINISTRATOR' as const });
const auth = { campaigns: { allow: true, capability: 'VIEW_CAMPAIGNS' }, audit: { allow: true, capability: 'VIEW_AUDIT_HISTORY' } } as never;
const evidence = (over: Record<string, unknown> = {}) => ({
  recentSnapshots: async () => ({ snapshots: [], historyTruncated: false }),
  retentionOfLatestRun: async () => null,
  latestExportableRun: async () => 'run-1',
  ...over,
});
const build = (ports: Record<string, unknown>) => buildGovernanceDashboard({ evidence: evidence(), collection: { health: async () => null }, campaigns: UNAVAILABLE_CAMPAIGNS, decisions: UNAVAILABLE_DECISIONS, governanceExport: NO_GOVERNANCE_EXPORT, ...ports } as never, auth, gate as never, NOW);

describe('dashboard reader failures are typed outcomes', () => {
  it('healthy path: export available, risks OK', async () => {
    const b = await build({});
    expect(b.data.exportAvailability).toMatchObject({ available: true, runRef: 'run-1' });
    expect((b.data.exportAvailability as { code?: string }).code).toBeUndefined();
  });
  it('latestExportableRun throwing is READER_FAILED, not "nothing to export"', async () => {
    const b = await build({ evidence: evidence({ latestExportableRun: async () => { throw new Error('kv down'); } }) });
    expect(b.data.exportAvailability).toMatchObject({ available: false, runRef: null, code: 'READER_FAILED' });
    expect(b.data.exportAvailability.text).toMatch(/could not be determined/);
  });
  it('no exportable run stays the plain unavailable text without a failure code', async () => {
    const b = await build({ evidence: evidence({ latestExportableRun: async () => null }) });
    expect(b.data.exportAvailability).toMatchObject({ available: false, runRef: null });
    expect((b.data.exportAvailability as { code?: string }).code).toBeUndefined();
  });
  it('exceptions read failing on the overlay pass makes risks ERROR READER_FAILED, never rows without the overlay', async () => {
    let calls = 0;
    const decisions = { ...UNAVAILABLE_DECISIONS, exceptions: async () => { calls++; if (calls > 1) throw new Error('kv down'); return { available: true as const, value: { rows: [], expiryWarningDays: 14 } }; } };
    const b = await build({ decisions });
    expect(calls).toBeGreaterThan(1);
    expect(b.input.risks).toMatchObject({ status: 'ERROR', code: 'READER_FAILED' });
  });
});
