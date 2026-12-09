/**
 * R76H G20 distribution/caching analysis (docs/enterprise/G20_DISTRIBUTION_AND_CACHING_R76H.md): the auditor guard path keeps NO server-side cache of grant decisions or ledger reads.
 * Real registry + real guard, synthetic actors, unlicensed account context. Label: LOCALLY_REACHABLE.
 * NOT proven here (hosted-only): whether Atlassian's front door caches invocation responses for unlicensed callers (docs: "may cache ... up to ~5 minutes"); these tests only prove that every request
 * that REACHES our function is decided on a fresh ledger read, so a cache hit on the Atlassian side is the only way a stale answer could be seen.
 */
import { describe, it, expect, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { world } from '../../support/runtime/governanceWorld.mts';
import { request } from '../../support/enterprise/runtime.mts';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;
async function setup() {
  const w = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a; const now = () => a.rt.ports.clock.nowMs();
  const admin = async (key: string, payload: Record<string, unknown> = {}) => { a.transport.script = 'ADMIN'; return a.call(key, payload, { accountId: 'SYN_admin' }); };
  const as = async (key: string, payload: Record<string, unknown> = {}) => {
    const req = request({ payload, accountId: 'SYN_auditor' }); (req.context as Record<string, unknown>).accountType = 'unlicensed';
    a.transport.script = 'NOT_ADMIN';
    try { const r = await a.rt.world.runUi(() => a.defs[key](req), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(r.status); return r.value as any; } finally { a.transport.script = 'ADMIN'; }
  };
  const grant = (over: Record<string, unknown> = {}) => admin('ft_auditorGrant_v1', { requestId: rid('grant'), accountId: 'SYN_auditor', classes: ['SNAPSHOTS', 'PACKS'], expiresAtUtc: iso(now() + 10 * DAY), ...over });
  return { a, now, admin, as, grant, advance: (ms: number) => a.rt.world.advance(ms), ledgerReads: (() => { const spy = vi.spyOn(a.auditors, 'read'); return () => spy.mock.calls.length; })() };
}

describe('no server-side caching in the auditor guard path (unlicensed context)', () => {
  it('an IDENTICAL request that succeeded is refused after revoke, after scope reduction and after expiry (byte-identical payload each time)', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS', 'PACKS'] });
    const same = {};
    expect(await s.as('ft_auditorSnapshots_v1', same)).toMatchObject({ ok: true });
    expect(await s.as('ft_auditorSnapshots_v1', same)).toMatchObject({ ok: true });
    expect(await s.admin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', classes: ['PACKS'] })).toMatchObject({ ok: true });
    expect(await s.as('ft_auditorSnapshots_v1', same)).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    expect(await s.as('ft_auditorPacks_v1', same)).toMatchObject({ ok: true });
    expect(await s.admin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_2' })).toMatchObject({ ok: true });
    expect(await s.as('ft_auditorPacks_v1', same)).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    const t = await setup(); await t.grant({ expiresAtUtc: iso(t.now() + DAY) });
    expect(await t.as('ft_auditorSnapshots_v1', same)).toMatchObject({ ok: true });
    await t.advance(2 * DAY);
    expect(await t.as('ft_auditorSnapshots_v1', same)).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_EXPIRED' });
  }, 120000);

  it('every call performs a fresh ledger read (auditor-ledger read count per call is constant and at least 1 (guard read; a repeat is never served from memory), allowed and refused alike)', async () => {
    const s = await setup(); await s.grant();
    const deltas: number[] = [];
    for (let i = 0; i < 3; i++) { const r0 = s.ledgerReads(); expect(await s.as('ft_auditorMyAccess_v1')).toMatchObject({ ok: true }); deltas.push(s.ledgerReads() - r0); }
    expect(deltas[0]).toBeGreaterThanOrEqual(1); expect(new Set(deltas).size).toBe(1);
    await s.admin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' });
    for (let i = 0; i < 2; i++) { const r0 = s.ledgerReads(); expect(await s.as('ft_auditorMyAccess_v1')).toMatchObject({ ok: false }); expect(s.ledgerReads() - r0, `refused call ${i}`).toBeGreaterThanOrEqual(1); }
  }, 120000);

  it('negative control: a grant added AFTER a refusal is honoured by the very next identical request (the refusal was not remembered)', async () => {
    const s = await setup();
    expect(await s.as('ft_auditorSnapshots_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    await s.grant();
    expect(await s.as('ft_auditorSnapshots_v1')).toMatchObject({ ok: true });
  }, 120000);

  it('export pages re-authorise per page: revoke between identical page requests refuses the next one; an identical request made after revoke is refused even though an earlier one succeeded', async () => {
    const s = await setup(); const r = await s.admin('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0391' }); const runRef = r.data.job.jobId;
    await s.grant({ classes: ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'], exportAllowed: true });
    const open = await s.as('ft_auditorExportOpen_v1', { runRef }); expect(open, JSON.stringify(open).slice(0, 200)).toMatchObject({ ok: true });
    const planHash = open.data.plan?.planHash ?? open.data.planHash; const page = { runRef, planHash, pageIndex: 0 };
    expect(await s.as('ft_auditorExportPage_v1', page)).toMatchObject({ ok: true });
    expect(await s.as('ft_auditorExportPage_v1', page)).toMatchObject({ ok: true });
    await s.admin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' });
    expect(await s.as('ft_auditorExportPage_v1', page)).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    expect(await s.as('ft_auditorExportOpen_v1', { runRef })).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    void hasher;
  }, 180000);
});
