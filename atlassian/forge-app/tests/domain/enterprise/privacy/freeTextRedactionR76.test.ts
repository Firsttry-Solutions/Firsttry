/** R76 PRIV4 (owner directive 3): certified redaction of free text inside hashed governance records, with the content-hash cascade over an item ledger. Synthetic actors and text only. */
import { describe, it, expect } from 'vitest';
import { ACTOR_A, ITEM_1, ctx, harness, iso, DAY, resolvedObs, type Harness } from '../../../__mocks__/decisions-fixtures';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions/memoryStore';
import { loadLedger } from '../../../../src/domain/enterprise/decisions/ledger';
import { PAYLOAD_VALIDATORS } from '../../../../src/domain/enterprise/decisions/payloads';
import { validateGovernanceRecord, verifyLineage, type GovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { signRedaction } from '../../../../src/domain/enterprise/signingPurpose';
import { REDACTABLE_FIELDS, TEXT_PLACEHOLDER, OWNER_SLOT_PLACEHOLDER, verifyRedactedItemLedger, selectFields } from '../../../../src/domain/enterprise/freeTextRedaction';
import { readRedactionCertificate, redactFreeText, redactItemLedger, resumePendingRedactions, type RedactionPorts } from '../../../../src/infra/enterprise/freeTextRedactionService';
import { recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { privacyMaintenanceStep } from '../../../../src/infra/enterprise/privacyMaintenanceStep';
import { createActorLinkStore } from '../../../../src/infra/enterprise/actorLinkStore';
import { memKv } from '../../../support/remediationHistoryRig.mts';

const SEED = '0c'.repeat(32), SCOPE = 'd'.repeat(64);
const NAME_TEXT = 'Accepted for now; ask @jsmith or call +44 7700 900123 about the context.';
const EXC_TEXT = 'Exception reviewed with @jsmith until the migration completes.';
const decOver = { justification: NAME_TEXT };

function kvOver(store: InMemoryGovernanceStore) {
  const m = new Map<string, unknown>();
  return {
    m,
    async get(k: string) { return m.get(k); }, async set(k: string, v: unknown) { m.set(k, v); },
    async list(prefix: string, cursor: string | null, limit: number) { const all = [...new Set([...store.keys(), ...m.keys()])].filter((k) => k.startsWith(prefix) && (cursor === null || k > cursor)).sort(); const keys = all.slice(0, limit); return { keys, nextCursor: all.length > limit ? keys[keys.length - 1] : null }; },
  };
}
const ports = (h: Harness, over: Partial<RedactionPorts> = {}, store: { get: any; transact: any } = h.store): RedactionPorts & { kv: ReturnType<typeof kvOver> } => ({ store: store as never, kv: kvOver(h.store), nowMs: () => Date.parse('2026-12-09T00:00:00.000Z'), signer: async () => (d: string) => signRedaction(d, SCOPE, SEED, 1), ...over }) as never;
async function world() {
  const h = harness();
  const d = await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null, justification: NAME_TEXT }); const r = await h.plan();
  h.clock.t += 1000; const d2 = await h.decide({ justification: 'Accept the residual risk for the migration window only.' }); const a = await h.approve(d2); const e = await h.grant(d2, a, { justification: EXC_TEXT });
  const v = await h.verify(resolvedObs());
  for (const x of [d, r, d2, a, e, v]) if (x.status !== 'APPLIED') throw new Error(`fixture ${JSON.stringify(x).slice(0, 200)}`);
  return { h, d, r, d2, a, e, v };
}
const allText = (h: Harness): string => JSON.stringify(h.store.snapshot());
const records = async (h: Harness): Promise<GovernanceRecord[]> => { const l = await loadLedger(h.store, { kind: 'ITEM', id: ITEM_1 }); if (l.status !== 'OK') throw new Error(l.code); return l.ledger.records; };

