// @vitest-environment jsdom
/**
 * Administrator-facing deletion wording. "Deleted" without qualification is reserved for a PROVEN result; every identified-only outcome is scoped to
 * "identified and authorised records", and the unverifiable historical-key case says so explicitly. Runs the real gadget against scripted results.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const FIRST_RUN = {
  envelopeKind: 'FT_DASH_ENVELOPE_V1', schemaVersion: 'v1', ok: false, status: 'NOT_AVAILABLE',
  error: { code: 'FT_SNAPSHOT_INVALID', message: 'x', details: { subcode: 'NO_SNAPSHOT_POINTER', firstRun: { phase: 'INITIALIZING', reason: 'No evidence snapshot has been collected yet.' } } },
  dashboardContext: { dashboardId: null, tenantHashPrefix: '88ed6375c58b', dashboardPath: null },
};
const srv = vi.hoisted(() => ({ preview: {} as any, final: {} as any }));
vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(async (resolver: string, payload: any) => {
    if (resolver === 'ft_deleteSnapshots_v1') return payload.action === 'PREVIEW' ? srv.preview : srv.final;
    return resolver === 'ft_getDashboardState_v1' ? FIRST_RUN : { ok: true };
  }),
  view: { getContext: vi.fn(async () => ({})) },
  requestJira: vi.fn(),
}));
const el = (id: string) => document.getElementById(id) as any;
const status = () => (el('ft-delete-status')?.textContent || '').replace(/\s+/g, ' ');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const click = async (id: string) => { el(id).click(); await wait(120); };
async function boot() {
  vi.resetModules(); document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>';
  await import('../../src/gadget-ui/src/main');
  for (let i = 0; i < 60; i++) { await wait(25); if (document.getElementById('ft-delete-preview-btn')) break; }
  await wait(100);
}
async function run(final: any, preview: any = {}) {
  srv.preview = { ok: true, status: 'PREVIEW', snapshotCount: 3, countComplete: true, mode: 'FULL', completeness: 'PROVEN', confirmationToken: 'a'.repeat(32), expiresInMinutes: 10, ...preview };
  srv.final = final;
  await boot();
  await click('ft-delete-preview-btn');
  const previewText = status();
  el('ft-delete-confirm-input').value = 'DELETE';
  await click('ft-delete-confirm-btn'); await wait(150);
  return { previewText, text: status() };
}
const OVERCLAIM = /all (stored )?(evidence|records|snapshots)|everything (is|was|has been) deleted|nothing (older )?remains/i;
beforeEach(() => { srv.preview = {}; srv.final = {}; });

describe('administrator wording per deletion status', () => {
  it('DELETED_IDENTIFIED + LEGACY_SLASH_KEYS_NOT_VERIFIABLE is scoped to identified and authorised records and states the historical keys cannot be verified', async () => {
    const { text } = await run({ ok: true, status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_SLASH_KEYS_NOT_VERIFIABLE', deleted: 7, remaining: 0, completeness: 'IDENTIFIED_ONLY' });
    expect(text).toMatch(/7 identified and authorised record\(s\) were deleted/);
    expect(text).toMatch(/Earlier versions stored refresh records under keys the storage platform may not list or confirm as absent/);
    expect(text).toMatch(/cannot be verified that no older records remain/);
    expect(text).toMatch(/Reload this page/);
    expect(text).not.toMatch(/Stored evidence deleted|evidence is deleted from this app/i);
    expect(text).not.toMatch(/\bproven\b(?! that)/i);
  });
  it('DELETED_IDENTIFIED (records not registered) never claims completeness', async () => {
    const { text } = await run({ ok: true, status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_RECORDS_NOT_PROVEN', deleted: 4, remaining: 0, completeness: 'IDENTIFIED_ONLY' });
    expect(text).toMatch(/4 identified and authorised record\(s\) were deleted/);
    expect(text).toMatch(/cannot be proven that no older record remains stored/);
    expect(text).not.toMatch(OVERCLAIM);
  });
  it('a DELETED answer that is flagged identified-only is downgraded to the scoped wording', async () => {
    const { text } = await run({ ok: true, status: 'DELETED', deleted: 5, completeness: 'IDENTIFIED_ONLY', note: 'The evidence is deleted from this app.' });
    expect(text).toMatch(/5 identified and authorised record\(s\) were deleted/);
    expect(text).not.toMatch(/The evidence is deleted from this app/);
  });
  it('DELETED + PROVEN keeps the deleted wording (the platform note) and is the only status that does', async () => {
    const { text } = await run({ ok: true, status: 'DELETED', deleted: 9, remaining: 0, completeness: 'PROVEN', note: 'The evidence is deleted from this app and can no longer be read here.' });
    expect(text).toMatch(/The evidence is deleted from this app/);
    expect(text).not.toMatch(/identified and authorised/);
  });
  it('PARTIAL and TRANCHE_DELETED never use unqualified completion wording', async () => {
    const partial = await run({ ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', deleted: 2, remaining: 3, reason: 'Some stored evidence could not be deleted. Run the deletion again to remove the remainder.' });
    expect(partial.text).toMatch(/could not be deleted/); expect(partial.text).not.toMatch(/Reload this page/); expect(partial.text).not.toMatch(OVERCLAIM);
    const tranche = await run({ ok: true, status: 'TRANCHE_DELETED', deleted: 100, moreCollections: 2, reason: 'The oldest part of the stored evidence is deleted (100 records). 2 more collection(s) remain: select "Review what will be deleted" again to continue until no further records are identified.' });
    expect(tranche.text).toMatch(/oldest part/); expect(tranche.text).not.toMatch(/until everything is deleted/); expect(tranche.text).not.toMatch(OVERCLAIM);
  });
  it('the review step says "identified" and warns about unverifiable historical keys before the administrator confirms', async () => {
    const { previewText } = await run({ ok: true, status: 'DELETED', deleted: 1, completeness: 'PROVEN' }, { completeness: 'IDENTIFIED_ONLY', legacyKeyProbe: 'UNVERIFIABLE' });
    expect(previewText).toMatch(/3 identified stored snapshot\(s\) will be deleted/);
    expect(previewText).toMatch(/cannot be verified that no older records remain/);
  });
});

describe('resolver and static wording', () => {
  const resolver = fs.readFileSync(path.resolve(__dirname, '../../src/resolvers/ft_deleteSnapshots_v1.ts'), 'utf8');
  const mapper = fs.readFileSync(path.resolve(__dirname, '../../src/gadget-ui/src/l0_snapshot_mapper.ts'), 'utf8');
  it('every DELETED_IDENTIFIED result is scoped, carries the scoped platform note, and none uses the PROVEN note', () => {
    const lines = resolver.split('\n').filter((l) => l.includes("status: 'DELETED_IDENTIFIED'"));
    expect(lines.length).toBe(2);
    for (const l of lines) { expect(l).toContain('identified and authorised records were deleted'); expect(l).toContain('note: IDENTIFIED_PLATFORM_NOTE'); expect(l).not.toContain('note: PLATFORM_NOTE'); }
    expect(lines.find((l) => l.includes('LEGACY_SLASH_KEYS_NOT_VERIFIABLE'))).toMatch(/cannot be verified that no older records remain/);
    expect(resolver.split('\n').filter((l) => l.includes('note: PLATFORM_NOTE')).every((l) => l.includes("status: 'DELETED'") && l.includes("completeness: 'PROVEN'"))).toBe(true);
    expect(resolver).toMatch(/const IDENTIFIED_PLATFORM_NOTE = 'The identified and authorised records[^']*does not prove that no older record remains/);
  });
  it('no resolver message promises that everything is deleted outside the PROVEN result', () => {
    expect(resolver).not.toMatch(/until everything is deleted/);
    expect(resolver).toMatch(/Continue until it reports DELETED or DELETED_IDENTIFIED/);
  });
  it('the static explanation is scoped to identified and authorised records and mentions the unverifiable earlier-version keys', () => {
    expect(mapper).toMatch(/Deleting removes the identified and authorised evidence records from this app/);
    expect(mapper).toMatch(/may not be covered; when that cannot be verified, the result says so/);
  });
});
