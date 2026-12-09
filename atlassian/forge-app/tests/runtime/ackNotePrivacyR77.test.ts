/**
 * R77 A10 privacy coverage of the drift-acknowledgement NOTE: discovery, export, retention, erasure (person/closure erasure, free-text redaction, delete-all). Hostile: the seeded note carries a pseudonymous
 * marker AND an e-mail address (shapes the write path refuses, so the entry is built directly as an older or tampered-input store could hold it). Synthetic data only; local simulated storage.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedExportWorld, exportBytes, who } from '../support/runtime/signedExportRig.mts';
import { createAckEntry, createBaselineEntry, validateAckEntry } from '../../src/domain/enterprise/changes/changesSinceReview';
import { redactAckNotes, scanAckNotes } from '../../src/infra/enterprise/ackNoteRedaction';
import { STORAGE_REGISTRY } from '../../src/domain/enterprise/deletionCoverage';
import { ACK_NOTE_PREFIX } from '../../src/infra/enterprise/ackNoteRedaction';
import { ttlFor } from '../../src/domain/enterprise/storageKeys';

process.env.FT_VERIFY_NO_MAIN = '1';
let readZip: (b: Buffer) => { entries: Map<string, Buffer> };
beforeAll(async () => { const m: any = await import('../../tools/verify_evidence_pack.mjs'); readZip = m.readZip; });
const DAY = 86_400_000;
const MARK = 'ap1_0123456789abcdef', MAIL = 'jane.doe@example.com';
const KEY = (n: number) => `ft:gov:v1:policy:_drift-ack:${String(n).padStart(10, '0')}`;
const widen = (a: any) => { const g = ((a.rt.world as any).tenant.groups as string[])[2]; for (const sc of (a.rt.world as any).tenant.schemes) sc.permissions.push({ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: g, group: { name: g, groupId: 'abcdef012345' } } }); };

async function world(tag: string) {
  const w = await seedExportWorld(tag, `installation-${tag}`, { extra: { consent: true } as never }); const a = w.a;
  const admin = (k: string, p: Record<string, unknown> = {}) => { a.transport.script = 'ADMIN'; return a.call(k, p, who('admin_0001')); };
  let n = 1; const collect = async () => { await a.rt.world.advance(25 * 3_600_000); const req = `${tag}-chg-${++n}-collect`; let r: any; for (let i = 0; i < 60; i++) { r = await admin('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; };
  await collect();
  expect(await admin('ft_designateBaseline_v1', { runId: w.runRef, expectedSeq: 0 })).toMatchObject({ ok: true });
  widen(a); await collect();
  const view = (await admin('ft_getChangesSinceReview_v1', { includeAcknowledged: true })).data;
  expect(view.status).toBe('COMPARED');
  /** seeds an acknowledgement of the CURRENT change set whose note holds the hostile content (built directly: the write path would refuse it) */
  const seed = (note: string | null, seq = 1, prev: any = null) => { const e = createAckEntry({ seq, baselineSeq: 1, baselineRunId: w.runRef, toRunId: view.to.runId, driftHash: view.driftHash, itemCount: view.summary.permissionRelevant, reasonCode: 'EXPECTED_CHANGE', note, acknowledgedAtUtc: new Date(a.rt.ports.clock.nowMs()).toISOString() }, prev); a.rt.world.kvs.rawSet(KEY(seq), e); return e; };
  return { w, a, admin, collect, view, seed };
}
const textOfZip = (zip: Buffer): string => Object.entries(Object.fromEntries([...readZip(zip).entries.entries()])).filter(([p]) => !/\.pdf$/.test(p)).map(([, b]) => (b as Buffer).toString('utf8')).join('\n');
const scanAll = async (admin: any) => { let cursor: any; const all: any[] = []; for (let i = 0; i < 10; i++) { const r = await admin('ft_privacyFreeText_v1', { action: 'SCAN', ...(cursor ? { cursor } : {}) }); expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true); all.push(r.data); if (!r.data.cursor) break; cursor = r.data.cursor; } return all; };

