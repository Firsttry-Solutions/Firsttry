/**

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


/**
 * HARDEN R76g: the four DEPRECATED endpoints (getDashboardSnapshotV1, ft_getEnterpriseSellabilityPanels_v1, getMonitoringConfig, saveMonitoringConfig). (1) No shipped caller needs them (gadget bundle sources, manifest);
 * (2) while they remain registered for an older cached bundle they cannot bypass authorisation / tenant isolation / identity / persistence controls. Compatibility paths are NOT removed.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const ROOT = join(__dirname, '../..');
const DEPRECATED = ['getDashboardSnapshotV1', 'ft_getEnterpriseSellabilityPanels_v1', 'getMonitoringConfig', 'saveMonitoringConfig'];
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (['node_modules', 'dist', 'build'].includes(n) ? [] : walk(p)) : /\.(ts|tsx|js|mjs|html|yml)$/.test(n) ? [p] : []; });

describe('no shipped caller requires a deprecated endpoint', () => {
  const ui = walk(join(ROOT, 'src/gadget-ui/src')).filter((f) => !/\.test\./.test(f));
  it.each(DEPRECATED)('%s is referenced by no gadget-ui source file and by neither manifest', (k) => {
    expect(ui.filter((f) => readFileSync(f, 'utf8').includes(k))).toEqual([]);
    for (const m of ['manifest.yml', 'manifest.nonprod-licence.yml']) expect(readFileSync(join(ROOT, m), 'utf8')).not.toContain(k);
  });
  it('the only non-resolver source reference is the unmounted admin page (src/ui/adminConfig.tsx), which no manifest module loads', () => {
    const hits = walk(join(ROOT, 'src')).filter((f) => !/gadget-ui|\.test\.|__tests__/.test(f) && DEPRECATED.some((k) => readFileSync(f, 'utf8').includes(k))).map((f) => f.slice(ROOT.length + 1)).sort();
    expect(hits.filter((h) => !/^src\/(gadget-resolver\.ts|resolvers\/|domain\/enterprise\/(assurance|capabilityTiers|auditCoveragePolicy|auditedKeys)|enterprise\/sellabilityPanels|shared\/|ui\/adminConfig|__tests__)/.test(h))).toEqual([]);
    expect(readFileSync(join(ROOT, 'manifest.yml'), 'utf8')).not.toMatch(/adminConfig/);
  });
});

describe('while registered they cannot bypass the controls', () => {
  const OPEN_MON = { allowedDomains: ['example.com'], webhooks: { slackWebhookUrl: 'https://hooks.slack.com/services/T0/B0/SECRETSECRET' } };
  it('saveMonitoringConfig: a viewer or a failed permission check is refused (also with forged admin hints) and NOTHING is written; an administrator\'s invalid input is refused and nothing is written', async () => {
    for (const mode of ['viewer', 'error'] as const) { perm = mode; for (const hints of [{}, { isAdmin: true, role: 'admin', accountId: 'adm-1', permissions: { ADMINISTER: { havePermission: true } }, ui_req_id: 'admin', correlation_id: 'admin' }]) { kv.clear(); const r: any = await call('saveMonitoringConfig', { ...OPEN_MON, ...hints }); expect(r.ok, mode).toBe(false); expect(JSON.stringify(r)).toMatch(/administrator permission is required/i); expect([...kv.keys()].filter((k) => /phase2|webhook/.test(k)), mode).toEqual([]); } }
    perm = 'admin'; kv.clear(); for (const bad of [{ allowedDomains: ['https://evil.example/x'] }, { allowedDomains: [], webhooks: { slackWebhookUrl: 'https://evil.example/hook' } }, { allowedDomains: [], webhooks: { genericWebhookUrl: 'https://evil.example/hook' } }, { allowedDomains: 'x' }]) { const r: any = await call('saveMonitoringConfig', bad); expect(r.ok, JSON.stringify(bad)).toBe(false); expect([...kv.keys()].filter((k) => /phase2|webhook/.test(k))).toEqual([]); }
  });
  it('getMonitoringConfig: refused for a viewer / failed check and never returns a stored webhook (negative control: an administrator is not refused)', async () => {
    kv.set('phase2.config.webhooks', JSON.stringify({ allowedDomains: ['example.com'], webhooks: OPEN_MON.webhooks }));
    for (const mode of ['viewer', 'error'] as const) { perm = mode; const r: any = await call('getMonitoringConfig', { isAdmin: true }); expect(r.ok).toBe(false); expect(JSON.stringify(r)).not.toContain('SECRETSECRET'); }
    perm = 'admin'; expect(JSON.stringify(await call('getMonitoringConfig', {}))).not.toMatch(/administrator permission is required/i);
  });
  it('ft_getEnterpriseSellabilityPanels_v1: tenant comes ONLY from the invocation context (a client tenantKey is ignored; no context fails closed before any read); nothing is persisted; a client-supplied snapshot is never stored', async () => {
    const { handler } = await import('../../src/gadget-resolver'); const raw = (ctx: unknown, extra: object = {}) => (handler as any)({ call: { functionKey: 'ft_getEnterpriseSellabilityPanels_v1', payload: {} }, ...(ctx ? { context: ctx } : {}), ...extra });
    const mine = () => JSON.stringify([...kv.entries()].filter(([k]) => !k.startsWith('ft:lifecycle:')));   // the shared tenant lifecycle marker is written by the resolver wrapper for ANY call, not by this endpoint
    const before = mine();
    const none: any = await raw(null, { tenantKey: 'victim-tenant', snapshot: { evil: true } }); expect(none).toMatchObject({ ok: false, reason: 'TENANT_CONTEXT_MISSING' });
    const forged: any = await raw({ cloudId: 'not-a-cloud-id' }, { tenantKey: 'victim-tenant' }); expect(forged.ok === false || !JSON.stringify(forged).includes('victim-tenant')).toBe(true);
    perm = 'viewer'; const withCtx: any = await raw(CTX, { tenantKey: 'victim-tenant', snapshot: { evil: '<script>' } }); expect(JSON.stringify(withCtx)).not.toContain('victim-tenant'); expect(mine()).toBe(before);
  });
  it('getDashboardSnapshotV1 reads and writes NO tenant data: its source imports no storage, Jira or identity API and the response is the same for every caller', async () => {
    const s = readFileSync(join(ROOT, 'src/resolvers/getDashboardSnapshotV1.ts'), 'utf8'); expect(s).not.toMatch(/@forge\/(api|kvs|bridge)|requestJira|asUser|asApp|kvs\.|storage\./);
    perm = 'admin'; const a: any = await call('getDashboardSnapshotV1', {}); perm = 'viewer'; const v: any = await call('getDashboardSnapshotV1', { isAdmin: true, accountId: 'adm-1' });
    const norm = (x: any) => JSON.stringify(x, (k, val) => (/generatedAtUtc|capturedAtUtc|[A-Za-z]AtUtc$|correlationId|Ms$|startedAt|ts$/i.test(k) ? undefined : val)); if (norm(v) !== norm(a)) { const A = JSON.parse(norm(a)), V = JSON.parse(norm(v)); const diff = (x: any, y: any, p = ''): string[] => (x && typeof x === 'object' && y && typeof y === 'object' ? [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((k) => diff(x[k], y[k], p + '.' + k)) : JSON.stringify(x) === JSON.stringify(y) ? [] : [p + ':' + JSON.stringify(x) + '!=' + JSON.stringify(y)]); throw new Error('DIFF ' + diff(A, V).join(' | ').slice(0, 600)); } expect(norm(a)).not.toMatch(/accountId|emailAddress|adm-1|usr-1/);
  });
});
