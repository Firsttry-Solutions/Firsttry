/** R76 PRIV3: free-text minimisation, pattern discovery (never claims reliability) and honest erasure planning. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { FREE_TEXT_FIELDS, personalDataPatterns, refuseLabel } from '../../../src/domain/enterprise/freeText';
import { scanFreeText, planFreeTextErasure, DISCOVERY_START } from '../../../src/infra/enterprise/freeTextDiscovery';
import { classStatesOf, NOT_COVERED } from '../../../src/infra/enterprise/identityErasureService';
import { IDENTITY_RECORD_CLASSES } from '../../../src/domain/enterprise/identityRecordClasses';
import { InMemoryGovernanceStore } from '../../../src/domain/enterprise/decisions';
import { recordKey } from '../../../src/domain/enterprise/storageKeys';
import { createCampaignService } from '../../../src/domain/enterprise/campaigns/service';
import { newWorld, adminCtx, TEMPLATE } from '../../__mocks__/campaign-fixtures';
import { harness, ctx } from '../../__mocks__/decisions-fixtures';

const EMAIL = 'jane.doe@example.com', ACC = '5b10ac8d82e05b22cc7d4ef5';
describe('pattern flags', () => {
  it('flags e-mail, account id, mention, pseudonym, phone, long digits and returns names of patterns only', () => {
    expect(personalDataPatterns(`ask ${EMAIL}`)).toEqual(['EMAIL']);
    expect(personalDataPatterns(`user ${ACC} left`)).toEqual(['ACCOUNT_ID']);
    expect(personalDataPatterns('ping @jsmith about it')).toEqual(['MENTION']);
    expect(personalDataPatterns('actor ap1_abcdefabcdefabcd')).toEqual(['PSEUDONYM_REF']);
    expect(personalDataPatterns('call +44 20 7946 0958')).toContain('PHONE_LIKE');
    expect(personalDataPatterns('id 1234567890123')).toContain('LONG_DIGITS');
  });
  it('NEGATIVE CONTROL: a person name or a description of a person has no pattern and is NOT flagged (the scan never claims reliability)', () => {
    expect(personalDataPatterns('Jane Doe in finance approved this because her team lead left')).toEqual([]);
    expect(personalDataPatterns(42)).toEqual([]);
  });
});

describe('minimisation (server-side)', () => {
  it('refuseLabel refuses direct-identifier shapes, control characters, empty and over-long values with fixed codes', () => {
    expect(refuseLabel(EMAIL, 120)).toBe('LABEL_CONTAINS_IDENTIFIER'); expect(refuseLabel(`x ${ACC}`, 120)).toBe('LABEL_CONTAINS_IDENTIFIER');
    expect(refuseLabel('@jsmith review', 120)).toBe('LABEL_CONTAINS_IDENTIFIER'); expect(refuseLabel('ap1_0123456789abcdef', 120)).toBe('LABEL_CONTAINS_IDENTIFIER');
    expect(refuseLabel('a\u0007b', 120)).toBe('LABEL_CONTROL_CHARACTERS'); expect(refuseLabel('  ', 120)).toBe('LABEL_EMPTY'); expect(refuseLabel('x'.repeat(121), 120)).toBe('LABEL_TOO_LONG'); expect(refuseLabel(7, 5)).toBe('LABEL_NOT_A_STRING');
    expect(refuseLabel('Quarterly access review', 120)).toBeNull();
  });
  it('a campaign template name carrying an e-mail or account id is refused by the service (nothing stored); a plain name is accepted', async () => {
    const w = newWorld();
    for (const name of [EMAIL, `review for ${ACC}`, '@jsmith team']) {
      const r = await w.svc.createTemplate(adminCtx(), { ...TEMPLATE, name }); expect(r.ok, name).toBe(false); expect(r.code).toBe('INPUT_INVALID'); expect(JSON.stringify(r)).not.toContain(EMAIL);
    }
    expect(w.kv.kv.listByPrefix('ft:gov:v1:tpl:')).toHaveLength(0);
    expect((await w.svc.createTemplate(adminCtx(), { ...TEMPLATE, name: 'Quarterly access review' })).ok).toBe(true);
  });
  it('an owner label shaped like a pseudonym reference or an account id is refused (the existing e-mail refusal stays)', async () => {
    const h = harness(); await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null });
    for (const bad of ['ap1_0123456789abcdef', 'jane.doe@example.com', ACC]) { const r = await h.plan({ ownerSlot: bad }); expect(r, bad).toMatchObject({ status: 'REFUSED' }); expect(r.reasons).toContain('OWNER_SLOT_INVALID'); }
    expect((await h.plan({ ownerSlot: 'team-platform' })).status).toBe('APPLIED');
    void ctx; void createCampaignService;
  });
});

describe('discovery and erasure planning', () => {
  const put = async (s: InMemoryGovernanceStore, kind: 'DECISION' | 'REMEDIATION' | 'APPROVAL' | 'EXCEPTION', id: string, payload: Record<string, unknown>) => { await s.transact([{ key: recordKey(kind, id), expectVersion: null, value: JSON.stringify({ recordId: id, kind, payload }) }]); };
  const lister = (s: InMemoryGovernanceStore) => ({ async get() { return undefined; }, async list(prefix: string, c: string | null, n: number) { const ks = s.keys().filter((k) => k.startsWith(prefix)).sort(); const from = c ? Number(c) : 0; return { keys: ks.slice(from, from + n), nextCursor: from + n < ks.length ? String(from + n) : null }; } });
  const seeded = async () => {
    const s = new InMemoryGovernanceStore();
    await put(s, 'DECISION', `dec_${'1'.repeat(32)}`, { justification: `contact ${EMAIL} for details of the exception` });
    await put(s, 'DECISION', `dec_${'2'.repeat(32)}`, { justification: 'Jane Doe from finance asked for this to stay open' });
    await put(s, 'EXCEPTION', `exc_${'3'.repeat(32)}`, { justification: `owner ${ACC} accepted the risk` });
    await put(s, 'APPROVAL', `apr_${'4'.repeat(32)}`, { reason: null });
    await put(s, 'REMEDIATION', `rem_${'5'.repeat(32)}`, { ownerSlot: 'team-platform', instructionsKey: 'kb.how-to.42' });
    await put(s, 'REMEDIATION', `rem_${'6'.repeat(32)}`, { payloadType: 'LINK_EVENT', ownerSlot: EMAIL });
    return s;
  };
  it('flags pattern matches by record id and pattern only, never returns text, and states PATTERN_MATCH_ONLY', async () => {
    const s = await seeded(); const r = await scanFreeText({ store: s, kv: lister(s) });
    expect(r.status).toBe('COMPLETE_FOR_PATTERNS'); expect(r.reliability).toBe('PATTERN_MATCH_ONLY');
    expect(r.flaggedFields).toEqual({ DECISION_JUSTIFICATION: 1, EXCEPTION_JUSTIFICATION: 1 });
    expect(r.flagged.map((x) => x.patterns)).toEqual([['EMAIL'], ['ACCOUNT_ID']]);
    expect(JSON.stringify(r)).not.toContain(EMAIL); expect(JSON.stringify(r)).not.toContain(ACC); expect(JSON.stringify(r)).not.toContain('Jane');
    expect(r.scannedFields.DECISION_JUSTIFICATION).toBe(2);   // the name-only justification was scanned and NOT flagged
    expect(r.notScanned.join(' ')).toMatch(/no pattern/);
  });
  it('is bounded and resumable: a small budget reports INCOMPLETE with a cursor; resuming completes; an unreadable record makes the report INCOMPLETE', async () => {
    const s = await seeded(); const a = await scanFreeText({ store: s, kv: lister(s), maxRecords: 2 });
    expect(a.status).toBe('INCOMPLETE'); expect(a.cursor).not.toBeNull();
    let cur = a.cursor, guard = 0, flagged = a.flagged.length; while (cur && guard++ < 20) { const n = await scanFreeText({ store: s, kv: lister(s), maxRecords: 2 }, cur); flagged += n.flagged.length; cur = n.cursor; }
    expect(flagged).toBe(2);
    await s.transact([{ key: recordKey('DECISION', `dec_${'9'.repeat(32)}`), expectVersion: null, value: '{not json' }]);
    expect((await scanFreeText({ store: s, kv: lister(s) })).status).toBe('INCOMPLETE');
    void DISCOVERY_START;
  });
  it('erasure plan: flagged fields are REDACTION_AVAILABLE (still stored until the redaction runs) and erased is the literal false; an incomplete scan adds NOT_ASSESSED, never clean', async () => {
    const s = await seeded(); const done = planFreeTextErasure(await scanFreeText({ store: s, kv: lister(s) }));
    expect(done.map((x) => [x.fieldId, x.state, x.erased])).toEqual([['DECISION_JUSTIFICATION', 'REDACTION_AVAILABLE', false], ['EXCEPTION_JUSTIFICATION', 'REDACTION_AVAILABLE', false]]);
    expect(planFreeTextErasure(await scanFreeText({ store: s, kv: lister(s), maxRecords: 1 })).some((x) => x.state === 'NOT_ASSESSED')).toBe(true);
  });
});

describe('receipt truthfulness and inventory', () => {
  it('the receipt reports every free-text class as NOT_ASSESSED (never erased/complete) and the erasure text says what is not erased', () => {
    const rows = classStatesOf({ classes: {}, ledgerCells: 0, records: 0, recordsByKind: {}, links: 0, payloadReferences: 0, roleEntries: 0, escalations: 0 } as never, 0);
    for (const id of ['REMEDIATION_OWNER_SLOT', 'DECISION_JUSTIFICATION_TEXT', 'EXCEPTION_JUSTIFICATION_TEXT', 'APPROVAL_REJECTION_REASON_TEXT', 'CAMPAIGN_TEMPLATE_NAME_TEXT']) expect(rows.find((x) => x.classId === id), id).toMatchObject({ state: 'NOT_ASSESSED', complete: null });
    expect(NOT_COVERED.join(' ')).toMatch(/cannot be reliably recognised/); expect(NOT_COVERED.join(' ')).toMatch(/cannot be recalled/);
  });
  it('every inventoried free-text field is documented and every class id appears in the human table', () => {
    const doc = readFileSync('docs/enterprise/IDENTITY_RECORD_CLASSES_R76.md', 'utf8'); for (const c of IDENTITY_RECORD_CLASSES) expect(doc, c.id).toContain(c.id);
    expect(new Set(FREE_TEXT_FIELDS.map((f) => f.id)).size).toBe(FREE_TEXT_FIELDS.length);
    for (const f of FREE_TEXT_FIELDS.filter((x) => x.scanned && x.origin === 'USER_ENTERED' && x.id !== 'DRIFT_ACK_NOTE')) expect(f.hashed, f.id).toBe(true);   // R77 A10: the ack note is the one scanned field OUTSIDE the hash (redacted in place)
  });
});