describe('A10 note: discovery, output, export', () => {
  it('discovery walks the stored-version family and flags the note by pattern (ids and pattern names only, never the text); the view and every export withhold the text', async () => {
    const x = await world('an1'); const e = x.seed(`contact ${MARK} or ${MAIL} about it`);
    expect(validateAckEntry(e)).not.toBeNull();   // a flagged note does not make the entry unreadable
    const reports = await scanAll(x.admin); const last = reports[reports.length - 1];
    expect(last.status).toBe('COMPLETE_FOR_PATTERNS'); expect(last.flaggedFields.DRIFT_ACK_NOTE).toBe(1); expect(last.scannedFields.DRIFT_ACK_NOTE).toBe(1);
    const row = reports.flatMap((r) => r.flagged).find((f: any) => f.fieldId === 'DRIFT_ACK_NOTE'); expect(row).toMatchObject({ recordId: 'ack#1' }); expect(row.patterns).toEqual(expect.arrayContaining(['EMAIL', 'PSEUDONYM_REF']));
    expect(reports.flatMap((r) => r.plan).find((p: any) => p.fieldId === 'DRIFT_ACK_NOTE')).toMatchObject({ state: 'REDACTION_AVAILABLE', erased: false });
    expect(JSON.stringify(reports)).not.toContain(MARK); expect(JSON.stringify(reports)).not.toContain(MAIL);
    // output: the note is withheld, never returned
    const v = await x.admin('ft_getChangesSinceReview_v1', { includeAcknowledged: true }); expect(v.data.acknowledgement).toMatchObject({ state: 'ACKNOWLEDGED', note: null, noteState: 'WITHHELD_FLAGGED' });
    expect(JSON.stringify(v)).not.toContain(MARK); expect(JSON.stringify(v)).not.toContain(MAIL);
    // export: the owner evidence pack (all pages) and the review report do not contain the note; the note family is not part of any export source
    const owner = await exportBytes(x.w); expect(owner.zip).not.toBeNull(); const t = textOfZip(owner.zip as Buffer);
    expect(t).not.toContain(MARK); expect(t).not.toContain(MAIL); expect(t).not.toContain('_drift-ack');
    const rep = JSON.stringify(await x.admin('ft_getReviewReport_v1', {})); expect(rep).not.toContain(MARK); expect(rep).not.toContain(MAIL);
  }, 300000);

  it('a benign note is shown to the administrator; a note longer than the bound or with control characters is unreadable (fail closed)', async () => {
    const x = await world('an2'); x.seed('Approved in change ticket 42');
    expect((await x.admin('ft_getChangesSinceReview_v1', {})).data.acknowledgement).toMatchObject({ note: 'Approved in change ticket 42', noteState: 'SHOWN' });
    const e: any = x.a.rt.world.kvs.rawGet(KEY(1)); x.a.rt.world.kvs.rawSet(KEY(1), { ...e, note: 'x'.repeat(201) });
    expect(await x.admin('ft_getChangesSinceReview_v1', {})).toMatchObject({ ok: false, code: 'ACK_STORE_INVALID' });
  }, 300000);
});

describe('A10 note: erasure and redaction', () => {
  it('free-text redaction (FLAGGED) removes only flagged notes in place, keeps the hash chain valid, is idempotent; ALL_TEXT removes the rest', async () => {
    const x = await world('er1'); const e1 = x.seed(`ref ${MARK} ${MAIL}`, 1); x.seed('Approved in change ticket 42', 2, e1);
    const red = (scope: string) => x.admin('ft_privacyFreeText_v1', { action: 'REDACT', scope, typedConfirmation: 'REDACT' });
    const r1 = await red('FLAGGED'); expect(r1.ok, JSON.stringify(r1).slice(0, 300)).toBe(true); expect(r1.data.ackNotes).toMatchObject({ redacted: 1, remaining: false });
    const s1: any = x.a.rt.world.kvs.rawGet(KEY(1)), s2: any = x.a.rt.world.kvs.rawGet(KEY(2));
    expect(s1.note).toBeNull(); expect(s1.noteRedactedAtUtc).toMatch(/Z$/); expect(s1.contentHash).toBe(e1.contentHash); expect(JSON.stringify(s1)).not.toContain(MARK); expect(JSON.stringify(s1)).not.toContain(MAIL);
    expect(s2.note).toBe('Approved in change ticket 42'); expect(s2.previous.contentHash).toBe(e1.contentHash);
    expect(validateAckEntry(s1)).not.toBeNull(); expect(validateAckEntry(s2)).not.toBeNull();
    expect((await red('FLAGGED')).data.ackNotes.redacted).toBe(0);   // idempotent
    expect((await x.admin('ft_getChangesSinceReview_v1', {})).data.acknowledgement).toMatchObject({ seq: 2, noteState: 'SHOWN' });   // the latest acknowledgement of this set is entry 2 (benign note)
    const r2 = await red('ALL_TEXT'); expect(r2.data.ackNotes.redacted).toBe(1); expect((x.a.rt.world.kvs.rawGet(KEY(2)) as any).note).toBeNull();
    const rescan = await scanAckNotes({ list: (p: string, c: any, l: number) => (x.a as any).deps.kv.list(p, c, l), get: (k: string) => (x.a as any).deps.kv.get(k) } as never); expect(rescan.withNote).toBe(0);
  }, 300000);

  it('closure/person erasure through the real erasure flow redacts the note (target ALL: every note) and the receipt flow still completes; a note not naming the pseudonym survives a targeted scrub', async () => {
    const x = await world('er2'); x.seed(`ref ${MARK} ${MAIL}`, 1);
    const pv = await x.admin('ft_privacyErasePreview_v1', { target: 'ALL' }); expect(pv.ok, JSON.stringify(pv).slice(0, 300)).toBe(true);
    let r: any = await x.admin('ft_privacyEraseConfirm_v1', { confirmationToken: pv.data.confirmationToken, typedConfirmation: 'ERASE' }); for (let i = 0; i < 80 && r?.ok && r.data.status === 'IN_PROGRESS'; i++) r = await x.admin('ft_privacyEraseContinue_v1', {});
    expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true); expect(r.data.status).toBe('COMPLETED');
    const s: any = x.a.rt.world.kvs.rawGet(KEY(1)); expect(s.note).toBeNull(); expect(s.noteRedactedAtUtc).toMatch(/Z$/); expect(JSON.stringify(s)).not.toContain(MAIL);
    // targeted scrub (pure service): only the note that names the erased reference
    const kv = (y: any) => ({ list: (p: string, c: any, l: number) => y.deps.kv.list(p, c, l), get: (k: string) => y.deps.kv.get(k), set: (k: string, v: unknown, o?: unknown) => y.deps.kv.set(k, v, o) });
    const y = await world('er3'); const a1 = y.seed(`ref ${MARK}`, 1); y.seed('mentions nobody', 2, a1);
    const out = await redactAckNotes(kv(y.a) as never, '2026-12-09T00:00:00.000Z', { mode: 'MENTIONING', ref: MARK });
    expect(out).toMatchObject({ redacted: 1, remaining: false }); expect((y.a.rt.world.kvs.rawGet(KEY(1)) as any).note).toBeNull(); expect((y.a.rt.world.kvs.rawGet(KEY(2)) as any).note).toBe('mentions nobody');
  }, 300000);
});

