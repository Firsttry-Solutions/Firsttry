/** R76 mutation controls (survivors M32, M34, M36, M121, M122, M124, M162): deletion verification conservatism, receipt verdicts, priority-index integrity, catch-scanner allow-comment strictness. */
import { describe, it, expect } from 'vitest';
import { directVerifyKeys } from '../../src/infra/enterprise/deletionVerification';
import { buildCompleteDeletionReceipt } from '../../src/domain/enterprise/deletionReceipt';
import { PRIORITY_SHARD_SIZE, buildManifest, parseManifest, priorityEntryOf } from '../../src/domain/enterprise/campaigns/priorityIndex';
// @ts-expect-error plain ESM tool
import { scanSource } from '../../tools/audit/v3_1/lib/catch_scan.mjs';

describe('deletion verification never reads an unreadable key as deleted (M32)', () => {
  it('a point read that throws counts as STILL PRESENT; an absent key is not present', async () => {
    const kv = { async get(k: string) { if (k === 'boom') throw new Error('x'); return k === 'there' ? 1 : undefined; } };
    const r = await directVerifyKeys(kv as never, ['boom', 'there', 'gone']);
    expect(r.present.sort()).toEqual(['boom', 'there']); expect(r.checked).toBe(3);
  });
});

describe('receipt verdicts (M34, M36)', () => {
  it('a family with count 0 but coverage NOT_ENUMERABLE is NOT reported EMPTY and the receipt is not "all empty"', () => {
    const r = buildCompleteDeletionReceipt({ before: { families: { A: 3 } }, after: { families: { A: 0 }, coverage: { A: 'NOT_ENUMERABLE' } }, nowMs: 1 });
    expect(r.families[0].verdict).toBe('NOT_ENUMERABLE');
    expect(r.limitations.map(l => l.code)).toContain('FAMILY_NOT_ENUMERABLE'); expect(r.result).toBe('NOT_FULLY_ENUMERATED');
  });
  it('a single listing pass is a limitation and the receipt is not fully enumerated', () => {
    const v = { listingPasses: 1, settleMs: 0, directKeysChecked: 1, directKeysPresent: 0, manifestKeys: 1, manifestComplete: true, secretsChecked: 1, secretsPresent: 0, signingKeyDeleted: true };
    const r = buildCompleteDeletionReceipt({ before: { families: { A: 3 } }, after: { families: { A: 0 }, coverage: { A: 'ENUMERATED_COMPLETE' } }, nowMs: 1, verification: v });
    expect(r.limitations.map(l => l.code)).toContain('SINGLE_LISTING_PASS'); expect(r.result).toBe('NOT_FULLY_ENUMERATED');
    const two = buildCompleteDeletionReceipt({ before: { families: { A: 3 } }, after: { families: { A: 0 }, coverage: { A: 'ENUMERATED_COMPLETE' } }, nowMs: 1, verification: { ...v, listingPasses: 2 } });
    expect(two.result).toBe('ALL_ENUMERATED_FAMILIES_EMPTY');   // control
  });
});

describe('priority index integrity (M121, M122, M124)', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']; const hashes = ['1'.repeat(64)];
  const text = buildManifest('cmp_x', 'ish', ids, hashes);
  it('a valid manifest parses; an edited digest (own hash no longer matches) is rejected', () => {
    expect(parseManifest(text, 'cmp_x', 'ish', 5)).not.toBeNull();
    const o = JSON.parse(text); o.d = 'f'.repeat(64);
    expect(parseManifest(JSON.stringify(o), 'cmp_x', 'ish', 5)).toBeNull();
  });
  it('a manifest for another item count with the same shard count is rejected', () => {
    expect(PRIORITY_SHARD_SIZE).toBeGreaterThan(6);
    expect(parseManifest(text, 'cmp_x', 'ish', 6)).toBeNull();
  });
  it('a stored severity that is not a severity is indexed as UNKNOWN_SEVERITY, never INFO', () => {
    const e = priorityEntryOf({ rootRecordId: 'rvw_x', itemKey: 'k', itemType: 'FINDING_ON_PROJECT', projectId: 'P', reviewable: true, notReviewableReasons: [], evidenceSupport: { severity: 'bogus', findingId: 'F' } } as never);
    expect(e.severity).toBe('UNKNOWN_SEVERITY');
  });
});

describe('scanner: only a reasoned AUDIT-ALLOW (or a listed safe comment) allows a swallow (M162)', () => {
  it('an unrelated trailing comment does not allow a console-only handler or an empty-value return', () => {
    expect(scanSource('x.ts', 'try { a(); } catch (e) { console.error(e); // some note\n }').length).toBe(1);
    expect(scanSource('x.ts', 'function f(){ try { return a(); } catch (e) { return null; // whatever\n } }').length).toBe(1);
  });
});
