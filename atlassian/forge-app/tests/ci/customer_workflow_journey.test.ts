// @vitest-environment jsdom
/**
 * Complete customer workflow through the REAL gadget UI (main.ts) wired in-process to the REAL resolvers (Jira REST and Forge storage doubled):
 * first run -> Refresh now -> evidence summary -> second collection -> snapshot history and comparison -> Download pack -> offline verification.
 * SIMULATED platform (jsdom, doubles); not a substitute for the Forge/browser acceptance.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

const kv = new Map<string, unknown>();
let admin = true;
let userCount = 7;
const mkUsers = () => Array.from({ length: userCount }, (_, i) => ({ accountId: `acc-${i}`, accountType: i % 3 === 0 ? 'app' : i % 3 === 1 ? 'atlassian' : 'customer', displayName: `Person ${i}`, active: true }));
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(u: string) {
  if (u.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: admin } } });
  if (u.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + u).searchParams.get('startAt')); return json(200, mkUsers().slice(s, s + 50)); }
  if (u.startsWith('/rest/api/3/project/search')) return json(200, { isLast: true, values: [{ id: '1', key: 'AAA', name: 'Alpha', projectTypeKey: 'software', style: 'classic', isPrivate: false }] });
  if (u.startsWith('/rest/api/3/user/groups')) return json(200, new URL('http://x' + u).searchParams.get('accountId') === 'acc-1' ? [{ name: 'site-admins' }] : []);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
vi.mock('@forge/bridge', () => ({
  invoke: async (functionKey: string, payload: any) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); },
  view: { getContext: async () => ({}) }, requestJira: async () => ({}),
}));

const downloads: Array<{ name: string; bytes: Uint8Array }> = [];
const visibleText = () => { const c = document.body.cloneNode(true) as HTMLElement; c.querySelectorAll('#ft-proof,[data-ft-proof]').forEach(n => n.remove()); return (c.textContent || '').replace(/\s+/g, ' '); };
async function boot(): Promise<string> {
  vi.resetModules(); document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>';
  await import('../../src/gadget-ui/src/main');
  // R76: the poll budget was a fixed 3 s, which the cold import of the (now much larger) resolver graph exceeds on a loaded runner (empty text => 6 false failures). Poll up to 60 s; it exits as soon as the page has rendered.
  for (let i = 0; i < 2400; i++) { await new Promise(r => setTimeout(r, 25)); if (visibleText().length > 120) break; }
  await new Promise(r => setTimeout(r, 300));
  return visibleText();
}
const waitFor = async (cond: () => boolean, ms = 30000) => { for (let i = 0; i < ms / 25 && !cond(); i++) await new Promise(r => setTimeout(r, 25)); };
let verify: (b: Buffer) => { ok: boolean; failures: string[] };

beforeAll(async () => {
  process.env.FT_VERIFY_NO_MAIN = '1';
  verify = ((await import('../../tools/verify_evidence_pack.mjs')) as any).verifyPack;
  (URL as any).createObjectURL = (b: Blob) => { (b as any).__bytes = true; (globalThis as any).__lastBlob = b; return 'blob:test'; };
  (URL as any).revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function () { downloads.push({ name: (this as any).download, bytes: new Uint8Array() }); };
});

describe('minimum release workflow, end to end through the real UI and resolvers', { timeout: 150_000 }, () => {
  it('1. new installation: explained, with an accessible Refresh now button', async () => {
    const text = await boot();
    expect(text).toMatch(/No evidence|No snapshot|collected yet|Refresh now/i);
    expect(document.getElementById('ft-first-run-collect-btn')).toBeTruthy();
  });
  it('2. a non-administrator cannot collect: told plainly, nothing stored', async () => {
    admin = false;
    await boot();
    (document.getElementById('ft-first-run-collect-btn') as HTMLButtonElement).click();
    await waitFor(() => /administrators can collect/.test(document.body.textContent || ''));
    expect(document.body.textContent).toMatch(/Only Jira administrators can collect evidence/);
    expect([...kv.keys()].some(k => k.startsWith('ft:snapshot:governance:'))).toBe(false);
    admin = true;
  });
  it('3. an administrator collects; the dashboard then leads with the evidence summary, not engineering proofs', async () => {
    await boot();
    (document.getElementById('ft-first-run-collect-btn') as HTMLButtonElement).click();
    await waitFor(() => [...kv.keys()].some(k => k.startsWith('ft:snapshot:governance:')));
    const text = await boot();
    const summary = document.getElementById('ft-evidence-summary');
    expect(summary).toBeTruthy();
    expect(document.body.firstElementChild!.textContent || document.body.textContent).toBeTruthy();
    expect(text.indexOf('Evidence collected')).toBeGreaterThan(-1);
    expect(text.indexOf('Evidence collected')).toBeLessThan(text.indexOf('Technical details and proofs'));
    expect(text).toMatch(/Current: collected today/);
    expect(text).toMatch(/7 accounts and 1 projects/);
    expect(text).toMatch(/Public project access.*Not evaluated/);
    expect(text).toMatch(/Findings that need attention/);
    const lead = text.slice(0, text.indexOf('Technical details and proofs'));
    expect(lead).not.toMatch(/Governance Score|75\/100|Export: Enabled/);
    // No unsupported claim anywhere on the page, including the collapsed technical details.
    expect(text).not.toMatch(/Public project visibility|Permission scheme analysis|change tracking|Download unavailable in Forge sandbox|Personally Identifiable Information|scheduled backend process|Seed snapshots are provided/);
    expect((document.getElementById('ft-technical-details') as HTMLDetailsElement).open).toBe(false);
    expect(document.getElementById('ft-seal-review-btn') && (document.getElementById('ft-seal-review-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(text).not.toMatch(/https?:\/\//);
  });
  it('4. a second collection after Jira changes: history lists both and the comparison shows the difference', async () => {
    userCount = 10;
    await new Promise(r => setTimeout(r, 15));
    const { handler } = await import('../../src/gadget-resolver');
    const run: any = await (handler as any)({ call: { functionKey: 'ft_getDashboardState_v1', payload: { action: 'RUN_ACCESS_REVIEW' } }, context: CTX, action: 'RUN_ACCESS_REVIEW' });
    expect(run.ok).toBe(true);
    const text = await boot();
    expect(text).toMatch(/Changes since the previous snapshot/);
    expect(text).toMatch(/accounts \+3/);
    expect(document.querySelectorAll('.ft-history-export-btn').length).toBe(2);
  });
  it('5. Download pack for the PREVIOUS snapshot produces a pack that the offline verifier accepts', async () => {
    await boot();
    const btns = document.querySelectorAll<HTMLButtonElement>('.ft-history-export-btn');
    const older = btns[1];
    older.click();
    await waitFor(() => downloads.length > 0 && downloads[downloads.length - 1].name !== '');

    expect(downloads[downloads.length - 1].name).toMatch(/^firsttry-evidence-pack-\d+\.zip$/);
    const blob: Blob = (globalThis as any).__lastBlob;
    const bytes = await new Promise<Buffer>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(Buffer.from(fr.result as ArrayBuffer)); fr.onerror = () => rej(fr.error); fr.readAsArrayBuffer(blob); });
    const r = verify(bytes);
    expect(r.failures).toEqual([]);
    expect(r.ok).toBe(true);
    const { readZip } = (await import('../../tools/verify_evidence_pack.mjs')) as any;
    const ev = JSON.parse(readZip(bytes).entries.get('evidence.json').toString());
    expect(ev.accounts.total).toBe(7);          // the older snapshot, not the latest (10)
  });
  it('6. a non-administrator sees no evidence detail and no pack download', async () => {
    admin = false;
    await boot();
    const before = downloads.length;
    expect(document.querySelectorAll('.ft-history-export-btn').length).toBe(0);
    expect(document.body.textContent).toMatch(/The evidence summary is available to Jira administrators/);
    expect(document.body.textContent).not.toMatch(/Findings that need attention/);
    expect(downloads.length).toBe(before);
    admin = true;
  });
});
