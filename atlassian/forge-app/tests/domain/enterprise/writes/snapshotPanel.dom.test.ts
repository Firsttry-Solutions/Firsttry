// @vitest-environment jsdom
/**
 * R77 snapshot panel (list / verify / restore preview / collect), mounted by governance/index.ts. RENDER AND CALL ONLY. Every state is a WORD; nothing is requested until asked; there is NO restore button; NOT_COMPARABLE
 * is never worded as "no change"; collect asks for a confirmation. The last block drives the panel through the REAL config-snapshots module (fake KV, fake Jira, synthetic key) so the envelopes are the real ones.
 */
import { describe, it, expect, vi } from 'vitest';
import { mountSnapshotPanel } from '../../../../src/gadget-ui/src/governance/snapshotPanel';
import { mountGovernanceAdmin } from '../../../../src/gadget-ui/src/governance/index';
import { createConfigSnapshotsModule } from '../../../../src/resolvers/enterprise/modules/configSnapshots';
import { C9_POLICY, C9_SEED } from '../../../support/r77/governedFixtures.mts';

const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const mount = (invoke: any) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); mountSnapshotPanel(host, invoke); return host; };
const listState = (h: ParentNode) => q(h, '[data-ft-snap-list]').getAttribute('data-ft-state');
const resState = (h: ParentNode) => q(h, '[data-ft-snap-result]').getAttribute('data-ft-result-state');
const btn = (h: ParentNode, text: string) => [...h.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const SNAP = 'snap_0123456789abcdef0123456789abcdef';
const listOk = (snapshots: any[]) => ({ ok: true, data: { status: 'LISTED', snapshots, invalidEntries: 0, truncated: false, verified: false } });
const entry = (provenance = 'SIGNED') => ({ snapshotId: SNAP, collectedAtUtc: '2026-12-10T08:00:00Z', digest: 'a'.repeat(64), provenance });

describe('structure, accessibility, honest copy', () => {
  it('a labelled section with a heading, nothing requested on mount, only type=button buttons, live status regions, no restore button, and copy that claims no backup, certification or restore', () => {
    const invoke = vi.fn(); const h = mount(invoke);
    expect(q(h, 'section').getAttribute('aria-labelledby')).toBe('ft-snap-title'); expect(q(h, '#ft-snap-title').tagName).toBe('H3'); expect(listState(h)).toBe('IDLE'); expect(resState(h)).toBe('IDLE'); expect(invoke).not.toHaveBeenCalled();
    for (const b of h.querySelectorAll('button')) expect(b.type).toBe('button');
    const t = h.textContent ?? ''; expect(t).toMatch(/not a backup product/); expect(t).toMatch(/nothing can be restored from this screen/); expect(t).toMatch(/changes nothing in Jira/); expect(t).toMatch(/unsigned snapshot supports a read-only comparison only/);
    expect(t).not.toMatch(/\b(compliant|certified|guarantee|tamper-proof|immutable)\b/i); expect([...h.querySelectorAll('button')].some((b) => /restore now|run restore|apply restore|execute/i.test(b.textContent ?? ''))).toBe(false);
    expect(q(h, '[data-ft-snap-status]').getAttribute('role')).toBe('status'); expect(q(h, '[data-ft-snap-list]').getAttribute('aria-live')).toBe('polite');
  });
  it('is mounted by the governance shell (ft-snapshots-mount) and requests nothing until asked', () => {
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const invoke = vi.fn(async () => ({ ok: true, data: {} }));
    mountGovernanceAdmin(host, invoke as never); expect(host.querySelector('#ft-snapshots-mount[data-ft-snapshot-panel]')).not.toBeNull(); expect(invoke).not.toHaveBeenCalledWith('ft_listConfigSnapshots_v1', expect.anything());
  });
});

describe('list states are words', () => {
  it('LOADING first, then READY with one row per snapshot, an explicit label (signed-not-verified / unsigned: comparison only) and labelled Verify / Preview buttons', async () => {
    let release: (v: unknown) => void = () => undefined; const invoke = vi.fn(() => new Promise((r) => { release = r; })); const h = mount(invoke);
    q<HTMLButtonElement>(h, '[data-ft-snap-run]').click(); expect(listState(h)).toBe('LOADING'); expect(invoke).toHaveBeenCalledWith('ft_listConfigSnapshots_v1', {});
    release(listOk([entry('SIGNED'), { ...entry('UNSIGNED_COMPARISON_ONLY'), snapshotId: 'snap_00000000000000bb' }])); await flush();
    expect(listState(h)).toBe('READY'); expect(h.querySelectorAll('[data-ft-snapshot-id]')).toHaveLength(2); expect(h.textContent).toMatch(/Signed \(not yet verified\)/); expect(h.textContent).toMatch(/Unsigned: comparison only/); expect(h.textContent).toMatch(/not a verification/);
    expect(h.querySelector(`button[aria-label="Verify snapshot ${SNAP}"]`)).not.toBeNull(); expect(h.querySelector(`button[aria-label="Preview restore of snapshot ${SNAP}"]`)).not.toBeNull();
  });
  it('DISABLED (flag off) says nothing was read; EMPTY is not an all-clear; LICENCE, UNAUTHORISED and ERROR are distinct words and only ERROR retries', async () => {
    const s = async (r: unknown) => { const h = mount(vi.fn(async () => r)); q<HTMLButtonElement>(h, '[data-ft-snap-run]').click(); await flush(); return h; };
    let h = await s({ ok: true, data: { status: 'DISABLED', reason: 'FLAG_OFF' } }); expect(listState(h)).toBe('DISABLED'); expect(h.textContent).toMatch(/Switched off: .*Nothing was read and nothing is kept/);
    h = await s(listOk([])); expect(listState(h)).toBe('EMPTY'); expect(h.textContent).toMatch(/says nothing about whether the configuration changed/);
    h = await s({ ok: false, code: 'LICENSE_REQUIRED' }); expect(listState(h)).toBe('LICENCE'); expect(btn(h, 'Try again')).toBeUndefined();
    h = await s({ ok: false, code: 'AUTH_DENIED', reasons: ['NOT_ADMINISTRATOR'] }); expect(listState(h)).toBe('UNAUTHORISED'); expect(h.textContent).toMatch(/Jira administrator permission is required/);
    h = await s({ ok: false, status: 'ERROR', retryable: true }); expect(listState(h)).toBe('ERROR'); expect(btn(h, 'Try again')).toBeDefined();
    h = mount(vi.fn(async () => { throw new Error('x'); })); q<HTMLButtonElement>(h, '[data-ft-snap-run]').click(); await flush(); expect(listState(h)).toBe('ERROR');
    h = await s({ ok: true, data: { status: 'LISTED', snapshots: 'x' } }); expect(listState(h)).toBe('ERROR');
  });
});

describe('verify and preview show the server\'s words', () => {
  const withList = async (answer: (k: string) => unknown) => { const invoke = vi.fn(async (k: string) => (k === 'ft_listConfigSnapshots_v1' ? listOk([entry()]) : answer(k))); const h = mount(invoke); q<HTMLButtonElement>(h, '[data-ft-snap-run]').click(); await flush(); return { h, invoke }; };
  it('VERIFIED shows payload verified and still says restoring is not available; a REFUSED payload says the payload is NOT verified', async () => {
    const ok = await withList(() => ({ ok: true, data: { status: 'VERIFIED', verified: true, payloadVerified: true, payload: { objectsVerified: 3, chunks: 1 }, restoreState: 'ELIGIBLE', sentence: 'A verified payload is present.', evidence: { keyStanding: 'VERIFIED', environment: 'staging', collectedAtUtc: '2026-12-10T08:00:00Z' } } }));
    q<HTMLButtonElement>(ok.h, `button[aria-label="Verify snapshot ${SNAP}"]`).click(); await flush(); expect(ok.invoke).toHaveBeenCalledWith('ft_verifyConfigSnapshot_v1', { snapshotId: SNAP }); expect(resState(ok.h)).toBe('VERIFIED');
    expect(q(ok.h, '[data-ft-payload]').getAttribute('data-ft-payload')).toBe('VERIFIED'); expect(ok.h.textContent).toMatch(/Restoring is not available: the write permission has not been granted/);
    const bad = await withList(() => ({ ok: true, data: { status: 'REFUSED', verified: false, payloadVerified: false, code: 'SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED', detail: '2', restoreState: 'PAYLOAD_NOT_VERIFIED', sentence: 'The stored payload could not be read back.' } }));
    q<HTMLButtonElement>(bad.h, `button[aria-label="Verify snapshot ${SNAP}"]`).click(); await flush(); expect(resState(bad.h)).toBe('REFUSED'); expect(q(bad.h, '[data-ft-payload]').getAttribute('data-ft-payload')).toBe('NOT_VERIFIED'); expect(bad.h.textContent).toMatch(/Recovery state: PAYLOAD_NOT_VERIFIED/); expect(bad.h.textContent).toMatch(/SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED/);
  });
  it('a NOT_COMPARABLE preview is worded as not comparable, never as no change; every line carries a state word', async () => {
    const r = await withList(() => ({ ok: true, data: { status: 'PREVIEW', overall: 'NOT_COMPARABLE', restoreState: 'SIGNATURE_MISSING', sentence: 'This snapshot is unsigned.', comparisonProvenance: 'UNSIGNED_COMPARISON_ONLY', collectedAtUtc: '2026-12-10T08:00:00Z', environment: 'staging', datasets: [{ datasetId: 'fields', comparable: false, reason: 'LIVE_NOT_READ', snapshotCoverage: 'COMPLETE', liveCoverage: 'NOT_READ' }], lines: [{ ref: 'C2_FIELD:field:customfield_10001', datasetId: 'fields', status: 'NOT_COMPARABLE' }, { ref: 'C5_PERMISSION:x', datasetId: 'permissionSchemes', status: 'MISSING_LIVE' }] } }));
    q<HTMLButtonElement>(r.h, `button[aria-label="Preview restore of snapshot ${SNAP}"]`).click(); await flush(); expect(r.invoke).toHaveBeenCalledWith('ft_previewConfigSnapshotRestore_v1', { snapshotId: SNAP }); expect(resState(r.h)).toBe('PREVIEW');
    expect(q(r.h, '[data-ft-overall]').textContent).toMatch(/Not comparable: nothing could be compared/); expect(q(r.h, '[data-ft-overall]').textContent).not.toMatch(/No change/i); expect(r.h.textContent).toMatch(/Recovery state: SIGNATURE_MISSING/);
    expect([...r.h.querySelectorAll('[data-ft-line]')].map((x) => x.textContent)).toEqual([expect.stringMatching(/^Not comparable:/), expect.stringMatching(/^Missing in live \(a restore would re-create it\):/)]); expect(r.h.textContent).toMatch(/Nothing was changed; restoring is not available/);
  });
  it('a refused preview (environment mismatch) and a thrown call are words, not blank panels; flag-off answers are DISABLED words', async () => {
    const m = await withList(() => ({ ok: true, data: { status: 'REFUSED', code: 'SNAPSHOT_ENVIRONMENT_MISMATCH', detail: 'staging_NOT_production', restoreState: 'ENVIRONMENT_MISMATCH', sentence: 'This snapshot belongs to another environment.' } }));
    q<HTMLButtonElement>(m.h, `button[aria-label="Preview restore of snapshot ${SNAP}"]`).click(); await flush(); expect(resState(m.h)).toBe('REFUSED'); expect(m.h.textContent).toMatch(/Recovery state: ENVIRONMENT_MISMATCH/);
    const t = await withList(() => { throw new Error('x'); }); q<HTMLButtonElement>(t.h, `button[aria-label="Verify snapshot ${SNAP}"]`).click(); await flush(); expect(resState(t.h)).toBe('ERROR'); expect(t.h.textContent).toMatch(/Error: the request could not be completed/);
    const d = await withList(() => ({ ok: true, data: { status: 'DISABLED' } })); q<HTMLButtonElement>(d.h, `button[aria-label="Verify snapshot ${SNAP}"]`).click(); await flush(); expect(d.h.textContent).toMatch(/Switched off/);
  });
});

describe('collect needs an explicit confirmation', () => {
  it('Cancel stores nothing and calls nothing; Confirm sends ONE collect request with a request id and shows the result as NOT yet verified', async () => {
    const invoke = vi.fn(async (k: string, _p: any) => (k === 'ft_collectConfigSnapshot_v1' ? { ok: true, data: { status: 'DONE', snapshotId: SNAP, provenance: 'UNSIGNED_COMPARISON_ONLY', objectsStored: 3, payload: { chunkCount: 1 }, quarantinedForPersonData: 0, personEntriesExcluded: 2 } } : listOk([entry('UNSIGNED_COMPARISON_ONLY')]))); const h = mount(invoke);
    btn(h, 'Collect a snapshot now').click(); expect(q(h, '[data-ft-confirm]').getAttribute('role')).toBe('alertdialog'); expect(q(h, '[data-ft-confirm]').textContent).toMatch(/changes nothing in Jira/); btn(h, 'Cancel').click(); await flush(); expect(invoke).not.toHaveBeenCalled(); expect(q(h, '[data-ft-snap-status]').textContent).toMatch(/Nothing was stored/);
    btn(h, 'Collect a snapshot now').click(); btn(h, 'Confirm: collect').click(); await flush();
    const call = invoke.mock.calls.find((c) => c[0] === 'ft_collectConfigSnapshot_v1')!; expect(call[1].clientRequestId).toMatch(/^[A-Za-z0-9_-]{8,64}$/); expect(Object.keys(call[1])).toEqual(['clientRequestId']);
    expect(q(h, '[data-ft-collected]').textContent).toMatch(/UNSIGNED: comparison only, never restorable/); expect(q(h, '[data-ft-collected]').textContent).toMatch(/Not yet verified/); expect(listState(h)).toBe('READY');
  });
});

describe('through the REAL config-snapshots module (real envelopes, fake storage and Jira)', () => {
  it('collect (signed, synthetic key) -> list -> Verify says the payload is verified -> Preview says NO_CHANGE for an unchanged site and never offers a restore', async () => {
    const store = new Map<string, unknown>(); const kv = { async get(k: string) { return store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : undefined; }, async set(k: string, v: unknown, o?: { failIfExists?: boolean }) { if (o?.failIfExists && store.has(k)) throw Object.assign(new Error('exists'), { code: 'KEY_EXISTS' }); store.set(k, JSON.parse(JSON.stringify(v))); }, async delete(k: string) { store.delete(k); }, async list(p: string) { return { keys: [...store.keys()].filter((k) => k.startsWith(p)).sort(), nextCursor: null }; } };
    const res = (status: number, body: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });
    const pages: Record<string, any> = { '/rest/api/3/permissionscheme?expand=permissions': res(200, { permissionSchemes: [{ id: 10000, permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'team-a' } }] }] }), '/rest/api/3/project/search?startAt=0&maxResults=50': res(200, { values: [], isLast: true }) };
    const m = createConfigSnapshotsModule({ readPort: () => ({ get: async (p: string) => pages[p] ?? res(404, {}) }) as never, trust: () => ({ policy: C9_POLICY, signer: { seedHex: C9_SEED, generation: 1 } }) });
    let nowMs = Date.parse('2026-12-10T10:00:00Z');
    const invoke = async (key: string, payload: any) => (m.resolvers[key] as any)({ payload }, { key, deps: { kv, clock: { nowMs: () => nowMs }, flagEnv: () => ({ ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging' }) }, auth: { tenantId: 'tenant-A' }, authz: { adminCheck: 'VERIFIED_ADMIN' } });
    const h = mount(invoke);
    const collected = await invoke('ft_collectConfigSnapshot_v1', { clientRequestId: 'req-ui-0001', datasets: ['permissionSchemes'] }); expect(collected.ok).toBe(true); nowMs += 3_600_000;
    q<HTMLButtonElement>(h, '[data-ft-snap-run]').click(); await flush(); expect(listState(h)).toBe('READY'); const id = collected.data.snapshotId;
    q<HTMLButtonElement>(h, `button[aria-label="Verify snapshot ${id}"]`).click(); await flush(); expect(resState(h)).toBe('VERIFIED'); expect(q(h, '[data-ft-payload]').getAttribute('data-ft-payload')).toBe('VERIFIED');
    q<HTMLButtonElement>(h, `button[aria-label="Preview restore of snapshot ${id}"]`).click(); await flush(); expect(resState(h)).toBe('PREVIEW'); expect(q(h, '[data-ft-overall]').getAttribute('data-ft-overall')).toBe('NO_CHANGE'); expect(q(h, '[data-ft-restore-state]').getAttribute('data-ft-restore-state')).toBe('ELIGIBLE');
    expect([...h.querySelectorAll('button')].some((b) => /restore now|execute|apply/i.test(b.textContent ?? ''))).toBe(false);
  });
});
