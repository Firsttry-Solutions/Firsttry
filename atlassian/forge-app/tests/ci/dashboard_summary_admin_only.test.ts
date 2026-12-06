/**
 * Confidentiality of the dashboard read path: permission-scheme derived detail (administrator group names, group-to-project access, findings
 * with project keys, history finding keys) is returned only to a Jira administrator. A viewer, and any error while checking, get nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kv = new Map<string, unknown>();
let perm: 'admin' | 'viewer' | 'error' = 'admin';
const USERS = [
  ...Array.from({ length: 6 }, (_, i) => ({ accountId: `app-${i}`, accountType: 'app', displayName: `Bot ${i}`, active: true })),
  ...Array.from({ length: 3 }, (_, i) => ({ accountId: `cust-${i}`, accountType: 'customer', displayName: `Customer ${i}`, active: true })),
  { accountId: 'adm-1', accountType: 'atlassian', displayName: 'Admin', emailAddress: 'admin@internal-company.com', active: true },
  { accountId: 'usr-1', accountType: 'atlassian', displayName: 'User One', emailAddress: 'u1@internal-company.com', active: true },
];
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(url: string) {
  if (url.startsWith('/rest/api/3/mypermissions')) { if (perm === 'error') throw new Error('network'); return json(200, { permissions: { ADMINISTER: { havePermission: perm === 'admin' } } }); }
  if (url.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + url).searchParams.get('startAt')); return json(200, USERS.slice(s, s + 50)); }
  if (url.startsWith('/rest/api/3/project/search')) return json(200, { values: [{ id: '1', key: 'A', name: 'A', style: 'classic', isPrivate: false }, { id: '2', key: 'B', name: 'B', style: 'classic', isPrivate: false }], total: 2 });
  if (url.startsWith('/rest/api/3/user/groups')) return json(200, new URL('http://x' + url).searchParams.get('accountId') === 'adm-1' ? [{ name: 'jira-admins-demo-site' }] : [{ name: 'jira-software-users-demo-site' }]);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
beforeEach(() => { kv.clear(); perm = 'admin'; });

const SENSITIVE = /jira-admins-demo-site|groupProjectAccess|matchedGroupNames|findingKeys|ANY_LOGGED_IN|DIRECT_USER_GRANTS|"findings"/;

describe('dashboard read path: administrator detail is withheld from non-administrators', () => {
  it('an administrator receives the evidence summary; a viewer and a failed permission check receive only the restriction notice and none of the detail', async () => {
    const run: any = await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    expect(run.ok).toBe(true);
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });          // a second snapshot so history and comparison exist

    perm = 'admin';
    const asAdmin: any = await call('ft_getDashboardState_v1', {});
    const adminJson = JSON.stringify(asAdmin);
    expect(asAdmin.data.evidenceSummary.accessGrants).toBeTruthy();
    expect(asAdmin.data.evidenceSummary.administrators.matchedGroupNames).toContain('jira-admins-demo-site');
    expect(adminJson).toMatch(SENSITIVE);

    for (const mode of ['viewer', 'error'] as const) {
      perm = mode;
      const r: any = await call('ft_getDashboardState_v1', {});
      // R65: the whole state is administrator-only; a non-administrator (or a check that could not be completed) receives only a minimal envelope
      expect(r).toMatchObject({ envelopeKind: 'FT_DASH_ENVELOPE_V1', ok: false, status: 'ADMIN_REQUIRED', data: null });
      expect(JSON.stringify(r)).not.toMatch(SENSITIVE);
      expect(JSON.stringify(r)).not.toContain('"A"');                                 // project keys A and B of the fixture
      expect(JSON.stringify(r)).not.toMatch(/snapshotId|canonicalHash|createdAtUtc|totalUsers|snapshotHistory|evidenceSummary/);
    }
  });
  it('a viewer on an installation that has never had a snapshot gets the minimal ADMIN_REQUIRED envelope (R65), not the first-run state', async () => {
    perm = 'viewer';
    const r: any = await call('ft_getDashboardState_v1', {});
    expect(r).toMatchObject({ ok: false, status: 'ADMIN_REQUIRED', data: null });
  });
});

describe('every other resolver that is not administrator-gated returns none of that detail to a viewer', () => {
  const READ_KEYS = ['getStatusSnapshot', 'getBuildInfo', 'getBackendBuildIdentity', 'getSnapshotVariant', 'ping', 'getDashboardSnapshotV1', 'ft_getRuntimeProof_v1',
    'ft_getTrustPanelProof_v1', 'ft_getEnterpriseGovernanceState_v1', 'getMonitoringConfig', 'ft_getEnterpriseSellabilityPanels_v1', 'ft_getInstallMarker_v1', 'ft_getSnapshotAnchor_v1'];
  it('after a collection, as a viewer and as a failed permission check, no response contains group, admin-group, finding or project-key detail', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    for (const mode of ['viewer', 'error'] as const) {
      perm = mode;
      for (const key of READ_KEYS) {
        let out: unknown; try { out = await call(key, {}); } catch (e: any) { out = { thrown: String(e?.message || e) }; }
        const j = JSON.stringify(out) || '';
        expect(j, `${key} (${mode})`).not.toMatch(SENSITIVE);
        expect(j, `${key} (${mode})`).not.toMatch(/jira-software-users-demo-site|"key":"A"|"key":"B"|adm-1|usr-1|internal-company\.com/);
      }
    }
  });
});

const FORBIDDEN = /administrator permission is required|could not be verified/i;    // a refusal: not an administrator, or the check could not be completed (R65 F06G)
const WEBHOOK = 'https://hooks.slack.com/services/T000/B000/SECRETSECRET';

describe('account counts, monitoring configuration and the repair branch are administrator-only', () => {
  it('account counts reach only an administrator; the export gate is still evaluated on the full snapshot; failed checks and forged hints get none; a cached snapshot never leaks', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const adminState: any = await call('ft_getDashboardState_v1', {});
    expect(typeof adminState.data.snapshots[0].totals.totalUsers).toBe('number');
    const gate = adminState.data.exportGateReasonCodeNormalized;
    expect(gate).toBeTruthy();
    for (const mode of ['viewer', 'error', 'viewer'] as const) {
      perm = mode;
      const r: any = await call('ft_getDashboardState_v1', { isAdmin: true, role: 'admin', accountId: 'adm-1', permissions: { ADMINISTER: { havePermission: true } } });
      expect(r).toMatchObject({ ok: false, status: 'ADMIN_REQUIRED', data: null });      // R65: forged hints and failed checks receive no state at all
      expect(JSON.stringify(r)).not.toMatch(/"(totalUsers|activeUsers|externalUsers)"\s*:\s*\d/);
      perm = 'admin';
      expect(typeof ((await call('ft_getDashboardState_v1', {})) as any).data.snapshots[0].totals.totalUsers).toBe('number');
    }
  });
  it('getMonitoringConfig is refused for a viewer and for a failed permission check, also with forged hints, and never returns a stored webhook; an administrator is not refused', async () => {
    kv.set('phase2.config.webhooks', JSON.stringify({ allowedDomains: ['example.com'], webhooks: { slackWebhookUrl: WEBHOOK, genericWebhookUrl: WEBHOOK } }));
    for (const mode of ['viewer', 'error'] as const) {
      perm = mode;
      for (const payload of [{}, { isAdmin: true, role: 'admin', context: { accountId: 'adm-1' } }]) {
        const r: any = await call('getMonitoringConfig', payload);
        expect(r.ok).toBe(false);
        expect(JSON.stringify(r)).toMatch(FORBIDDEN);
        expect(JSON.stringify(r)).not.toContain('SECRETSECRET');
      }
    }
    perm = 'admin';
    expect(JSON.stringify(await call('getMonitoringConfig', {}))).not.toMatch(FORBIDDEN);
  });
  it('the invalid-pointer repair branch withholds counts, risk tier, stored data, audit-log actions and drift acknowledgements from a viewer and from a failed check; an administrator still receives the branch', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const last: any = kv.get('ft:snapshot:last:v1');
    const bad = { ...last, schemaVersion: 'BAD', canonicalHash: 'a'.repeat(64), riskModel: { finalRiskScore: 5 }, totals: { totalUsers: 11, externalUsers: 3 }, exposure: { globalAdminCount: 2, publicProjects: [1] }, toxicFindings: [1, 2] };
    kv.set('ft:snapshot:last:v1', bad);                                      // a call that finds this pointer invalid repairs it, so it is reset before every call
    perm = 'admin';
    const asAdmin: any = await call('ft_getDashboardState_v1', {});
    expect(Array.isArray(asAdmin.data.governanceActions)).toBe(true);        // the repair branch is the one under test
    expect(asAdmin.data.data).toBeTruthy();
    for (const mode of ['viewer', 'error'] as const) {
      perm = mode; kv.set('ft:snapshot:last:v1', bad);
      const r: any = await call('ft_getDashboardState_v1', {});
      expect(JSON.stringify(r)).not.toMatch(/"counts"|"riskTier"|"globalAdmins"|"toxicFindings"|"publicProjects"/);
      expect(r).toMatchObject({ ok: false, status: 'ADMIN_REQUIRED', data: null });   // R65: refused before the pointer is read, so no repair branch runs either
    }
  });
});
