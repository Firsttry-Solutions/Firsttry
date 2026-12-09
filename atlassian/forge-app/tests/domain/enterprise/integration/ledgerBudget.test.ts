/** R66 ledger budget: the skipped-unlicensed SCHEDULE_RUN record stays <= 512 B and no record kind is unbounded (a maximum constant per kind, enforced by the validator). */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RECORD_KINDS, RECORD_MAX_BYTES, RECORD_OUTCOME_MAX_BYTES, SKIPPED_UNLICENSED_RECORD_BUDGET_BYTES, recordMaxBytes, createGovernanceRecord, validateGovernanceRecord,
} from '../../../../src/domain/enterprise/governanceRecord';
import { canonicalJson, byteLength } from '../../../../src/domain/enterprise/canonical';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { KVS_VALUE_BUDGET_BYTES } from '../../../../src/domain/enterprise/valueBudget';
import { skippedUnlicensedLedgerEntry } from '../../../../src/domain/enterprise/assurance/licensing';

const AT = '2026-12-06T10:00:00.000Z';
const serialized = (r: unknown) => byteLength(canonicalJson(r as never));

describe('skipped-unlicensed SCHEDULE_RUN record: 512 B engineering budget', () => {
  const build = (nowMs: number) => {
    const e = skippedUnlicensedLedgerEntry(nowMs);
    return createGovernanceRecord({ kind: e.kind, idempotencyKey: e.idempotencyKey, createdAtUtc: new Date(nowMs).toISOString(), actor: NO_ACTOR, payload: { ...e.payload } });
  };
  it('the whole serialized record is at most 512 bytes (measured; the earlier 300-byte target could not hold the envelope)', () => {
    const r = build(Date.parse(AT)); expect(r.ok).toBe(true);
    if (!r.ok) return;
    const size = serialized(r.value);
    expect(size).toBeLessThanOrEqual(512); expect(size).toBeLessThanOrEqual(SKIPPED_UNLICENSED_RECORD_BUDGET_BYTES);
    expect(size).toBeGreaterThan(300);                     // documents why 300 was unachievable
    expect(SKIPPED_UNLICENSED_RECORD_BUDGET_BYTES).toBe(512);
  });
  it('the size does not depend on the day (every UTC date serialises to the same length) and the record carries no identifier', () => {
    const sizes = new Set<number>();
    for (const d of ['2026-01-01T00:00:00Z', '2026-12-06T23:59:59Z', '2027-02-28T12:00:00Z', '2030-09-09T09:09:09Z']) { const r = build(Date.parse(d)); expect(r.ok).toBe(true); if (r.ok) sizes.add(serialized(r.value)); }
    expect(sizes.size).toBe(1);
  });
  it('the validator enforces the budget: the same outcome padded past 512 bytes is refused, while another outcome of the kind is accepted at that size', () => {
    const pad = (outcome: string, n: number) => createGovernanceRecord({ kind: 'SCHEDULE_RUN', idempotencyKey: 'schedule_run:pad:test-1', createdAtUtc: AT, actor: NO_ACTOR, payload: { outcome, pad: 'x'.repeat(n) } });
    expect(pad('SKIPPED_UNLICENSED', 400)).toMatchObject({ ok: false, errors: ['RECORD_EXCEEDS_KIND_BUDGET'] });
    expect(pad('SKIPPED_UNLICENSED', 1)).toMatchObject({ ok: true });
    expect(pad('FINISHED', 400)).toMatchObject({ ok: true });
    expect(recordMaxBytes('SCHEDULE_RUN', { outcome: 'SKIPPED_UNLICENSED' })).toBe(512); expect(recordMaxBytes('SCHEDULE_RUN', { outcome: 'FINISHED' })).toBe(RECORD_MAX_BYTES.SCHEDULE_RUN);
    expect(recordMaxBytes('DECISION', { outcome: 'SKIPPED_UNLICENSED' })).toBe(RECORD_MAX_BYTES.DECISION);
  });
  it('a stored record that was tampered to be larger fails validation on read, not only on create', () => {
    const r = build(Date.parse(AT)); if (!r.ok) throw new Error('x');
    expect(validateGovernanceRecord(r.value).ok).toBe(true);
    expect(validateGovernanceRecord({ ...r.value, payload: { ...r.value.payload, pad: 'x'.repeat(500) } }).ok).toBe(false);
  });
});

describe('no audit record kind is unbounded', () => {
  it('every kind has a positive maximum no larger than the 240 KiB value limit, and the table has no other keys', () => {
    expect(Object.keys(RECORD_MAX_BYTES).sort()).toEqual([...RECORD_KINDS].sort());
    for (const k of RECORD_KINDS) { expect(Number.isInteger(RECORD_MAX_BYTES[k])).toBe(true); expect(RECORD_MAX_BYTES[k]).toBeGreaterThan(512); expect(RECORD_MAX_BYTES[k]).toBeLessThanOrEqual(KVS_VALUE_BUDGET_BYTES); }
    for (const [k, o] of Object.entries(RECORD_OUTCOME_MAX_BYTES)) for (const v of Object.values(o!)) expect(v).toBeLessThanOrEqual(RECORD_MAX_BYTES[k as keyof typeof RECORD_MAX_BYTES]);
  });
  for (const kind of RECORD_KINDS) {
    it(`${kind}: a record of exactly the maximum is accepted and one byte more is refused with RECORD_EXCEEDS_KIND_BUDGET`, () => {
      const mk = (n: number) => createGovernanceRecord({ kind, idempotencyKey: `${kind.toLowerCase()}:size:test-1`, createdAtUtc: AT, actor: NO_ACTOR, payload: { pad: 'x'.repeat(n) } });
      const empty = mk(0); if (!empty.ok) throw new Error(empty.errors.join());
      const fit = RECORD_MAX_BYTES[kind] - serialized(empty.value);
      const exact = mk(fit); expect(exact.ok, 'at the maximum').toBe(true); if (exact.ok) expect(serialized(exact.value)).toBe(RECORD_MAX_BYTES[kind]);
      expect(mk(fit + 1)).toMatchObject({ ok: false, errors: ['RECORD_EXCEEDS_KIND_BUDGET'] });
    });
  }
  it('a payload above 240 KiB is still refused first with RECORD_TOO_LARGE (the global limit is unchanged)', () => {
    const r = createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: 'campaign:huge:test-1', createdAtUtc: AT, actor: NO_ACTOR, payload: { pad: 'x'.repeat(KVS_VALUE_BUDGET_BYTES + 10) } });
    expect(r).toMatchObject({ ok: false, errors: ['RECORD_TOO_LARGE'] });
  });
});

describe('economic impact is documented with the numbers the model gives', () => {
  const doc = readFileSync(join(__dirname, '..', '..', '..', '..', 'docs', 'enterprise', 'LEDGER_BUDGET_R66.md'), 'utf8');
  it('states bytes per day, per month and per year per unlicensed install and the write units, and they follow from 512 bytes', () => {
    expect(512 * 30).toBe(15_360); expect(512 * 365).toBe(186_880);
    for (const needle of ['512', '15,360', '186,880', '1 write operation per day', 'write units', '77,380']) expect(doc).toContain(needle);
  });
  it('states the worst case when a rejected duplicate create is also charged (UNVERIFIED) and does not claim the cost is verified', () => {
    expect(doc).toMatch(/UNVERIFIED/); expect(doc).toContain('24 attempts');
  });
});
