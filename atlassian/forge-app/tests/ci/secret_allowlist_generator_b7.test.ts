import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../../..');
const GEN = join(ROOT, 'tools/security/allowlist_to_ignore.mjs');
const REAL = join(ROOT, 'tools/security/secret_allowlist.json');
const C40 = 'a'.repeat(40);
const APPROVAL = { approvedBy: 'owner', approvedAt: '2026-12-17', reference: 'owner message 2026-12-17 B7 disposition', approvedClassifications: ['PUBLIC_EXAMPLE_VALUE', 'UPSTREAM_PUBLIC_CODE', 'STRUCTURALLY_INVALID_NON_CREDENTIAL'] };
const entry = (o: Record<string, unknown> = {}) => ({ fingerprint: `${C40}:src/x.ts:generic-api-key:7`, classification: 'SYNTHETIC_FIXTURE', justification: 'synthetic test fixture, not a credential', reviewedBy: 'r', reviewedAt: '2026-12-17', ...o });
function run(doc: unknown) {
  const d = mkdtempSync(join(tmpdir(), 'al-')); const src = join(d, 's.json'); const dst = join(d, 'o.txt');
  writeFileSync(src, JSON.stringify(doc));
  const r = spawnSync('node', [GEN, src, dst], { encoding: 'utf8' });
  return { code: r.status, err: r.stderr, out: r.status === 0 ? readFileSync(dst, 'utf8') : '' };
}

describe('B7 allowlist generator (strict, exact, approved, preserving unresolved)', () => {
  it('accepts an exact entry and emits exactly that fingerprint', () => {
    const r = run({ approval: APPROVAL, entries: [entry()] });
    expect(r.code).toBe(0); expect(r.out).toBe(`${C40}:src/x.ts:generic-api-key:7\n`);
  });
  it.each([
    ['unknown classification', { classification: 'LOOKS_FINE' }],
    ['short justification', { justification: 'ok' }],
    ['missing reviewer', { reviewedBy: '' }],
    ['abbreviated commit', { fingerprint: 'abc1234:src/x.ts:generic-api-key:7' }],
    ['commit-less (all commits) form', { fingerprint: 'src/x.ts:generic-api-key:7' }],
    ['glob in path', { fingerprint: `${C40}:src/*.ts:generic-api-key:7` }],
    ['wildcard rule', { fingerprint: `${C40}:src/x.ts:*:7` }],
    ['line zero', { fingerprint: `${C40}:src/x.ts:generic-api-key:0` }],
    ['embedded newline (second ignore line)', { fingerprint: `${C40}:src/x.ts:generic-api-key:7\n${C40}:src/y.ts:generic-api-key:8` }],
    ['expired entry', { expires: '2020-01-01' }],
  ])('rejects %s', (_n, o) => { const r = run({ approval: APPROVAL, entries: [entry(o as Record<string, unknown>)] }); expect(r.code).toBe(1); expect(r.out).toBe(''); });
  it('rejects duplicate fingerprints', () => { expect(run({ approval: APPROVAL, entries: [entry(), entry()] }).code).toBe(1); });
  it.each(['PUBLIC_EXAMPLE_VALUE', 'UPSTREAM_PUBLIC_CODE', 'STRUCTURALLY_INVALID_NON_CREDENTIAL'])('class %s needs recorded owner approval', (c) => {
    expect(run({ entries: [entry({ classification: c })] }).code).toBe(1);
    expect(run({ approval: { ...APPROVAL, approvedBy: 'agent' }, entries: [entry({ classification: c })] }).code).toBe(1);
    expect(run({ approval: { ...APPROVAL, approvedClassifications: [] }, entries: [entry({ classification: c })] }).code).toBe(1);
    expect(run({ approval: APPROVAL, entries: [entry({ classification: c })] }).code).toBe(0);
  });
  it('different commit or line is NOT covered by an exception (exact match only)', () => {
    const out = run({ approval: APPROVAL, entries: [entry()] }).out.split('\n').filter(Boolean);
    expect(out).toHaveLength(1);
    expect(out.includes(`${'b'.repeat(40)}:src/x.ts:generic-api-key:7`)).toBe(false);
    expect(out.includes(`${C40}:src/x.ts:generic-api-key:8`)).toBe(false);
  });
});

describe('committed B7 allowlist state', () => {
  const doc = JSON.parse(readFileSync(REAL, 'utf8'));
  const open = JSON.parse(readFileSync(join(ROOT, 'tools/security/open_findings.json'), 'utf8'));
  const nc = JSON.parse(readFileSync(join(ROOT, 'tools/security/b7_negative_controls.json'), 'utf8'));
  const fps = new Set<string>(doc.entries.map((e: { fingerprint: string }) => e.fingerprint));
  it('generator accepts the committed allowlist', () => { expect(run(doc).code).toBe(0); });
  it('unresolved findings (9 legacy R2-shaped + 1 unknown) are never excepted', () => {
    expect(open.findings).toHaveLength(10);
    expect(open.findings.filter((f: { category: string }) => f.category === 'LEGACY_R2_SHAPED_POTENTIALLY_GENUINE')).toHaveLength(9);
    for (const f of open.findings) expect(fps.has(f.fingerprint)).toBe(false);
    // same file+line+rule as an open finding is also never excepted, whatever the commit
    const key = (x: string) => x.split(':').slice(1).join(':');
    const openKeys = new Set(open.findings.map((f: { fingerprint: string }) => key(f.fingerprint)));
    for (const e of doc.entries) expect(openKeys.has(key(e.fingerprint))).toBe(false);
  });
  it('B7 negative controls: new-file controls match no exception; re-introduced credentials at excepted locations are bound to one exact historical commit', () => {
    expect(nc.controls).toHaveLength(14);
    for (const c of nc.controls) {
      const hits = doc.entries.filter((e: { fingerprint: string }) => e.fingerprint.includes(`:${c.file}:${c.rule}:`));
      if (c.control === 'N1_new_file') expect(hits).toHaveLength(0);
      for (const h of hits) expect(/^[0-9a-f]{40}:/.test(h.fingerprint)).toBe(true); // a new commit cannot match an exact-commit fingerprint
    }
  });
  it('only approved non-credential classifications are used', () => {
    const ok = new Set(['SYNTHETIC_FIXTURE', 'RESOLVER_OR_SYMBOL_NAME_MATCH', 'EXPIRED_TOKEN', ...doc.approval.approvedClassifications]);
    for (const e of doc.entries) expect(ok.has(e.classification)).toBe(true);
    expect(doc.approval.approvedBy).toBe('owner');
  });
});
