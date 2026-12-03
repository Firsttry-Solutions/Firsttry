/**
 * Evidence accuracy and control states, end to end through the real resolvers with a Jira double that mirrors the live demo site's
 * shape (accountType app / customer / atlassian, hidden emails, admin group 'jira-admins-<site>', no 'jira-administrators' group).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kv = new Map<string, unknown>();
const USERS = [
  ...Array.from({ length: 6 }, (_, i) => ({ accountId: `app-${i}`, accountType: 'app', displayName: `Bot ${i}`, active: true })),
  ...Array.from({ length: 3 }, (_, i) => ({ accountId: `cust-${i}`, accountType: 'customer', displayName: `Customer ${i}`, active: true })),
  { accountId: 'adm-1', accountType: 'atlassian', displayName: 'Admin', emailAddress: 'admin@internal-company.com', active: true },
  { accountId: 'usr-1', accountType: 'atlassian', displayName: 'User One', emailAddress: 'u1@internal-company.com', active: true },
];
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(url: string) {
  if (url.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: true } } });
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
beforeEach(() => kv.clear());

describe('collected evidence matches the source data', () => {
  it('external users are customers only (app accounts are not external people); admins found by current group naming; public projects are NOT_EVALUATED', async () => {
    const run: any = await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    expect(run.ok).toBe(true);
    const snap: any = [...kv.entries()].find(([k]) => k.startsWith('ft:snapshot:governance:'))![1];
    expect(snap.totals.totalUsers).toBe(USERS.length);
    expect(snap.totals.externalUsers).toBe(3);                       // 3 customers, not 3 + 6 apps, not the '.com' addresses
    expect(snap.evaluation.appAccounts).toBe(6);
    expect(snap.exposure.globalAdminCount).toBe(1);                 // 'jira-admins-demo-site', not the legacy 'jira-administrators'
    expect(snap.exposure.globalAdmins).toEqual([]);                 // identifiers are never persisted (counts only)
    expect(JSON.stringify(snap)).not.toContain('adm-1');
    expect(snap.exposure.publicProjects).toEqual([]);               // isPrivate=false must not be reported as public
    expect(snap.evaluation.publicProjects).toBe('NOT_EVALUATED');
    expect(snap.toxicFindings.some((f: any) => f.ruleId === 'R_PUBLIC_PROJECTS')).toBe(false);
    expect(snap.siteId).not.toBe('jira-site-001');
    expect(snap.buildShaShort).not.toBe('abc1234');
  });
  it('the canonical hash covers nested data: changing a nested value changes the hash input', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const snap: any = [...kv.entries()].find(([k]) => k.startsWith('ft:snapshot:governance:'))![1];
    const { canonicalizeToJSON } = await import('../../src/canonicalize');
    const crypto = await import('crypto');
    const recompute = (o: any) => crypto.createHash('sha256').update(canonicalizeToJSON({ ...o, canonicalHash: '' })).digest('hex');
    expect(recompute(snap)).toBe(snap.canonicalHash);
    const tampered = { ...snap, totals: { ...snap.totals, totalUsers: snap.totals.totalUsers + 1 } };
    expect(recompute(tampered)).not.toBe(snap.canonicalHash);
  });
});

describe('control states after one access review (the state the owner saw)', () => {
  it('G-1 and G-8 are evaluated and pass; prerequisites that are missing are NOT READY, drift is not claimed, nothing is a fabricated PASS or a plain FAIL', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const gov: any = await call('ft_getEnterpriseGovernanceState_v1');
    const st = (k: string) => gov.ecl[k].status;
    expect(st('ECL1')).toBe('PASS');
    expect(st('ECL2')).toBe('NOT_READY');
    expect(st('ECL3')).toBe('NOT_READY');
    expect(st('ECL4')).toBe('NOT_READY');
    expect(st('ECL5')).toBe('NOT_READY');
    expect(st('ECL6')).toBe('NOT_READY');
    expect(st('ECL7')).toBe('NOT_READY');
    expect(st('ECL8')).toBe('PASS');                                 // chain links verified, without needing a baseline
    for (const k of ['ECL2', 'ECL3', 'ECL4', 'ECL5', 'ECL6', 'ECL7']) expect(gov.ecl[k].reason, k).toMatch(/^NOT_READY:/);
    expect(gov.proofs.chainVerified).toBe(true);
    expect(gov.proofs.exportEligible).toBe(false);
    expect(gov.proofs.driftRiskBand).toBe('UNKNOWN');
    expect(JSON.stringify(gov)).not.toMatch(/"status":"FAIL"/);      // nothing here is an evaluated failure
  });
  it('a tampered chain is a real FAIL, not NOT READY', async () => {
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    const first: any = kv.get('ft:chain:v2:e:0000000000');
    expect(first).toBeDefined();
    kv.set('ft:chain:v2:e:0000000000', { ...first, previousHash: 'f'.repeat(64) });
    const gov: any = await call('ft_getEnterpriseGovernanceState_v1');
    expect(gov.ecl.ECL8.status).toBe('FAIL');
    expect(gov.proofs.chainVerified).toBe(false);
  });
});
