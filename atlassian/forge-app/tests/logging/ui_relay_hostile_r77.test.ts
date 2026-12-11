/**
 * LMR-01 hostile tests for the UI log relay (ft_uiLogRelay_v1): administrator-only, strict schema, enumerated markers, length-capped ids, NO free text,
 * the UI-supplied `extra` is never logged. Covers unauthorised access, a failed permission check, secret / personal-data injection, excessive payloads.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let perm: 'admin' | 'viewer' | 'error' = 'admin';
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async () => undefined), set: vi.fn(async () => undefined), delete: vi.fn(async () => undefined), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const req = async (u: any) => { const p = String(u?.value ?? u); if (p.startsWith('/rest/api/3/mypermissions')) { if (perm === 'error') throw new Error('network'); return json(200, { permissions: { ADMINISTER: { havePermission: perm === 'admin' } } }); } return json(404, {}); };
  const api = { asApp: () => ({ requestJira: req }), asUser: () => ({ requestJira: req }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
const SHA = 'a'.repeat(40), REQ = 'ui_1700000000000_ab12cd34';
const SECRET = ['xo', 'xb-1234567890-', 'SECRET', 'SECRET'].join(''), EMAIL = 'jane.doe@customer-corp.example', ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';
const lines: string[] = [];
const relay = async (payload: any) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey: 'ft_uiLogRelay_v1', payload }, context: CTX, payload }); };
const logged = () => lines.join('\n');
beforeEach(() => { lines.length = 0; perm = 'admin'; for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); }); });
afterEach(() => vi.restoreAllMocks());

describe('ft_uiLogRelay_v1: authorisation', () => {
  it('a non-administrator and a failed permission check are refused and NOTHING from the payload is logged (secret, e-mail, account id, extra)', async () => {
    for (const mode of ['viewer', 'error'] as const) {
      perm = mode; lines.length = 0;
      const r: any = await relay({ marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: REQ, extra: { token: SECRET, email: EMAIL, accountId: ACCOUNT } });
      expect(r.ok).toBe(false);
      for (const bad of [SECRET, EMAIL, ACCOUNT, REQ, SHA]) expect(logged(), mode).not.toContain(bad);
      expect(logged()).not.toContain('UI_RELAY"');   // no relay line at all
    }
  });
  it('forged admin hints in the payload or request do not grant access', async () => {
    perm = 'viewer';
    const r: any = await relay({ marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: REQ, isAdmin: true, role: 'admin' });
    expect(r.ok).toBe(false); expect(logged()).not.toContain(REQ);
  });
});

describe('ft_uiLogRelay_v1: strict schema for an administrator', () => {
  it('a valid enumerated marker is logged as ONE safe line containing only marker, ui_git_sha and ui_req_id; extra is discarded', async () => {
    const r: any = await relay({ marker: '[FT_PROOF_UI_BUILD_IDENTITY]', ui_git_sha: SHA, ui_req_id: REQ, extra: { note: `free text ${EMAIL} ${SECRET}`, uiShort: 'x' } });
    expect(r).toEqual({ ok: true });
    const relayLines = lines.filter((l) => l.includes('"UI_RELAY"'));
    expect(relayLines).toHaveLength(1);
    expect(JSON.parse(relayLines[0])).toEqual({ event: 'UI_RELAY', level: 'info', marker: 'FT_PROOF_UI_BUILD_IDENTITY', ui_git_sha: SHA, ui_req_id: REQ });
    expect(logged()).not.toContain(EMAIL); expect(logged()).not.toContain(SECRET);
  });
  it.each([
    ['unknown marker', { marker: 'ANYTHING_ELSE', ui_git_sha: SHA, ui_req_id: REQ }],
    ['secret as marker', { marker: SECRET, ui_git_sha: SHA, ui_req_id: REQ }],
    ['e-mail as marker', { marker: EMAIL, ui_git_sha: SHA, ui_req_id: REQ }],
    ['e-mail as ui_req_id', { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: EMAIL }],
    ['secret as ui_git_sha', { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SECRET, ui_req_id: REQ }],
    ['oversized ui_git_sha (10 000 chars)', { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: 'a'.repeat(10000), ui_req_id: REQ }],
    ['oversized ui_req_id', { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: 'ui_1700000000000_' + 'a'.repeat(5000) }],
    ['uppercase hex sha', { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: 'A'.repeat(40), ui_req_id: REQ }],
    ['newline injection in ui_req_id', { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: REQ + '\n{"event":"FORGED"}' }],
    ['marker with newline', { marker: 'L0_DASHBOARD_RENDERED\n[FT_AUTHZ_DENIED]', ui_git_sha: SHA, ui_req_id: REQ }],
    ['unknown extra top-level key', { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: REQ, accountId: ACCOUNT }],
    ['missing ui_req_id', { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA }],
    ['non-string marker', { marker: { toString: () => 'L0_DASHBOARD_RENDERED' }, ui_git_sha: SHA, ui_req_id: REQ }],
    ['array payload', [1, 2, 3]],
    ['string payload', 'L0_DASHBOARD_RENDERED'],
    ['null payload', null],
  ])('rejected without echoing any caller content: %s', async (_n, payload) => {
    const r: any = await relay(payload as any);
    expect(r).toEqual({ ok: true });
    const out = logged();
    for (const bad of [SECRET, EMAIL, ACCOUNT, 'FORGED', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'AAAAAAAAAAAAAAAA']) expect(out).not.toContain(bad);
    expect(out).not.toContain('"UI_RELAY"');
    expect(lines.every((l) => l.length < 400)).toBe(true);
  });
  it('an excessive payload (a 5 MB extra, 5 000 keys) is rejected as too large / malformed and produces only short lines', async () => {
    const many: Record<string, string> = { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: REQ }; for (let i = 0; i < 5000; i++) many['k' + i] = 'v';
    await relay(many); await relay({ marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: REQ, extra: 'x'.repeat(5_000_000) });
    expect(lines.length).toBeGreaterThan(0); expect(lines.every((l) => l.length < 400)).toBe(true); expect(logged()).not.toContain('"UI_RELAY"');
  });
  it('the old nested { payload: { payload } } shape is no longer accepted', async () => {
    await relay({ payload: { marker: 'L0_DASHBOARD_RENDERED', ui_git_sha: SHA, ui_req_id: REQ } });
    expect(logged()).not.toContain('"UI_RELAY"');
  });
});

describe('ft_uiLogRelay_v1: the shipped UI markers are all accepted (no regression of the proof-marker contract)', () => {
  it('every marker string that src/gadget-ui/src/main.ts relays is in the enumeration', async () => {
    const { readFileSync } = await import('node:fs'); const { join } = await import('node:path');
    const { UI_RELAY_MARKERS } = await import('../../src/shared/uiRelayValidation');
    const src = readFileSync(join(__dirname, '../../src/gadget-ui/src/main.ts'), 'utf8');
    const used = [...src.matchAll(/relayMarkerToBackend\(\s*'([^']+)'/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThanOrEqual(4);
    for (const m of used) expect(UI_RELAY_MARKERS, m).toContain(m);
  });
});