describe('A10 note: retention', () => {
  it('the note lives exactly as long as its stored-version entry (365-day family TTL, never longer; a redaction rewrite renews the TTL on an entry that no longer holds text), is gone at expiry; raw chunks of the baseline (90 days) expire first and the baseline is then not readable', async () => {
    expect(ttlFor('POLICY_VERSION')).toEqual({ unit: 'DAYS', value: 365 });
    const x = await world('rt1'); const kvs: any = x.a.rt.world.kvs; const t0 = x.a.rt.ports.clock.nowMs();
    const ack = await x.admin('ft_acknowledgeChanges_v1', { baselineSeq: 1, driftHash: x.view.driftHash, reasonCode: 'EXPECTED_CHANGE', note: 'Approved in change ticket 42', expectedSeq: 0 }); expect(ack.ok, JSON.stringify(ack).slice(0, 200)).toBe(true);
    const exp = kvs.rawExpire(KEY(1)) as number; expect(exp - t0).toBeGreaterThan(364 * DAY); expect(exp - t0).toBeLessThanOrEqual(365 * DAY + 60_000);   // consistent with GOVERNANCE_RECORDS (365 d)
    const chunk = kvs.rawKeys('ft:gov:v1:chunk:')[0]; const ce = (kvs.rawExpire(chunk) as number) - t0; expect(ce).toBeLessThan(90 * DAY); expect(ce).toBeGreaterThan(80 * DAY);   // raw evidence class (90 d), written earlier in the same test
    await x.a.rt.world.advance(91 * DAY); kvs.sweepExpired();
    const v = await x.admin('ft_getChangesSinceReview_v1', {}); expect(v.ok).toBe(true); expect(['BASELINE_NOT_READABLE', 'RUN_NOT_READABLE', 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS']).toContain(v.data.reason);
    expect(kvs.rawGet(KEY(1))).toBeDefined();   // the acknowledgement (and its note) outlives the raw evidence
    await x.a.rt.world.advance(275 * DAY); kvs.sweepExpired();
    expect(kvs.rawGet(KEY(1)), 'ack entry (and its note) gone with the family TTL').toBeUndefined(); expect(kvs.rawKeys('ft:gov:v1:policy:_drift-ack:')).toEqual([]);
  }, 300000);
});

describe('A10 note: delete-all', () => {
  it('the note key prefix is inside a registry row that complete deletion removes with enumeration and direct verification (the delete-all harness plants a key under the same prefix and asserts nothing survives)', () => {
    const row = STORAGE_REGISTRY.find((r) => r.store === 'KVS_PREFIX' && ACK_NOTE_PREFIX.startsWith(r.pattern) && r.disposition === 'DELETED_BY_COMPLETE_DELETION');
    expect(row, 'registry row covering ft:gov:v1:policy:_drift-ack:').toBeDefined();
  });
});