describe('selection', () => {
  it('FLAGGED selects only pattern-flagged fields; ALL_TEXT selects every handled field; a placeholder is never selected again; the text is never returned', async () => {
    const { h } = await world(); const recs = await records(h);
    const flagged = recs.flatMap((r) => selectFields(r, 'FLAGGED').map((x) => `${r.kind}:${x.field.fieldId}`)).sort();
    expect(flagged).toEqual(['DECISION:DECISION_JUSTIFICATION', 'EXCEPTION:EXCEPTION_JUSTIFICATION']);
    const all = recs.flatMap((r) => selectFields(r, 'ALL_TEXT').map((x) => x.field.fieldId)).sort();
    expect(all).toEqual(['DECISION_JUSTIFICATION', 'DECISION_JUSTIFICATION', 'EXCEPTION_JUSTIFICATION', 'REMEDIATION_INSTRUCTIONS_KEY', 'REMEDIATION_INSTRUCTIONS_KEY', 'REMEDIATION_OWNER_SLOT', 'REMEDIATION_OWNER_SLOT']);   // two remediation records: the plan and its verified successor
    expect(JSON.stringify(recs.flatMap((r) => selectFields(r, 'FLAGGED')))).not.toContain('jsmith');
    expect(REDACTABLE_FIELDS.map((f) => f.fieldId)).toHaveLength(5);
  });
});

