/**
 * R77: raw-evidence retention economics. Per-run bytes, KVS writes and reads are the harness-MEASURED figures committed in tests/support/scale/results/capacity_integrated.json (MEASURED_LOCAL, the real collection path over
 * the scale harness at SMALL / MEDIUM / LARGE / XL); the cadence (one collection per day or per week) and the option are MODEL inputs. The tables in docs/enterprise/RETENTION_MODEL_R77.md are generated here
 * (`UPDATE_RETENTION_R77=1 npx vitest run <this file>`); the test fails when they differ. No hosted claim; storage-at-rest is not a billed Forge resource (docs/enterprise/OPERATING_COST_MEASUREMENTS_R76.md section 10), so the table
 * separates what changes with the option (bytes at rest, point-in-time reach) from what does not (reads and writes per collection).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { EVIDENCE_OPTIONS, HISTORY_INDEX_MAX, historicalCoverage, optionCost } from '../../src/domain/enterprise/evidenceRetention';

const DOC = 'docs/enterprise/RETENTION_MODEL_R77.md'; const RESULT = 'tests/support/scale/results/evidence_retention_r77.json';
const cap = JSON.parse(readFileSync('tests/support/scale/results/capacity_integrated.json', 'utf8')) as { classes: Record<string, { scheduled: { storedBytes: number; kvsWrites: number; kvsReads: number } }> };
const SIZES = ['small', 'medium', 'large', 'xl'] as const; const CADENCES = [{ name: 'daily', days: 1 }, { name: 'weekly', days: 7 }] as const;
const mb = (n: number): string => (n / 1_048_576).toFixed(n < 10_485_760 ? 2 : 1);

function build() {
  const rows: any[] = [];
  for (const size of SIZES) for (const c of CADENCES) for (const days of [...EVIDENCE_OPTIONS]) {
    const run = cap.classes[size].scheduled; const cost = optionCost(run, c.days, days); const cov = historicalCoverage({ configuredDays: days, cadenceDays: c.days, gapDays: null });
    rows.push({ size, cadence: c.name, days, runsRetained: cost.runsRetained, storedAtRestMB: mb(cost.storedAtRestBytes), writesPerDay: cost.writesPerDay, readsPerDay: cost.readsPerDay, writeKBPerDay: Math.round(cost.writeBytesPerDay / 1024),
      meteringChangeVsDefault: cost.meteringChangeVsDefault, pointInTimeDays: cov.effectiveDays, pointInTimeLimit: cov.bindingLimit });
  }
  return { evidenceClass: 'MEASURED_LOCAL (per-run figures) + MODEL (cadence x option)', source: 'tests/support/scale/results/capacity_integrated.json scheduled COMMITTED run', rows };
}
const table = (rows: any[]): string => ['| Size | Cadence | Option | Runs kept | Stored at rest (MB) | KVS writes/day | KVS reads/day | Written KB/day | Metering vs 90 d | Point-in-time reach (days) | Binding limit |', '|---|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.size} | ${r.cadence} | ${r.days} d | ${r.runsKept ?? r.runsRetained} | ${r.storedAtRestMB} | ${r.writesPerDay} | ${r.readsPerDay} | ${r.writeKBPerDay} | ${r.meteringChangeVsDefault} | ${r.pointInTimeDays} | ${r.pointInTimeLimit} |`)].join('\n');

describe('evidence retention economics (measured per run, modelled per option)', () => {
  it('reads and writes per collection do NOT change with the option; only bytes at rest and point-in-time reach do', () => {
    const { rows } = build();
    for (const size of SIZES) for (const c of CADENCES) { const r = rows.filter((x) => x.size === size && x.cadence === c.name); expect(new Set(r.map((x) => x.writesPerDay)).size).toBe(1); expect(new Set(r.map((x) => x.readsPerDay)).size).toBe(1); expect(r[2].storedAtRestMB >= r[0].storedAtRestMB || Number(r[2].storedAtRestMB) >= Number(r[0].storedAtRestMB)).toBe(true); }
  });
  it('point-in-time reach is bounded by the history index: daily collection reaches 100 days at every option >= 100, weekly reaches the option; the default (90) is unaffected', () => {
    const { rows } = build(); const daily = rows.filter((r) => r.cadence === 'daily'); const weekly = rows.filter((r) => r.cadence === 'weekly');
    expect(HISTORY_INDEX_MAX).toBe(100);
    expect(daily.map((r) => [r.days, r.pointInTimeDays, r.pointInTimeLimit]).slice(0, 3)).toEqual([[90, 90, 'TTL'], [180, 100, 'HISTORY_INDEX_CAP'], [365, 100, 'HISTORY_INDEX_CAP']]);
    expect(weekly.slice(0, 3).map((r) => r.pointInTimeDays)).toEqual([90, 180, 365]);
  });
  it('the measured per-run figures exist for all four sizes and the committed result and document tables equal the derived ones', () => {
    for (const s of SIZES) expect(cap.classes[s].scheduled.storedBytes).toBeGreaterThan(0);
    const out = build(); const t = table(out.rows);
    if (process.env.UPDATE_RETENTION_R77 === '1') { writeFileSync(RESULT, JSON.stringify(out, null, 1) + '\n'); const doc = readFileSync(DOC, 'utf8'); const b = '<!-- R77_TABLE_BEGIN -->', e = '<!-- R77_TABLE_END -->'; writeFileSync(DOC, `${doc.slice(0, doc.indexOf(b) + b.length)}\n${t}\n${doc.slice(doc.indexOf(e))}`); return; }
    expect(JSON.parse(readFileSync(RESULT, 'utf8'))).toEqual(JSON.parse(JSON.stringify(out)));
    const doc = readFileSync(DOC, 'utf8'); const b = '<!-- R77_TABLE_BEGIN -->', e = '<!-- R77_TABLE_END -->'; expect(doc.slice(doc.indexOf(b) + b.length, doc.indexOf(e)).trim()).toBe(t.trim());
  });
});
