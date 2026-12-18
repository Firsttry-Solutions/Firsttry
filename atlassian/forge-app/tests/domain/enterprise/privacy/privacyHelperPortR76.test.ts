/** R76 PRIV3: the default-OFF adapter over the privacy helper (fake helper; no network, no scope). */
import { describe, it, expect } from 'vitest';
import { createPrivacyHelperPort, PRIVACY_REPORTING_ENABLED, closedAccounts } from '../../../../src/infra/enterprise/privacyReporting';
const A = { accountId: 'acc-1', updatedAt: '2026-12-01T00:00:00Z' }, B = { accountId: 'acc-2', updatedAt: '2026-12-01T00:00:00Z' };
describe('privacy helper port', () => {
  it('is default OFF', () => expect(PRIVACY_REPORTING_ENABLED).toBe(false));
  it('never sends unknown or malformed ids and caps at 90', async () => {
    let sent: unknown[] = []; const p = createPrivacyHelperPort(async (a) => { sent = a; return []; });
    await p.report([A, { accountId: 'unknown', updatedAt: A.updatedAt }, { accountId: 'bad id!', updatedAt: A.updatedAt }, ...Array.from({ length: 120 }, (_, i) => ({ accountId: `x${i}`, updatedAt: A.updatedAt }))]);
    expect(sent).toHaveLength(90); expect(JSON.stringify(sent)).not.toContain('unknown');
    expect(await createPrivacyHelperPort(async () => { throw new Error('no'); }).report([])).toEqual({ status: 'OK', accounts: [] });
  });
  it('maps closed/updated, drops malformed rows, and any throw is UNAVAILABLE (never success)', async () => {
    const ok = await createPrivacyHelperPort(async () => [{ accountId: 'acc-1', status: 'closed' }, { accountId: 'acc-2', status: 'weird' }, { status: 'closed' }]).report([A, B]);
    expect(ok).toEqual({ status: 'OK', accounts: [{ accountId: 'acc-1', status: 'closed' }] });
    expect(closedAccounts([A, B], ok.status === 'OK' ? ok.accounts : [])).toEqual(['acc-1']);
    expect(await createPrivacyHelperPort(async () => { throw new Error('429'); }).report([A])).toEqual({ status: 'UNAVAILABLE' });
  });
});
