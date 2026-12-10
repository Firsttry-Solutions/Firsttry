/**
 * R77-CONV-10 (relation: CONV-02 / R77 HASHV2): all three snapshot sites of the dashboard resolver ft_getDashboardState_v1 must emit an
 * integrity object whose value verifies, through the REAL verifier (verifySnapshotIntegrity), against the stored snapshot as hv:2:
 *   site 1  valid stored snapshot            (ft:snapshot:last:v1 valid)
 *   site 2  repaired snapshot                (invalid stored snapshot -> inline repair -> re-read)
 *   site 3  governance snapshot              (ft:snapshot:latest:governance present)
 * plus negative controls (untagged => legacy path / downgrade refused under the stricter policy; tampered nested field; wrong version tag),
 * the third-site note (the Phase-1 entry at the repair path emits a STORED canonicalHash and computes none: out of scope, pinned here),
 * and an AST guard that fails if any integrity object literal in the resolver carries a duplicated key.
 * The resolver is driven for real (kvs mocked, cloudId context); only the repair seeder is replaced by a function that writes the repaired snapshot.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';

const store = new Map<string, unknown>();
let admin = false;
let repairedSnapshot: unknown = null;
vi.mock('@forge/kvs', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, kvs: { ...actual.kvs,
    get: async (k: string) => { for (const [s, v] of store) if (k === s || k.endsWith(s)) return { value: v }; return undefined; },
    set: async (k: string, v: unknown) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); } } };
});
vi.mock('../../src/infra/list_by_prefix', () => ({ listByPrefix: async () => [] }));
vi.mock('../../src/security/requireJiraAdmin', async (importOriginal) => ({ ...(await importOriginal<any>()), isJiraAdmin: async () => admin }));
vi.mock('../../src/lifecycle/seedSnapshot', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  seedFirstSnapshotIfMissingOrRepair: async () => { store.set('ft:snapshot:last:v1', repairedSnapshot); return { action: 'REPAIRED_INVALID', snapshotId: (repairedSnapshot as any).snapshotId }; },
}));

import { ft_getDashboardState_v1 } from '../../src/gadget-resolver';
import { verifySnapshotIntegrity, computeSnapshotIntegrityHash } from '../../src/shared/snapshotIntegrity';
import { HASH_VERSION_V2 } from '../../src/shared/canonicalV2';

const snap = (id: string, n: number) => ({
  snapshotId: id, createdAtUtc: '2026-12-01T00:00:00.000Z', schemaVersion: 'L0',
  data: { permissionSchemes: [{ name: 'x', grants: n, holders: { group: 'jira-admins', level: n } }] },
});
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };

type Site = { name: string; stored: (n: number) => any; run: (n: number) => Promise<{ res: any; integrity: any }> };
const entryFor = (res: any, snapshotId: string): any => ((res?.data?.snapshots ?? res?.snapshots) ?? []).find((s: any) => s?.snapshotId === snapshotId);

const SITES: Site[] = [
  { name: 'site 1: valid stored snapshot',
    stored: (n) => snap('conv10-valid-0001', n),
    run: async (n) => { store.clear(); store.set('ft:snapshot:last:v1', snap('conv10-valid-0001', n));
      const res: any = await ft_getDashboardState_v1({ payload: {}, context: CTX }); return { res, integrity: entryFor(res, 'conv10-valid-0001')?.integrity }; } },
  { name: 'site 2: repaired snapshot',
    stored: (n) => snap('conv10-repaired-0001', n),
    run: async (n) => { store.clear(); repairedSnapshot = snap('conv10-repaired-0001', n);
      store.set('ft:snapshot:last:v1', { snapshotId: 'broken', createdAtUtc: 'not-utc', schemaVersion: 'L9', data: null });
      const res: any = await ft_getDashboardState_v1({ payload: {}, context: CTX }); return { res, integrity: entryFor(res, 'conv10-repaired-0001')?.integrity }; } },
  { name: 'site 3: governance snapshot',
    stored: (n) => snap('conv10-gov-0001', n),
    run: async (n) => { store.clear(); store.set('ft:snapshot:last:v1', snap('conv10-seed-0001', 1)); store.set('ft:snapshot:latest:governance', snap('conv10-gov-0001', n));
      const res: any = await ft_getDashboardState_v1({ payload: {}, context: CTX }); return { res, integrity: entryFor(res, 'conv10-gov-0001')?.integrity }; } },
];

beforeEach(() => { admin = false; vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); vi.spyOn(console, 'debug').mockImplementation(() => undefined); });

describe.each(SITES)('$name: resolver output vs the real verifier', (site) => {
  it('emits exactly one integrity object with a 64-hex value and hashVersion hv:2', async () => {
    const { res, integrity } = await site.run(1);
    expect(integrity, JSON.stringify(res).slice(0, 300)).toBeDefined();
    expect(integrity.algorithm).toBe('sha256');
    expect(integrity.value).toMatch(/^[0-9a-f]{64}$/);
    expect(integrity.hashVersion).toBe(HASH_VERSION_V2);
    expect(integrity.value).toBe(computeSnapshotIntegrityHash(site.stored(1)));
  });
  it('the emitted integrity verifies against the stored snapshot as hv:2 (ok:true)', async () => {
    const { integrity } = await site.run(1);
    expect(verifySnapshotIntegrity(site.stored(1), integrity)).toMatchObject({ ok: true, version: 'hv:2', coverage: 'FULL_CONTENT' });
  });
  it('nested-field-differing snapshots emit different values (the nested field is covered)', async () => {
    const a = await site.run(1); const b = await site.run(999);
    expect(b.integrity.value).not.toBe(a.integrity.value);
    expect(verifySnapshotIntegrity(site.stored(999), b.integrity)).toMatchObject({ ok: true, version: 'hv:2' });
  });
  it('negative: a tampered nested field fails verification (ok:false, still hv:2)', async () => {
    const { integrity } = await site.run(1);
    expect(verifySnapshotIntegrity(site.stored(999), integrity)).toMatchObject({ ok: false, version: 'hv:2' });
    const t = site.stored(1); t.data.permissionSchemes[0].holders.group = 'everyone';
    expect(verifySnapshotIntegrity(t, integrity).ok).toBe(false);
  });
  it('negative: the same value without its tag is read as legacy (hv:1-legacy, labelled) and fails; the stricter policy refuses it as a downgrade', async () => {
    const { integrity } = await site.run(1);
    const untagged = { algorithm: integrity.algorithm, value: integrity.value };
    const r = verifySnapshotIntegrity(site.stored(1), untagged);
    expect(r).toMatchObject({ ok: false, version: 'hv:1-legacy', coverage: 'TOP_LEVEL_SCALARS_ONLY' });
    expect(r.label).toMatch(/legacy/);
    // stricter policy (requireV2) on the generic checker: untagged is refused outright as DOWNGRADE_REFUSED
    return import('../../src/shared/canonicalV2').then(({ checkVersionedHash }) => {
      const strict = checkVersionedHash(undefined, integrity.value, () => computeSnapshotIntegrityHash(site.stored(1)) ?? '', () => '', { requireV2: true });
      expect(strict).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' });
    });
  });
  it('negative: a wrong version tag is refused (UNKNOWN_VERSION), also hv:1', async () => {
    const { integrity } = await site.run(1);
    for (const bad of ['hv:3', 'hv:1', 'HV:2', 2, true]) {
      expect(verifySnapshotIntegrity(site.stored(1), { ...integrity, hashVersion: bad })).toMatchObject({ ok: false, version: 'UNKNOWN', reason: 'UNKNOWN_VERSION' });
    }
  });
});

describe('third-site note: the Phase-1 entry on the repair path emits a STORED canonicalHash and computes none (out of scope for hv:2 tagging)', () => {
  it('passes the stored canonicalHash through unchanged, without hashVersion, and it is not a snapshotIntegrity hash', async () => {
    admin = true;
    store.clear();
    const stored = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const phase1 = { ...snap('conv10-repaired-0002', 1), canonicalHash: stored, riskModel: { finalRiskScore: 1 }, totals: { totalUsers: 1 } };
    repairedSnapshot = phase1;
    store.set('ft:snapshot:last:v1', { snapshotId: 'broken', createdAtUtc: 'not-utc', schemaVersion: 'L9', data: null });
    const res: any = await ft_getDashboardState_v1({ payload: {}, context: CTX });
    const entry = entryFor(res, stored);
    expect(entry, JSON.stringify(res).slice(0, 300)).toBeDefined();
    expect(entry.phase1).toBe(true);
    expect(entry.integrity.value).toBe(stored);
    expect(entry.integrity).not.toHaveProperty('hashVersion');
    // It is the access-intelligence canonicalHash (whole Phase-1 snapshot, own recursive canonicalisation), a different input from the 4-field snapshotIntegrity core:
    // tagging it hv:2 would make the real verifier report ok:false, so it must NOT be tagged. Pin both the untagged and the tagged verdict.
    expect(computeSnapshotIntegrityHash(phase1)).not.toBe(stored);
    expect(verifySnapshotIntegrity(phase1, { ...entry.integrity, hashVersion: HASH_VERSION_V2 }).ok).toBe(false);
    // the repaired-snapshot entry of the same response (site 2) is tagged and verifies
    const repairedEntry = ((res.data?.snapshots ?? res.snapshots) as any[]).find((s) => s.snapshotId === 'conv10-repaired-0002');
    expect(verifySnapshotIntegrity(phase1, repairedEntry.integrity)).toMatchObject({ ok: true, version: 'hv:2' });
  });
});

/** AST guard: no object literal may declare the same key twice, counting keys contributed by `...(cond ? { k } : {})` spreads. */
function duplicateKeys(source: string, fileName = 'x.ts'): Array<{ line: number; key: string }> {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const out: Array<{ line: number; key: string }> = [];
  const nameOf = (n: ts.PropertyName): string | null => (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) ? n.text : null);
  const spreadKeys = (e: ts.Expression): string[] => {
    if (ts.isParenthesizedExpression(e)) return spreadKeys(e.expression);
    if (ts.isConditionalExpression(e)) return [...new Set([...spreadKeys(e.whenTrue), ...spreadKeys(e.whenFalse)])];
    if (ts.isObjectLiteralExpression(e)) return e.properties.flatMap((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name && nameOf(p.name) ? [nameOf(p.name) as string] : []);
    return [];
  };
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const seen = new Set<string>();
      for (const p of node.properties) {
        const keys = ts.isSpreadAssignment(p) ? spreadKeys(p.expression) : ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p)) && p.name && nameOf(p.name) ? [nameOf(p.name) as string] : []);
        for (const k of keys) { if (seen.has(k)) out.push({ line: sf.getLineAndCharacterOfPosition(p.getStart()).line + 1, key: k }); seen.add(k); }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe('no duplicated key in an integrity object literal (static guard)', () => {
  it('the guard detects a duplicate (self-test, incl. a duplicate arriving through a conditional spread)', () => {
    expect(duplicateKeys(`const a = { integrity: { algorithm: 's', value: v, hashVersion: 'hv:2', hashVersion: 'hv:2' } };`)).toEqual([{ line: 1, key: 'hashVersion' }]);
    expect(duplicateKeys(`const a = { value: v, hashVersion: 'hv:2', ...(v ? { hashVersion: 'hv:2' } : {}) };`)).toEqual([{ line: 1, key: 'hashVersion' }]);
    expect(duplicateKeys(`const a = { value: v, ...(v ? { hashVersion: 'hv:2' } : {}) };`)).toEqual([]);
  });
  const resolverSrc = fs.readFileSync(path.resolve(__dirname, '../../src/gadget-resolver.ts'), 'utf8');
  it('gadget-resolver.ts: every object literal is free of duplicate keys', () => { expect(duplicateKeys(resolverSrc, 'gadget-resolver.ts')).toEqual([]); });
  it('every source file that emits hashVersion is free of duplicate keys in its object literals', () => {
    const root = path.resolve(__dirname, '../../src'); const bad: string[] = [];
    const walk = (d: string): void => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.ts$/.test(f.name) && !/\.test\.ts$/.test(f.name)) { const s = fs.readFileSync(p, 'utf8'); if (/hashVersion/.test(s)) for (const d2 of duplicateKeys(s, p)) bad.push(`${path.relative(root, p)}:${d2.line} ${d2.key}`); } } };
    walk(root);
    expect(bad).toEqual([]);
  });
  it('the resolver tags exactly the three computed sites (one hashVersion each) and the stored-hash Phase-1 entry stays untagged', () => {
    const sf = ts.createSourceFile('r.ts', resolverSrc, ts.ScriptTarget.Latest, true);
    const lits: Array<{ keys: string[]; computed: boolean; storedHash: boolean }> = [];
    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === 'integrity' && ts.isObjectLiteralExpression(n.initializer)) {
        const props = n.initializer.properties;
        const val = props.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'value');
        const tagged = props.filter((p) => ts.isSpreadAssignment(p) && /hashVersion/.test(p.getText())).length + props.filter((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'hashVersion').length;
        lits.push({ keys: [String(tagged)], computed: !!val && /integrityhash/i.test(val.initializer.getText()), storedHash: !!val && /\.canonicalHash$/.test(val.initializer.getText()) });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    const computed = lits.filter((l) => l.computed);
    expect(computed.length).toBe(3);
    for (const l of computed) expect(l.keys).toEqual(['1']);
    const stored = lits.filter((l) => l.storedHash);
    for (const l of stored) expect(l.keys).toEqual(['0']);
    expect(stored.length).toBe(1);
  });
});
