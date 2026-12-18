/** R76 PRIV4: the personal-data inventory (docs/enterprise/PERSONAL_DATA_INVENTORY_R76.md) is pinned to the code: the modules it calls DORMANT are not reachable from any manifest handler, and the reachable set holds no new direct-identifier handling. */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import ts from 'typescript';

const APP = join(__dirname, '..', '..', '..', '..');
const doc = readFileSync(join(APP, 'docs', 'enterprise', 'PERSONAL_DATA_INVENTORY_R76.md'), 'utf8');
const manifest = parse(readFileSync(join(APP, 'manifest.yml'), 'utf8')) as { modules: { function: Array<{ key: string; handler: string }> } };

function reachable(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const resolveSpec = (from: string, spec: string): string | null => {
    if (!spec.startsWith('.')) return null;
    const b = resolve(dirname(from), spec);
    for (const c of [`${b}.ts`, join(b, 'index.ts'), `${b}.tsx`]) if (existsSync(c)) return c;
    return null;
  };
  const walk = (f: string): void => {
    if (seen.has(f)) return; seen.add(f);
    const src = readFileSync(f, 'utf8');
    for (const i of ts.preProcessFile(src, true, true).importedFiles) { const r = resolveSpec(f, i.fileName); if (r) walk(r); }
    for (const m of src.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)) { const r = resolveSpec(f, m[1]); if (r) walk(r); }
  };
  entries.forEach((e) => walk(e));
  return seen;
}
const entries = manifest.modules.function.map((f) => join(APP, 'src', `${f.handler.replace(/\.handler$/, '')}.ts`));
const reach = [...reachable(entries)].map((f) => relative(APP, f).replace(/\\/g, '/'));

describe('personal-data inventory is pinned to the code', () => {
  it('every manifest handler file exists and is walked', () => { expect(entries.length).toBeGreaterThanOrEqual(3); for (const e of entries) expect(existsSync(e)).toBe(true); expect(reach.length).toBeGreaterThan(100); });
  it('DORMANT modules named in the inventory are not reachable from any manifest handler (wiring one needs a privacy decision and an inventory update)', () => {
    for (const p of ['src/access-review/', 'src/continuous-drift/', 'src/diff/diffEngine.ts', 'src/remediation/revertGenerator.ts', 'src/security/shadowAdminDetector.ts', 'src/trace/', 'src/export/auditor/htmlReport.ts', 'src/export/diagnosticBundle.ts', 'src/governance/reviewSeal.ts', 'src/storage/ringBuffer.ts', 'src/analytics/reviewAnalytics.ts']) {
      expect(reach.filter((f) => f.startsWith(p) || f === p), p).toEqual([]);
    }
  });
  it('the reachable set mentions emailAddress / avatarUrls / displayName only in the three files the inventory explains', () => {
    const hits = reach.filter((f) => { const s = readFileSync(join(APP, f), 'utf8'); return /\b(emailAddress|avatarUrls|displayName)\b/.test(s); }).sort();
    expect(hits).toEqual(['src/governance/snapshotSchema.ts', 'src/infra/enterprise/collectionExecutor.ts', 'src/resolvers/accessGrants.ts']);
    for (const f of hits) expect(doc).toContain(f.split('/').pop()!.replace(/\.ts$/, ''));
  });
  it('the chain-entry snapshot writer keeps `users` empty (no user records are persisted)', () => {
    const src = readFileSync(join(APP, 'src', 'resolvers', 'ft_runAccessIntelligence_v1.ts'), 'utf8');
    expect(src).toMatch(/users: \[\],\s*\/\/ Phase-1 chain entry uses counts, not user records \(no PII\)/);
  });
  it('the collection step persists only accountType and active per account (never the id, name or e-mail)', () => {
    const src = readFileSync(join(APP, 'src', 'infra', 'enterprise', 'collectionExecutor.ts'), 'utf8');
    expect(src).toContain("items.push({ accountType: typeof (u as any).accountType === 'string' ? (u as any).accountType : 'unknown', active: (u as any).active === true });");
  });
  it('R77 ops-journey: the inventory lists the approver/proposer pseudonyms of governed plans and recommendations, their families, retention, delete-all coverage and the person-erasure residual', () => {
    for (const s of ['15a', '15b', '15d', '15e', 'RECERT_APPROVAL_ACTOR', 'exl:rcd', 'wchg', 'exl:rec', 'WRITE_CHANGE', 'EXCEPTION_LEDGER', 'ap1_', 'approvedBy', 'SEALED_REDACTION', 'WRITE_CHANGE_PLAN_ACTORS', 'RECOMMENDATION_LIFECYCLE_ACTORS', 'RECERT_DECISION_ACTOR', 'DELETED_BY_COMPLETE_DELETION', '<= 365 d']) expect(doc, s).toContain(s);
    expect(doc).not.toMatch(/Person erasure does NOT scrub/);   // the residual is closed: the doc must not still claim it
    expect(doc).not.toMatch(/15a[^\n]*\| D \|/);   // negative control: the rows never claim a direct identifier is stored
  });
  it('the document states the official obligations it was built from', () => {
    for (const s of ['report:personal-data', 'report-accounts', '90', 'Cycle-Period', 'Retry-After', 'unknown', 'NO deadline']) expect(doc).toContain(s);
  });
});
