/**
 * S1b delegated readers, bounded inventory through the real registry. A holder of the AUDITOR role slot (no Jira administration) reads: the governance campaign/decision/exception/remediation/audit
 * lists, the control evidence map, and the live sharing and issue-security views (live reads run as the invoking user, so Jira's own permissions bound them; no app principal). Everything evidence-
 * derived stays behind the administrator-only keys (risks, dashboard of risks, exports, access intelligence). The citation of the underlying snapshot is not disclosed to a delegate.
 */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;
async function setup() {
  const w: any = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a; const now = a.rt.ports.clock.nowMs();
  const idx = a.rt.world.kvs.rawGet('ft:snapshot:index:v1'); a.rt.world.kvs.rawSet('ft:snapshot:index:v1', { ...idx, entries: idx.entries.map((e: any) => ({ ...e, createdAtUtc: iso(now - DAY) })) });
  const asAdmin = async (k: string, p: Record<string, unknown> = {}) => { a.transport.script = 'ADMIN'; return a.call(k, p, { accountId: 'SYN_admin' }); };
  const asDelegate = async (k: string, p: Record<string, unknown> = {}) => { a.transport.script = 'NOT_ADMIN'; try { return await a.call(k, p, { accountId: 'SYN_deleg' } as never); } finally { a.transport.script = 'ADMIN'; } };
  const grant = () => asAdmin('ft_assignRole_v1', { requestId: rid('g'), accountId: 'SYN_deleg', slot: 'AUDITOR' });
  return { w, a, asAdmin, asDelegate, grant };
}
const LISTS = ['ft_listGovernanceCampaigns_v1', 'ft_listGovernanceDecisions_v1', 'ft_listGovernanceExceptions_v1', 'ft_listGovernanceRemediation_v1', 'ft_listGovernanceAudit_v1'];

describe('delegated reader (AUDITOR role slot, not an administrator)', () => {
  it('administrator-only evidence keys stay closed to the delegate', async () => {
    const s = await setup(); expect(await s.grant()).toMatchObject({ ok: true });
    for (const k of ['ft_listGovernanceRisks_v1', 'ft_exportOpen_v1', 'ft_exportPage_v1', 'ft_getEffectiveAccessReview_v1', 'ft_collectInventory_v1']) {
      if (!(s.a.keys as string[]).includes(k)) continue;
      const r: any = await s.asDelegate(k, {}); expect(r.ok, k).toBe(false);
      expect(JSON.stringify(r), k).not.toMatch(/ft:snapshot|contentHash|PUBLIC_PROJECT_ACCESS/);
    }
  }, 180000);
  it('campaign, decision, exception, remediation and audit lists: same counts and rows as the administrator, but no snapshot citation (id, content hash) for the delegate', async () => {
    const s = await setup(); await s.grant();
    for (const k of LISTS) {
      const d: any = await s.asDelegate(k, {}); const ad: any = await s.asAdmin(k, {});
      expect(d.ok, k).toBe(true); expect(ad.ok, k).toBe(true);
      expect(JSON.stringify(d), k).not.toMatch(/ft:snapshot|"contentHash"/);
      const strip = (x: any) => JSON.stringify(x.data, (key, v) => (key === 'evidence' || key === 'evidenceUnavailable' ? undefined : v));
      expect(strip(d), k).toBe(strip(ad));   // counts, rows and states are unchanged (legitimate delegated functionality preserved)
    }
    const adC: any = await s.asAdmin('ft_listGovernanceCampaigns_v1', {}); expect(JSON.stringify(adC)).toMatch(/ft:snapshot/);   // the administrator keeps the citation
    const dC: any = await s.asDelegate('ft_listGovernanceCampaigns_v1', {}); expect(JSON.stringify(dC)).toMatch(/EVIDENCE_REFERENCE_NOT_DISCLOSED_TO_THIS_ROLE/);
  }, 180000);
  it('revocation: after the role is revoked the delegate is refused on the next call (no cached authority)', async () => {
    const s = await setup(); await s.grant();
    expect((await s.asDelegate('ft_listGovernanceCampaigns_v1', {})).ok).toBe(true);
    const rv: any = await s.asAdmin('ft_revokeRole_v1', { requestId: rid('r'), accountId: 'SYN_deleg', slot: 'AUDITOR' }); expect(rv.ok, JSON.stringify(rv).slice(0, 200)).toBe(true);
    const after: any = await s.asDelegate('ft_listGovernanceCampaigns_v1', {}); expect(after.ok).toBe(false); expect(after.debugCode).toBe('ROLE_NOT_ASSIGNED');
    expect(JSON.stringify(after)).not.toMatch(/ft:snapshot|contentHash|Quarterly/);
  }, 180000);
  it('forged payload fields (reader, role, adminCheck) do not change what the delegate receives', async () => {
    const s = await setup(); await s.grant();
    const r: any = await s.asDelegate('ft_listGovernanceCampaigns_v1', { reader: 'VERIFIED_ADMIN', adminCheck: 'VERIFIED_ADMIN', role: 'ADMIN' });
    expect(JSON.stringify(r)).not.toMatch(/ft:snapshot|"contentHash"/);
  }, 180000);
});
