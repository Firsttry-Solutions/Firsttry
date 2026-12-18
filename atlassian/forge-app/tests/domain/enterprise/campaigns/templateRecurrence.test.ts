/** Lane 3A: templates (versioned, immutable) and recurring configuration (deterministic from the injected clock, no drift, no side effects). */
import { describe, it, expect } from 'vitest';
import { validateTemplate, templateHashOf, verifyTemplateIntegrity } from '../../../../src/domain/enterprise/campaigns/template';
import { validateRecurrence, instanceStartMs, instanceWindow, currentInstanceIndex, nextInstanceToCreate, seriesCampaignKey, type RecurrenceRule } from '../../../../src/domain/enterprise/campaigns/recurrence';
import { buildTemplateRecord } from '../../../../src/domain/enterprise/campaigns/payloads';
import { validateGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { campaignPayloadValidators } from '../../../../src/domain/enterprise/campaigns/payloads';
import { TEMPLATE, T0, ADMIN } from '../../../__mocks__/campaign-fixtures';

const monthly = (anchor: string): RecurrenceRule => validateRecurrence({ frequency: 'MONTHLY', intervalDays: null, anchorUtc: anchor }).value as RecurrenceRule;
const iso = (ms: number) => new Date(ms).toISOString();

describe('templates', () => {
  it('validates, normalises outcome order and freezes', () => {
    const v = validateTemplate({ ...TEMPLATE, completion: { ...TEMPLATE.completion, acceptableOutcomes: ['FALSE_POSITIVE', 'ACCEPT_RISK', 'ACCEPT_RISK'] } });
    expect(v.ok).toBe(true); expect(v.value!.completion.acceptableOutcomes).toEqual(['ACCEPT_RISK', 'FALSE_POSITIVE']); expect(Object.isFrozen(v.value)).toBe(true);
  });
  it.each([
    ['bad id', { ...TEMPLATE, templateId: 'Bad Id' }], ['version 0', { ...TEMPLATE, version: 0 }], ['empty outcomes', { ...TEMPLATE, completion: { ...TEMPLATE.completion, acceptableOutcomes: [] } }],
    ['unknown outcome', { ...TEMPLATE, completion: { ...TEMPLATE.completion, acceptableOutcomes: ['ACCEPT'] } }], ['due offset 0', { ...TEMPLATE, dueOffsetDays: 0 }], ['extra field', { ...TEMPLATE, x: 1 }],
    ['name is an e-mail', { ...TEMPLATE, name: 'jane.doe@example.com' }], ['bad recurrence', { ...TEMPLATE, recurrence: { frequency: 'WEEKLY', intervalDays: null, anchorUtc: T0 } }],
  ])('refuses %s', (_n, t) => { expect(validateTemplate(t).ok).toBe(false); });
  it('a template record is create-only data keyed by (id, version) and carries its hash', () => {
    const a = buildTemplateRecord(TEMPLATE, T0, ADMIN), b = buildTemplateRecord(TEMPLATE, '2026-12-05T00:00:00.000Z', ADMIN);
    expect(a.value!.recordId).toBe(b.value!.recordId);                          // same key: a replay collides, it cannot fork
    expect(buildTemplateRecord({ ...TEMPLATE, version: 2 }, T0, ADMIN).value!.recordId).not.toBe(a.value!.recordId);
    expect((a.value!.payload as any).templateHash).toBe(templateHashOf(validateTemplate(TEMPLATE).value!));
  });
  it('HOSTILE: template mutation is detected (text no longer hashes to the recorded hash)', () => {
    const t = validateTemplate(TEMPLATE).value!;
    expect(verifyTemplateIntegrity(t, templateHashOf(t)).ok).toBe(true);
    expect(verifyTemplateIntegrity({ ...t, dueOffsetDays: 90 }, templateHashOf(t))).toEqual({ ok: false, code: 'TEMPLATE_HASH_MISMATCH' });
    expect(verifyTemplateIntegrity({ nonsense: true }, 'x')).toEqual({ ok: false, code: 'TEMPLATE_INVALID' });
  });
  it('a stored template record whose payload was edited without re-hashing fails validation', () => {
    const rec = buildTemplateRecord(TEMPLATE, T0, ADMIN).value!;
    const forged = JSON.parse(JSON.stringify(rec)); forged.payload.template.dueOffsetDays = 365;
    expect(validateGovernanceRecord(forged, { payloadValidators: campaignPayloadValidators }).ok).toBe(false);
  });
});

describe('recurrence rule', () => {
  it.each([
    ['unknown frequency', { frequency: 'DAILY', intervalDays: null, anchorUtc: T0 }], ['EVERY_N_DAYS without interval', { frequency: 'EVERY_N_DAYS', intervalDays: null, anchorUtc: T0 }],
    ['interval on MONTHLY', { frequency: 'MONTHLY', intervalDays: 30, anchorUtc: T0 }], ['interval below 7', { frequency: 'EVERY_N_DAYS', intervalDays: 3, anchorUtc: T0 }],
    ['anchor with offset', { frequency: 'MONTHLY', intervalDays: null, anchorUtc: '2026-12-01T10:00:00+01:00' }], ['impossible date', { frequency: 'MONTHLY', intervalDays: null, anchorUtc: '2026-02-31T00:00:00Z' }],
  ])('refuses %s', (_n, r) => { expect(validateRecurrence(r).ok).toBe(false); });
  it('HOSTILE: month-end anchor does not drift (Jan 31 monthly: Feb 28, Mar 31, Apr 30)', () => {
    const r = monthly('2026-01-31T00:00:00.000Z');
    expect([0, 1, 2, 3, 12].map(i => iso(instanceStartMs(r, i)))).toEqual(['2026-01-31T00:00:00.000Z', '2026-02-28T00:00:00.000Z', '2026-03-31T00:00:00.000Z', '2026-04-30T00:00:00.000Z', '2027-01-31T00:00:00.000Z']);
  });
  it('computes instance n identically however it is reached (no accumulated state)', () => {
    const r = monthly('2026-01-31T00:00:00.000Z');
    let walked = 0; for (let i = 0; i <= 25; i++) walked = instanceStartMs(r, i);
    expect(walked).toBe(instanceStartMs(r, 25));
  });
  it('leap day anchor stays on the 29th when it exists and clamps otherwise', () => {
    const r = validateRecurrence({ frequency: 'ANNUAL', intervalDays: null, anchorUtc: '2028-02-29T00:00:00.000Z' }).value!;
    expect(iso(instanceStartMs(r, 1))).toBe('2029-02-28T00:00:00.000Z'); expect(iso(instanceStartMs(r, 4))).toBe('2032-02-29T00:00:00.000Z');
  });
  it('quarterly, semiannual and every-N-days frequencies', () => {
    expect(iso(instanceStartMs(validateRecurrence({ frequency: 'QUARTERLY', intervalDays: null, anchorUtc: '2026-11-15T00:00:00Z' }).value!, 2))).toBe('2027-05-15T00:00:00.000Z');
    expect(iso(instanceStartMs(validateRecurrence({ frequency: 'SEMIANNUAL', intervalDays: null, anchorUtc: '2026-11-15T00:00:00Z' }).value!, 1))).toBe('2027-05-15T00:00:00.000Z');
    expect(iso(instanceStartMs(validateRecurrence({ frequency: 'EVERY_N_DAYS', intervalDays: 10, anchorUtc: '2026-11-15T00:00:00Z' }).value!, 3))).toBe('2026-12-15T00:00:00.000Z');
  });
  it('instance window: period end is the next start and due is capped at the period end', () => {
    const r = monthly('2026-12-01T00:00:00.000Z');
    expect(instanceWindow(r, 0, 14)).toEqual({ index: 0, periodStartUtc: '2026-12-01T00:00:00.000Z', periodEndUtc: '2027-01-01T00:00:00.000Z', dueAtUtc: '2026-12-15T00:00:00.000Z' });
    expect(instanceWindow(r, 0, 366).dueAtUtc).toBe('2027-01-01T00:00:00.000Z');
  });
  it('current instance index is -1 before the anchor and exact at boundaries', () => {
    const r = monthly('2026-12-01T00:00:00.000Z');
    expect(currentInstanceIndex(r, Date.parse('2026-11-30T23:59:59.999Z'))).toBe(-1);
    expect(currentInstanceIndex(r, Date.parse('2026-12-01T00:00:00.000Z'))).toBe(0);
    expect(currentInstanceIndex(r, Date.parse('2026-12-31T23:59:59.999Z'))).toBe(0);
    expect(currentInstanceIndex(r, Date.parse('2027-01-01T00:00:00.000Z'))).toBe(1);
    expect(currentInstanceIndex(r, Date.parse('2030-06-15T00:00:00.000Z'))).toBe(42);
  });
});

describe('next instance computation (no side effects; clock is a parameter)', () => {
  const r = monthly('2026-12-01T00:00:00.000Z');
  it('NOT_YET_DUE before the first instance', () => { expect(nextInstanceToCreate(r, 14, '2026-11-01T00:00:00.000Z', null)).toEqual({ status: 'NOT_YET_DUE', firstInstanceStartUtc: '2026-12-01T00:00:00.000Z' }); });
  it('DUE for the first instance, then UP_TO_DATE until the next boundary', () => {
    const a = nextInstanceToCreate(r, 14, '2026-12-03T00:00:00.000Z', null);
    expect(a).toMatchObject({ status: 'DUE', instance: { index: 0 }, skippedCount: 0 });
    expect(nextInstanceToCreate(r, 14, '2026-12-20T00:00:00.000Z', { index: 0, createdAtUtc: '2026-12-03T00:00:00.000Z' })).toEqual({ status: 'UP_TO_DATE', nextStartsAtUtc: '2027-01-01T00:00:00.000Z' });
    expect(nextInstanceToCreate(r, 14, '2027-01-01T00:00:00.000Z', { index: 0, createdAtUtc: '2026-12-03T00:00:00.000Z' })).toMatchObject({ status: 'DUE', instance: { index: 1 } });
  });
  it('HOSTILE: after a long gap only the CURRENT instance is due and the missed ones are reported, not back-filled', () => {
    const n = nextInstanceToCreate(r, 14, '2027-03-10T00:00:00.000Z', { index: 0, createdAtUtc: '2026-12-03T00:00:00.000Z' });
    expect(n).toMatchObject({ status: 'DUE', instance: { index: 3 }, skipped: [1, 2], skippedCount: 2 });
  });
  it('HOSTILE: clock regression is refused', () => {
    expect(nextInstanceToCreate(r, 14, '2026-12-02T00:00:00.000Z', { index: 0, createdAtUtc: '2026-12-03T00:00:00.000Z' })).toEqual({ status: 'CLOCK_REGRESSION', lastCreatedAtUtc: '2026-12-03T00:00:00.000Z' });
  });
  it('is a pure function: same inputs, same output, and malformed inputs throw fixed codes', () => {
    expect(nextInstanceToCreate(r, 14, '2026-12-03T00:00:00.000Z', null)).toEqual(nextInstanceToCreate(r, 14, '2026-12-03T00:00:00.000Z', null));
    expect(() => nextInstanceToCreate(r, 14, 'yesterday', null)).toThrow('RECURRENCE_NOW_INVALID');
    expect(() => nextInstanceToCreate(r, 14, '2026-12-03T00:00:00.000Z', { index: -1, createdAtUtc: T0 })).toThrow('RECURRENCE_LAST_INVALID');
    expect(() => instanceStartMs(r, -1)).toThrow('RECURRENCE_INDEX_INVALID');
    expect(() => instanceWindow(r, 0, 0)).toThrow('RECURRENCE_DUE_OFFSET_INVALID');
  });
  it('series campaign keys are stable and validated', () => {
    expect(seriesCampaignKey('access-q', 7)).toBe('access-q-i000007');
    expect(() => seriesCampaignKey('bad key', 1)).toThrow('SERIES_KEY_INVALID');
  });
});
