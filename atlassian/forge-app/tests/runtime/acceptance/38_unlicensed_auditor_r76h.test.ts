/**
 * R76H: authenticated-but-UNLICENSED auditor context (jira:globalPage `unlicensedAccess: [unlicensed]`, optional candidate) through the REAL registry and auditor guard, synthetic actors.
 * Context facts (DOCUMENTED, access-to-forge-apps-for-unlicensed-users, updated 5 Nov 2026): `context.accountType` is licensed|unlicensed|anonymous|customer; anonymous callers have accountId `unidentified`;
 * no `license` context field is documented for unlicensed users. The guard must (a) never trust client claims, (b) still require a valid in-scope grant, (c) refuse anonymous/customer/`unidentified`.
 * Label: LOCALLY_REACHABLE (simulated context; hosted behaviour UNPROVEN).
 */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';
import { request, CLOUD_B } from '../../support/enterprise/runtime.mts';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;
async function setup() {
  const w = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a; const now = () => a.rt.ports.clock.nowMs();
  const admin = async (key: string, payload: Record<string, unknown> = {}) => { a.transport.script = 'ADMIN'; return a.call(key, payload, { accountId: 'SYN_admin' }); };
  /** a resolver call as a given platform context: accountType/licence are SERVER context fields; `payload` is client data. */
  const as = async (key: string, o: { accountId?: string | null; accountType?: string; license?: unknown; payload?: Record<string, unknown>; cloudId?: string | null; top?: Record<string, unknown> } = {}) => {
    const req = request({ payload: o.payload ?? {}, accountId: o.accountId === undefined ? 'SYN_auditor' : o.accountId, ...(o.cloudId !== undefined ? { cloudId: o.cloudId } : {}), ...(o.top ? { top: o.top } : {}), ...('license' in o ? { license: o.license } : {}) });
    if (o.accountType !== undefined) (req.context as Record<string, unknown>).accountType = o.accountType;
    a.transport.script = 'NOT_ADMIN';
    try { const r = await a.rt.world.runUi(() => a.defs[key](req), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(r.status); return r.value as any; } finally { a.transport.script = 'ADMIN'; }
  };
  const grant = (over: Record<string, unknown> = {}) => admin('ft_auditorGrant_v1', { requestId: rid('grant'), accountId: 'SYN_auditor', classes: ['SNAPSHOTS'], expiresAtUtc: iso(now() + 10 * DAY), ...over });
  return { a, now, admin, as, grant, advance: (ms: number) => a.rt.world.advance(ms) };
}
const READ = ['ft_auditorMyAccess_v1', 'ft_auditorSnapshots_v1', 'ft_auditorPacks_v1', 'ft_auditorAudit_v1', 'ft_auditorDecisions_v1', 'ft_auditorRemediation_v1', 'ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'];

describe('authenticated unlicensed auditor: a valid grant is still required and is enough', () => {
  it('unlicensed + grant: allowed for the granted class, with NO licence field and accountType unlicensed; a class outside the grant is refused; admin keys stay refused', async () => {
    const s = await setup(); expect(await s.grant()).toMatchObject({ ok: true });
    const u = { accountType: 'unlicensed' };
    expect(await s.as('ft_auditorMyAccess_v1', u)).toMatchObject({ ok: true, data: { grants: [{ grantId: 'ag_1', state: 'ACTIVE', exportAllowed: false }] } });
    expect(await s.as('ft_auditorSnapshots_v1', u)).toMatchObject({ ok: true });
    expect(await s.as('ft_auditorRemediation_v1', u)).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    for (const k of ['ft_auditorGrant_v1', 'ft_auditorRevoke_v1', 'ft_auditorGrantList_v1', 'ft_auditorScopeReduce_v1', 'ft_assignRole_v1', 'ft_exportOpen_v1', 'ft_startCollectionJob_v1']) expect(await s.as(k, u), k).toMatchObject({ ok: false, status: 'FORBIDDEN' });
  }, 120000);

  it('unlicensed WITHOUT a grant, and an unlicensed person with another person\'s grant: the same generic refusal on every auditor key; zero writes', async () => {
    const s = await setup(); await s.grant(); const w0 = s.a.rt.writes();
    for (const k of READ) { expect(await s.as(k, { accountId: 'SYN_unlicensed_stranger', accountType: 'unlicensed' }), k).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' }); }
    expect(s.a.rt.writes() - w0).toBe(0);
  }, 120000);

  it('expired, revoked, other installation, reduced scope: the unlicensed viewer gets exactly what a licensed viewer would', async () => {
    const s = await setup(); await s.grant({ classes: ['SNAPSHOTS', 'PACKS'], exportAllowed: false }); const u = { accountType: 'unlicensed' };
    expect(await s.as('ft_auditorSnapshots_v1', { ...u, cloudId: CLOUD_B })).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    expect(await s.admin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', classes: ['PACKS'] })).toMatchObject({ ok: true });
    expect(await s.as('ft_auditorSnapshots_v1', u)).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
    expect(await s.admin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_2' })).toMatchObject({ ok: true });
    expect(await s.as('ft_auditorPacks_v1', u)).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    const t = await setup(); await t.grant({ expiresAtUtc: iso(t.now() + DAY) }); await t.advance(2 * DAY);
    expect(await t.as('ft_auditorSnapshots_v1', u)).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_EXPIRED' });
  }, 120000);
});

describe('anonymous, customer and spoofed contexts are always refused', () => {
  it('no accountId, accountId `unidentified`, accountType anonymous or customer: refused on every auditor key even though a grant exists', async () => {
    const s = await setup(); await s.grant(); const w0 = s.a.rt.writes();
    for (const who of [{ accountId: null }, { accountId: 'unidentified' }, { accountId: 'unidentified', accountType: 'anonymous' }, { accountId: 'SYN_auditor', accountType: 'anonymous' }, { accountId: 'SYN_auditor', accountType: 'customer' }]) {
      for (const k of READ) expect(await s.as(k, who), `${JSON.stringify(who)} ${k}`).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    }
    expect(s.a.rt.writes() - w0).toBe(0);
  }, 120000);

  it('an administrator cannot grant the anonymous placeholder (it would turn every anonymous visitor into the auditor)', async () => {
    const s = await setup(); expect(await s.grant({ accountId: 'unidentified' })).toMatchObject({ ok: false, reasons: ['ACCOUNT_INVALID'] });
    expect((await s.admin('ft_auditorGrantList_v1')).data.grants).toHaveLength(0);
  }, 120000);

  it('client claims are never trusted: accountType, accountId, licence, tenant or scope in the payload or top level change nothing', async () => {
    const s = await setup(); await s.grant();
    const lies = { accountId: 'SYN_auditor', accountType: 'licensed', license: { active: true }, tenantId: 'x', cloudId: 'x', classes: ['REMEDIATION_HISTORY'], role: 'ADMIN' };
    const r = await s.as('ft_auditorRemediation_v1', { accountId: 'SYN_stranger', accountType: 'unlicensed', payload: lies, top: lies });
    expect(r).toMatchObject({ ok: false, debugCode: 'AUDITOR_ACCESS_REQUIRED' });
    expect(await s.as('ft_auditorSnapshots_v1', { accountId: 'SYN_stranger', accountType: 'unlicensed', top: { accountId: 'SYN_auditor' }, payload: { accountId: 'SYN_auditor' } })).toMatchObject({ ok: false });
  }, 120000);

  it('negative control: the same grant for the same person IS honoured as unlicensed (so the refusals above are the guard, not a broken fixture)', async () => {
    const s = await setup(); await s.grant(); expect(await s.as('ft_auditorSnapshots_v1', { accountType: 'unlicensed', license: undefined })).toMatchObject({ ok: true });
  }, 120000);
});
