/**
 * R77: no customer-visible retention claim is hard-coded. Every retention number a customer can see in the gadget or in an enterprise resolver message must come from a computed RetentionCoverage / DTO
 * (retentionCoverage.claimText). This test scans the shipped sources for literal claims ("kept for 90 days", "retained 365 days") and pins the few that are NOT customer-visible (named, with the reason).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (['node_modules', 'dist', 'build', '__tests__'].includes(n) ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : []; });
const CLAIM = /(kept|keep|retain\w*|retention|stored|stores|expire\w*|deleted after)[^\n"'`]{0,80}?\b(30|90|180|365|730)[- ]?(days?|d)\b/i;
const offenders = (dir: string): string[] => walk(join(ROOT, dir)).flatMap((f) => strip(readFileSync(f, 'utf8')).split('\n').map((l, i) => [f.slice(ROOT.length + 1), i + 1, l] as const).filter(([, , l]) => /["'`]/.test(l) && CLAIM.test(l)).map(([p, n]) => `${p}:${n}`));

describe('no hard-coded retention claim in anything a customer sees', () => {
  it('negative control: the scanner catches the sentence that used to be shipped', () => { expect(CLAIM.test('delText.textContent = "Snapshots are kept for 90 days, with at most 100 in the history."')).toBe(true); expect(CLAIM.test('Age limit (days, 30 to 365)')).toBe(false); });
  it('the gadget UI source carries no literal retention period (the deletion card points to the computed card)', () => { expect(offenders('src/gadget-ui/src')).toEqual([]); });
  it('enterprise resolver messages carry none except the pinned non-retention statements', () => {
    const allowed = new Set([
      'src/resolvers/enterprise/modules/policy.ts',          // "Accepted risks carry a mandatory expiry (at most 90 days)": the EXCEPTION expiry rule, not data retention
      'src/resolvers/enterprise/modules/auditorAccess.ts',   // grant expiry bounds, not data retention
      'src/resolvers/enterprise/modules/campaigns.ts',       // audit-period length of a campaign, validated against the TTL ceiling
    ]);
    expect(offenders('src/resolvers/enterprise').filter((o) => !allowed.has(o.split(':')[0]))).toEqual([]);
  });
  it('the retention card sources compose no sentence with a number: every figure arrives in the server DTO', () => {
    for (const f of ['src/gadget-ui/src/governance/evidenceRetention.ts', 'src/gadget-ui/src/governance/auditRetention.ts']) expect(strip(readFileSync(join(ROOT, f), 'utf8')).match(/["'`][^"'`\n]*\b\d+ ?(days?|events?)\b[^"'`\n]*["'`]/g) ?? [], f).toEqual([]);
  });
  it('the procurement texts that DO state 90-day retention (contradictory: "configurable" and "fixed") are unreachable: nothing outside src/procurement imports them and no manifest module loads them', () => {
    const importers = walk(join(ROOT, 'src')).filter((f) => !f.includes('/procurement/') && /from ['"][^'"]*procurement['"/]/.test(readFileSync(f, 'utf8')));
    expect(importers).toEqual([]);
    for (const m of ['manifest.yml', 'manifest.nonprod-licence.yml']) expect(readFileSync(join(ROOT, m), 'utf8')).not.toMatch(/procurement/);
  });
  it('customer documents no longer say the app has no retention, or promise one retention for everything', () => {
    expect(readFileSync(join(ROOT, 'docs/COMPLIANCE_FACT_SHEET.md'), 'utf8')).not.toMatch(/no 90-day retention exists in the app\./);
    expect(readFileSync(join(ROOT, 'docs/ADMIN_GUIDE.md'), 'utf8')).toMatch(/RETENTION_MODEL_R77/);
    const doc = readFileSync(join(ROOT, 'docs/enterprise/RETENTION_MODEL_R77.md'), 'utf8'); for (const k of ['EVIDENCE', 'AUDIT_RECORD', 'EVENT_COUNT', 'HISTORICAL_COVERAGE', 'PLATFORM_AUDIT_LOG']) expect(doc).toContain(k);
  });
  it('the history-index cap quoted by the model is the one the code enforces', async () => {
    const { HISTORY_INDEX_MAX } = await import('../../src/domain/enterprise/evidenceRetention'); const { HISTORY_MAX } = await import('../../src/infra/retention'); expect(HISTORY_INDEX_MAX).toBe(HISTORY_MAX);
    const { MAX_KVS_TTL_DAYS } = await import('../../src/domain/enterprise/storageKeys'); const { EVIDENCE_MAX_DAYS } = await import('../../src/domain/enterprise/evidenceTtl'); expect(EVIDENCE_MAX_DAYS).toBe(MAX_KVS_TTL_DAYS);
  });
});