describe('redaction with cascade', () => {
  it('replaces the flagged text, rebuilds every referrer by content hash, keeps the ledger valid and removes the text from storage', async () => {
    const { h, d, a, e, d2, r } = await world(); const p = ports(h);
    const before = await records(h); expect(allText(h)).toContain('jsmith');
    const res = await redactItemLedger(p, ITEM_1, 'FLAGGED');
    expect(res).toMatchObject({ status: 'REDACTED', fields: { DECISION_JUSTIFICATION: 1, EXCEPTION_JUSTIFICATION: 1 } });
    expect(allText(h)).not.toContain('jsmith'); expect(allText(h)).not.toContain('7700');
    const after = await records(h);                                    // strict load: head hashes, record validity, lineage
    expect(after.map((x) => x.recordId)).toEqual(before.map((x) => x.recordId));
    const decs = after.filter((x) => x.kind === 'DECISION'), dec = decs[0], dec2 = decs[1], apr = after.find((x) => x.kind === 'APPROVAL')!, exc = after.find((x) => x.kind === 'EXCEPTION')!, rem = after.find((x) => x.kind === 'REMEDIATION')!;
    expect((dec.payload as any).justification).toBe(TEXT_PLACEHOLDER); expect((exc.payload as any).justification).toBe(TEXT_PLACEHOLDER);
    expect((dec.payload as any).transformedFrom).toMatchObject({ recordId: d.primary!.recordId, originalContentSha256: d.primary!.contentHash, originalSignatureStatus: 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT' });
    // cascade 1: the remediation cites the rebuilt first decision; the second decision supersedes it (supersedes chain)
    expect((rem.payload as any).decision.contentHash).toBe(dec.contentHash); expect(rem.contentHash).not.toBe(r.primary!.contentHash);
    expect(dec2.supersedes).toEqual({ recordId: dec.recordId, contentHash: dec.contentHash }); expect(dec2.contentHash).not.toBe(d2.primary!.contentHash);
    // cascade 2 (transitive): approval cites the rebuilt second decision; the exception cites the rebuilt decision and approval
    expect((apr.payload as any).target.contentHash).toBe(dec2.contentHash); expect(apr.contentHash).not.toBe(a.primary!.contentHash);
    expect((exc.payload as any).decision.contentHash).toBe(dec2.contentHash); expect((exc.payload as any).approval.contentHash).toBe(apr.contentHash); expect(exc.contentHash).not.toBe(e.primary!.contentHash);
    expect((rem.payload as any).ownerSlot).toBe('owner-platform');     // not flagged: untouched under FLAGGED
    // verification chain: the verification cites the rebuilt remediation; the verified remediation successor cites the rebuilt verification and supersedes the rebuilt plan
    const rems = after.filter((x) => x.kind === 'REMEDIATION'), ver = after.find((x) => x.kind === 'VERIFICATION')!;
    expect(rems).toHaveLength(2); expect((ver.payload as any).remediation).toEqual({ recordId: rems[0].recordId, contentHash: rems[0].contentHash });
    expect(rems[1].supersedes).toEqual({ recordId: rems[0].recordId, contentHash: rems[0].contentHash });
    expect((rems[1].payload as any).verification).toEqual({ recordId: ver.recordId, contentHash: ver.contentHash });
    for (const x of after) expect(validateGovernanceRecord(x, { payloadValidators: PAYLOAD_VALIDATORS }).ok).toBe(true);
    expect(verifyLineage(after, { payloadValidators: PAYLOAD_VALIDATORS }).ok).toBe(true);
    // the decision service still reads the item (the hashes it cross-checks are consistent)
    const st: any = await h.svc.getItemStatus(ctx(), ITEM_1); expect(st.data).toBeTruthy(); expect(st.code ?? null).toBeNull();
    // actor and createdAt are preserved (outside / unchanged by the rebuild)
    expect(dec.actor).toEqual(ACTOR_A); expect(dec.createdAtUtc).toBe(before.find((x) => x.kind === 'DECISION')!.createdAtUtc);
  });
  it('the certificate is signed (redaction-v1), COMPLETE, text-free, and the verifier reports TRANSFORMED_AFTER_ERASURE; tampering is detected', async () => {
    const { h } = await world(); const p = ports(h); await redactItemLedger(p, ITEM_1, 'FLAGGED');
    const cert = await readRedactionCertificate(p.kv, ITEM_1); expect(cert).not.toBeNull(); expect(cert).not.toBe('UNREADABLE');
    expect(JSON.stringify(cert)).not.toContain('jsmith');
    const recs = await records(h);
    const ok = verifyRedactedItemLedger(recs, cert, SCOPE); expect(ok).toMatchObject({ provenance: 'TRANSFORMED_AFTER_ERASURE', ok: true, signature: 'SYSTEM_SIGNATURE_VALID', originalSignatureStatus: 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT', problems: [] });
    expect(verifyRedactedItemLedger(recs, cert, 'e'.repeat(64)).ok).toBe(false);                                   // other installation scope
    const forged: any = JSON.parse(JSON.stringify(cert)); forged.entries[0].transformedContentHash = 'f'.repeat(64);
    expect(verifyRedactedItemLedger(recs, forged, SCOPE).problems).toEqual(expect.arrayContaining(['CERTIFICATE_DIGEST_MISMATCH', `TRANSFORMED_HASH_MISMATCH:${forged.entries[0].recordId}`]));
    const dropped: any = JSON.parse(JSON.stringify(cert)); dropped.entries.pop();
    expect(verifyRedactedItemLedger(recs, dropped, SCOPE).ok).toBe(false);
    expect(verifyRedactedItemLedger(recs, null, SCOPE)).toMatchObject({ ok: false, problems: ['CERTIFICATE_MISSING'] });   // a transformed record without a certificate is never trusted
    const pend: any = { ...JSON.parse(JSON.stringify(cert)), state: 'PENDING' }; expect(verifyRedactedItemLedger(recs, pend, SCOPE).problems).toContain('MIGRATION_PENDING');
    const tampered = recs.map((r, i) => (i === 0 ? { ...r, payload: { ...r.payload, justification: 'A different text of ten chars or more' } } : r)) as GovernanceRecord[];
    expect(validateGovernanceRecord(tampered[0], { payloadValidators: PAYLOAD_VALIDATORS }).ok).toBe(false);          // content hash no longer matches
  });
  it('is idempotent: a second FLAGGED pass is a NOOP; an ALL_TEXT pass then redacts the remaining handled fields and cascades again', async () => {
    const { h } = await world(); const p = ports(h); await redactItemLedger(p, ITEM_1, 'FLAGGED');
    const snap = JSON.stringify(h.store.snapshot()); expect(await redactItemLedger(p, ITEM_1, 'FLAGGED')).toEqual({ status: 'NOOP' }); expect(JSON.stringify(h.store.snapshot())).toBe(snap);
    const res = await redactItemLedger(p, ITEM_1, 'ALL_TEXT'); expect(res).toMatchObject({ status: 'REDACTED', fields: { DECISION_JUSTIFICATION: 1, REMEDIATION_OWNER_SLOT: 2, REMEDIATION_INSTRUCTIONS_KEY: 2 } });
    const rem = (await records(h)).find((x) => x.kind === 'REMEDIATION')!; expect((rem.payload as any).ownerSlot).toBe(OWNER_SLOT_PLACEHOLDER);
    expect(verifyLineage(await records(h), { payloadValidators: PAYLOAD_VALIDATORS }).ok).toBe(true);
    expect(await redactItemLedger(p, ITEM_1, 'ALL_TEXT')).toEqual({ status: 'NOOP' });
  });
  it('without the signing key nothing changes and the result is MIGRATION_PENDING / CONFIGURE_SIGNING_KEY (never success)', async () => {
    const { h } = await world(); const snap = JSON.stringify(h.store.snapshot());
    const res = await redactItemLedger(ports(h, { signer: async () => null }), ITEM_1, 'FLAGGED');
    expect(res).toEqual({ status: 'MIGRATION_PENDING', code: 'SIGNING_KEY_UNAVAILABLE', nextAction: 'CONFIGURE_SIGNING_KEY' }); expect(JSON.stringify(h.store.snapshot())).toBe(snap);
  });
  it('an unreadable ledger is UNREADABLE, never clean', async () => {
    const { h } = await world(); const recs = await records(h); const k = recordKey(recs[1].kind, recs[1].recordId);
    await h.store.transact([{ key: k, expectVersion: (await h.store.get(k))!.version, value: '{not json' }]);
    expect(await redactItemLedger(ports(h), ITEM_1, 'FLAGGED')).toMatchObject({ status: 'UNREADABLE' });
  });
});

describe('interrupted pass (write-ahead certificate, resumable)', () => {
  const reference = async () => { const { h } = await world(); await redactItemLedger(ports(h), ITEM_1, 'FLAGGED'); return JSON.stringify(h.store.snapshot()); };
  for (const step of ['CERT_PENDING', 'BATCH_WRITTEN', 'HEAD_MOVED'] as const) {
    it(`killed after ${step}: reads fail closed or are unchanged, the certificate is PENDING, a resume completes to the SAME bytes as an uninterrupted pass`, async () => {
      const ref = await reference(); const { h } = await world();
      const crash = ports(h, { afterStep: (s) => { if (s === step) throw new Error('KILLED'); } });
      await expect(redactItemLedger(crash, ITEM_1, 'FLAGGED')).rejects.toThrow('KILLED');
      const cert = await readRedactionCertificate(crash.kv, ITEM_1); expect(cert).toMatchObject({ state: 'PENDING' });
      const mid = await loadLedger(h.store, { kind: 'ITEM', id: ITEM_1 });
      if (step === 'BATCH_WRITTEN') expect(mid.status).toBe('INVALID');           // records rewritten, head still old: fail closed, not a half-trusted ledger
      const resumed = await redactItemLedger({ ...crash, afterStep: undefined }, ITEM_1, 'FLAGGED');
      expect(resumed.status).toBe('REDACTED');
      expect((await readRedactionCertificate(crash.kv, ITEM_1) as any).state).toBe('COMPLETE');
      expect(JSON.stringify(h.store.snapshot())).toBe(ref);
      expect(allText(h)).not.toContain('jsmith');
    });
  }
  it('a conflicting concurrent write is refused (RECORD_CONFLICT / RESUME_REDACTION), nothing is half-trusted, and the resume completes', async () => {
    const { h } = await world(); let fail = true;
    const flaky = { get: (k: string) => h.store.get(k), transact: async (w: any) => { if (fail && w.length > 1) { fail = false; return { status: 'CONFLICT', key: w[0].key }; } return h.store.transact(w); } };
    const p = ports(h, {}, flaky);
    expect(await redactItemLedger(p, ITEM_1, 'FLAGGED')).toEqual({ status: 'MIGRATION_PENDING', code: 'RECORD_CONFLICT', nextAction: 'RESUME_REDACTION' });
    expect((await redactItemLedger(p, ITEM_1, 'FLAGGED')).status).toBe('REDACTED'); expect(allText(h)).not.toContain('jsmith');
  });
  it('the maintenance resume completes a pending pass with ITS recorded selection (even when the run scope changed)', async () => {
    const { h } = await world(); const p = ports(h, { afterStep: (s) => { if (s === 'BATCH_WRITTEN') throw new Error('KILLED'); } });
    await expect(redactItemLedger(p, ITEM_1, 'FLAGGED')).rejects.toThrow();
    const m = await resumePendingRedactions({ ...p, afterStep: undefined }); expect(m).toEqual({ resumed: 1, stillPending: 0 });
    const rem = (await records(h)).find((x) => x.kind === 'REMEDIATION')!; expect((rem.payload as any).ownerSlot).toBe('owner-platform');   // FLAGGED selection kept
  });
});

describe('installation run', () => {
  it('walks the item ledgers with a cursor, reports ERASED only for redacted fields, never "clean", and lists what is not assessed', async () => {
    const { h } = await world(); const p = ports(h);
    const r = await redactFreeText(p, { scope: 'FLAGGED' });
    expect(r).toMatchObject({ status: 'COMPLETE_FOR_SCANNED', itemsVisited: 1, itemsRedacted: 1, erasureState: 'ERASED_FOR_REDACTED_FIELDS', cursor: null, fieldsRedacted: { DECISION_JUSTIFICATION: 1, EXCEPTION_JUSTIFICATION: 1 } });
    expect(r.notAssessed.join(' ')).toMatch(/not detected/); expect(JSON.stringify(r)).not.toMatch(/clean|verified free/i);
    expect(await redactFreeText(p, { scope: 'FLAGGED' })).toMatchObject({ status: 'COMPLETE_FOR_SCANNED', itemsRedacted: 0, erasureState: 'NOTHING_REDACTED' });
    const blocked = await redactFreeText(ports(h, { signer: async () => null }), { scope: 'ALL_TEXT' });
    expect(blocked).toMatchObject({ status: 'MIGRATION_PENDING', pending: 1, blocked: ['SIGNING_KEY_UNAVAILABLE'] });
  });
  it('a bounded call over many items returns a cursor and is INCOMPLETE until the walk ends', async () => {
    const { h } = await world(); const p = ports(h); const kv = p.kv;
    const orig = kv.list.bind(kv); kv.list = async (prefix: string, cursor: string | null, limit: number) => { const r = await orig(prefix, cursor, limit); return prefix.includes('head:decision') ? { keys: r.keys, nextCursor: r.nextCursor ?? 'more' } : r; };
    const r = await redactFreeText(p, { scope: 'FLAGGED', maxItems: 1 }); expect(r.status).toBe('INCOMPLETE'); expect(r.cursor).not.toBeNull();
  });
});
void iso; void DAY;

describe('negative controls: the closed schemas stay closed', () => {
  it('a malformed or extra `transformedFrom` and any other unknown key are still refused', async () => {
    const { h } = await world(); const dec = (await records(h)).find((x) => x.kind === 'DECISION')!;
    const mk = (extra: Record<string, unknown>) => PAYLOAD_VALIDATORS.DECISION({ ...(dec.payload as any), ...extra });
    expect(mk({})).toEqual([]);
    expect(mk({ transformedFrom: { recordId: dec.recordId, originalContentSha256: 'a'.repeat(64), originalSignatureStatus: 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT' } })).toEqual([]);
    expect(mk({ transformedFrom: { recordId: dec.recordId, originalContentSha256: 'short', originalSignatureStatus: 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT' } })).toEqual(['TRANSFORMED_FROM_INVALID']);
    expect(mk({ transformedFrom: { recordId: dec.recordId, originalContentSha256: 'a'.repeat(64), originalSignatureStatus: 'ORIGINAL_SIGNED' } })).toEqual(['TRANSFORMED_FROM_INVALID']);
    expect(mk({ transformedFrom: { recordId: dec.recordId, originalContentSha256: 'a'.repeat(64), originalSignatureStatus: 'NO_LONGER_AUTHENTICATES_TRANSFORMED_CONTENT', extra: 1 } })).toEqual(['TRANSFORMED_FROM_INVALID']);
    expect(mk({ somethingElse: 1 }).length).toBeGreaterThan(0);
  });
  it('a stale fingerprint after a text change is detected (the fingerprint covers the text)', async () => {
    const { h } = await world(); const dec = (await records(h)).find((x) => x.kind === 'DECISION')!;
    expect(PAYLOAD_VALIDATORS.DECISION({ ...(dec.payload as any), justification: TEXT_PLACEHOLDER })).toContain('DECISION_FINGERPRINT_MISMATCH');
  });
});

describe('maintenance pump resume (FREE_FLOOR step of the existing pump)', () => {
  it('privacyMaintenanceStep resumes a PENDING redaction, reports counts only, and a failing resume is reported as still pending (never as resumed)', async () => {
    const { h } = await world(); const p = ports(h, { afterStep: (s) => { if (s === 'HEAD_MOVED') throw new Error('KILLED'); } });
    await expect(redactItemLedger(p, ITEM_1, 'FLAGGED')).rejects.toThrow();
    const erasure = { store: h.store, kv: p.kv, links: createActorLinkStore(memKv() as never), clock: { nowMs: () => Date.parse('2026-12-09T00:00:00.000Z') }, random: (n: number) => new Uint8Array(n) } as never;
    const bad = await privacyMaintenanceStep({ erasure, redaction: { ...p, afterStep: undefined, signer: async () => { throw new Error('KEY STORE DOWN'); } } });
    expect(bad).toMatch(/freeTextRedaction=resumed:0 pending:1/); expect(bad).not.toMatch(/jsmith|KEY STORE/);
    const ok = await privacyMaintenanceStep({ erasure, redaction: { ...p, afterStep: undefined } });
    expect(ok).toMatch(/freeTextRedaction=resumed:1 pending:0/); expect(allText(h)).not.toContain('jsmith');
    expect(await privacyMaintenanceStep({ erasure, redaction: { ...p, afterStep: undefined } })).toBeNull();   // nothing pending: silent
  });
});
