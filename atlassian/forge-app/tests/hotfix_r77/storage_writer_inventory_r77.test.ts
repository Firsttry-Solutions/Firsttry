/**
 * HOTFIX r77 (storage keys): the shipped storage writer inventory is machine-checked.
 *   docs/hotfix/storage_writer_inventory_r77.json   the inventory (every storage write/delete call site reachable from the manifest's only runtime entry,
 *                                                    with key pattern, documented-contract compliance, delete-all coverage, readers, indexes, migrations, exports)
 *   docs/hotfix/STORAGE_WRITER_INVENTORY_R77.md      the same table for people
 * This test FAILS when a storage call site appears (or disappears) that the inventory does not list, when a writer's key pattern is outside the documented
 * Forge key format, or when a writer's keys are neither covered by delete-all nor explicitly excluded. One import-graph engine (tests/support/shippedGraph.mts)
 * and one family table (src/infra/legacyStorageFamilies.ts) are reused; the call-site scanner is tests/support/storageSites.mjs.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { computeReachableGraph, APP_ROOT, ENTRY_FILE } from '../support/shippedGraph.mts';
import { scanStorageSites } from '../support/storageSites.mjs';
import { LEGACY_FAMILIES, legacyFamilyOfKey } from '../../src/infra/legacyStorageFamilies';
import { DELETE_ALL_PREFIXES, POINTER_KEYS } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY } from '../../src/governance/hashChain';
import { DOCUMENTED_KEY_CONTRACT } from '../__mocks__/kvs-fake';

const INV_PATH = path.join(APP_ROOT, 'docs', 'hotfix', 'storage_writer_inventory_r77.json');
const inv: any = JSON.parse(fs.readFileSync(INV_PATH, 'utf8'));
const KEY_RE = new RegExp(inv.documentedKeyContract.keyRegexSource);
const siteId = (s: { file: string; member: string; keyExpr: string; n: number }) => `${s.file} :: ${s.member}(${s.keyExpr}) #${s.n}`;
/** Pure comparison used by the real checks and by the negative controls. */
export function diffInventory(scanned: Array<{ file: string; member: string; keyExpr: string; n: number }>, listed: Array<{ file: string; member: string; keyExpr: string; n: number }>) {
  const a = new Set(scanned.map(siteId)), b = new Set(listed.map(siteId));
  return { unlisted: [...a].filter((x) => !b.has(x)).sort(), stale: [...b].filter((x) => !a.has(x)).sort() };
}
const EXCLUDED_ALLOWED = new Set(['FIRST_RUN_RECORD', 'INSTALL_SETTINGS', 'MONITORING_CONFIG', 'ENTITY_LOCK']);

let graph: string[] = []; let reachable: Awaited<ReturnType<typeof scanStorageSites>>;
beforeAll(() => { graph = computeReachableGraph(ENTRY_FILE); reachable = scanStorageSites(APP_ROOT, graph); }, 120_000);

describe('the storage writer inventory matches the shipped code', () => {
  it('the entry is the manifest\'s only runtime handler', () => {
    const m = fs.readFileSync(path.join(APP_ROOT, 'manifest.yml'), 'utf8');
    expect([...m.matchAll(/handler:\s*([\w./-]+)/g)].map((x) => x[1])).toEqual([inv.manifestHandler]);
    expect(graph).toContain(inv.entry);
  });
  it('every storage write/delete call site reachable from the entry is listed, and nothing listed is stale', () => {
    const d = diffInventory(reachable.sites, inv.sites);
    expect(d.unlisted, 'NEW storage call site(s) not in docs/hotfix/storage_writer_inventory_r77.json: classify each (pattern, documented-key compliance, delete-all family, readers) before shipping').toEqual([]);
    expect(d.stale, 'inventory lists call sites that no longer exist').toEqual([]);
  });
  it('no binding of the storage client escapes the scan (aliased, passed on or destructured)', () => { expect(reachable.escapes).toEqual([]); });
  it('the set of files importing the key-value store equals the inventory', () => { expect(reachable.importers.slice().sort()).toEqual(inv.kvsImporters); });
  it('every registered resolver is listed', () => {
    const src = fs.readFileSync(ENTRY_FILE, 'utf8');
    expect([...new Set([...src.matchAll(/resolver\.define\('([^']+)'/g)].map((m) => m[1]))].sort()).toEqual(inv.registeredResolvers);
  });
  it('storage call sites in files OUTSIDE the shipped graph are the recorded ones (a new unshipped writer, or one that becomes shipped, is noticed)', () => {
    const all: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (['node_modules', 'gadget-ui', '__tests__'].includes(e.name)) continue; walk(p); } else if (/\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) all.push(path.relative(APP_ROOT, p).split(path.sep).join('/')); } };
    walk(path.join(APP_ROOT, 'src'));
    const outside = all.filter((f) => !graph.includes(f));
    const counts: Record<string, number> = {};
    for (const s of scanStorageSites(APP_ROOT, outside).sites) counts[s.file] = (counts[s.file] ?? 0) + 1;
    expect(counts).toEqual(inv.unshippedFilesWithStorageCalls);
    for (const f of Object.keys(inv.unshippedFilesWithStorageCalls)) expect(graph, `${f} is now shipped: classify its writers`).not.toContain(f);
  }, 120_000);
});

describe('every writer is classified against the documented key contract and delete-all', () => {
  it('every site belongs to a listed writer and every writer has a site', () => {
    const ids = new Set(inv.writers.map((w: any) => w.id));
    for (const s of inv.sites) expect(ids.has(s.writer), siteId(s)).toBe(true);
    // A writer without a site is allowed only as a HISTORICAL-ONLY record: no shipped code writes it any more, its data is covered by a delete-all family, and no shipped file names its keys.
    for (const w of inv.writers) {
      if (inv.sites.some((s: any) => s.writer === w.id)) continue;
      expect(w.historicalOnly, `${w.id} has no site and is not marked historical-only`).toBe(true);
      expect(w.writerLive, w.id).toBe(false);
      expect(w.deleteAllCoverage, w.id).toBe('LEGACY_FAMILY');
      for (const k of w.sampleKeys) {
        expect(legacyFamilyOfKey(k), `${k} must belong to family ${w.family}`).toBe(w.family);
        const hits = graph.filter((f: string) => f !== 'src/infra/legacyStorageFamilies.ts' && fs.readFileSync(path.join(APP_ROOT, f), 'utf8').includes(k));
        expect(hits, `shipped files naming the historical key ${k}`).toEqual([]);
      }
    }
  });
  it('the inventory quotes the same key contract the test store enforces', () => {
    expect(inv.documentedKeyContract.keyRegexSource).toBe(DOCUMENTED_KEY_CONTRACT.keyRegexSource);
    expect(inv.documentedKeyContract.maxKeyLength).toBe(DOCUMENTED_KEY_CONTRACT.maxKeyLength);
    expect(inv.documentedKeyContract.maxValueBytes).toBe(DOCUMENTED_KEY_CONTRACT.maxValueBytes);
    expect(inv.documentedKeyContract.maxObjectDepth).toBe(DOCUMENTED_KEY_CONTRACT.maxObjectDepth);
    const md = fs.readFileSync(path.join(APP_ROOT, 'docs', 'hotfix', 'STORAGE_WRITER_INVENTORY_R77.md'), 'utf8');
    for (const q of inv.documentedKeyContract.quoted.slice(0, 2)) expect(md).toContain(q);
  });
  it('no writer violates the documented key format; every sample key matches it and fits the length limit', () => {
    for (const w of inv.writers) {
      expect(['COMPLIANT', 'CONDITIONAL'], `${w.id} keyCompliance`).toContain(w.keyCompliance);
      if (w.keyCompliance === 'CONDITIONAL') expect(String(w.condition).length, `${w.id} must state its condition`).toBeGreaterThan(20);
      expect(w.sampleKeys.length, `${w.id} needs sample keys`).toBeGreaterThan(0);
      for (const k of w.sampleKeys) { expect(KEY_RE.test(k), `${w.id}: ${k}`).toBe(true); expect(k.length).toBeLessThanOrEqual(inv.documentedKeyContract.maxKeyLength); expect(k.includes('/'), `${w.id}: slash in ${k}`).toBe(false); }
    }
  });
  it('every writer\'s keys are covered by delete-all through its declared family/prefix/pointer, or excluded with a stated reason', () => {
    const famIds = new Set(LEGACY_FAMILIES.map((f) => f.id));
    for (const w of inv.writers) {
      for (const k of w.sampleKeys) {
        if (w.deleteAllCoverage === 'LEGACY_FAMILY') { expect(famIds.has(w.family), `${w.id}: unknown family ${w.family}`).toBe(true); expect(legacyFamilyOfKey(k), `${w.id}: ${k}`).toBe(w.family); }
        else if (w.deleteAllCoverage === 'GOVERNED_PREFIX') expect(DELETE_ALL_PREFIXES.some((p) => k.startsWith(p)), `${w.id}: ${k}`).toBe(true);
        else if (w.deleteAllCoverage === 'POINTER') expect([...POINTER_KEYS, CHAIN_HEAD_KEY, HASH_CHAIN_STORAGE_KEY].includes(k as any), `${w.id}: ${k}`).toBe(true);
        else if (w.deleteAllCoverage === 'OPERATIONAL') expect(k.startsWith('ft:delete:') || DELETE_ALL_PREFIXES.some((p) => k.startsWith(p)), `${w.id}: ${k}`).toBe(true);
        else if (w.deleteAllCoverage === 'EXCLUDED_BY_DESIGN') { expect(EXCLUDED_ALLOWED.has(w.family), `${w.id}: ${w.family} is not an approved exclusion`).toBe(true); expect(String(w.notes).length + String(w.liveVia).length, `${w.id} must say why it is excluded`).toBeGreaterThan(20); expect(legacyFamilyOfKey(k), `${w.id}: an excluded key must not be inside a family`).toBeNull(); }
        else throw new Error(`${w.id}: unknown coverage ${w.deleteAllCoverage}`);
      }
    }
  });
  it('every delete-all family has at least one inventoried writer (the family table and the inventory agree)', () => {
    const fams = new Set(inv.writers.map((w: any) => w.family));
    for (const f of LEGACY_FAMILIES) expect(fams.has(f.id), f.id).toBe(true);
    // writerLive in the family table is consistent with the inventory
    for (const f of LEGACY_FAMILIES) { const live = inv.writers.filter((w: any) => w.family === f.id).some((w: any) => w.writerLive); expect(live, `${f.id} writerLive`).toBe(f.writerLive); }
  });
  it('the refreshNow namespace uses the compliant prefix and no historical slash key is written by shipped code', () => {
    const w = inv.writers.find((x: any) => x.id === 'W26_COLLECTION');
    expect(w.family).toBe('COLLECTION_SNAPSHOTS'); expect(w.writerLive).toBe(true);
    for (const f of graph) { const t = fs.readFileSync(path.join(APP_ROOT, f), 'utf8'); if (f === 'src/status/collectionKeys.ts' || f === 'src/resolvers/ft_deleteSnapshots_v1.ts') continue; expect(/[`'"]t\/\$\{|[`'"]t\//.test(t), `${f} builds a t/ key`).toBe(false); }
  });
});

describe('negative controls: the inventory check is not vacuous', () => {
  const withTempSource = (body: string, run: (rel: string) => void) => {
    const dir = fs.mkdtempSync(path.join(APP_ROOT, 'tests', 'hotfix_r77', '.scan-'));
    try { const f = path.join(dir, 'writer.ts'); fs.writeFileSync(f, body); run(path.relative(APP_ROOT, f).split(path.sep).join('/')); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  it('an undeclared writer (a new kvs.set) is reported as unlisted', () => {
    withTempSource(`import { kvs } from '@forge/kvs';\nexport async function w(id: string) { await kvs.set('t/' + id + '/x', { a: 1 }); }\n`, (rel) => {
      const r = scanStorageSites(APP_ROOT, [rel]);
      expect(diffInventory(r.sites, inv.sites).unlisted).toHaveLength(1);
    });
  });
  it('an undeclared delete, a transaction write and a wrapper write are reported too', () => {
    withTempSource(`import { kvs } from '@forge/kvs';\nimport { storageSetJson } from '../../src/backbone/storage';\nexport async function w(k: string) { await kvs.delete(k); await kvs.transact().set(k, 1).execute(); await storageSetJson('ft:x', 1); }\n`, (rel) => {
      expect(diffInventory(scanStorageSites(APP_ROOT, [rel]).sites, inv.sites).unlisted.length).toBe(3);
    });
  });
  it('an aliased or passed-on storage client (which would hide writers) is reported as an escape', () => {
    withTempSource(`import { kvs } from '@forge/kvs';\nconst alias = kvs;\nexport const f = (x: unknown) => x;\nexport const g = () => f(kvs);\nexport async function w() { await alias.set('ft:ok', 1); }\n`, (rel) => {
      expect(scanStorageSites(APP_ROOT, [rel]).escapes.length).toBeGreaterThanOrEqual(2);
    });
  });
  it('the legacy @forge/api storage export is detected as a writer as well', () => {
    withTempSource(`import { storage } from '@forge/api';\nexport async function w() { await storage.set('ft:ok', 1); }\n`, (rel) => {
      expect(scanStorageSites(APP_ROOT, [rel]).sites).toHaveLength(1);
    });
  });
  it('a stale inventory entry is reported', () => {
    const d = diffInventory(reachable.sites.slice(1), inv.sites);
    expect(d.stale).toHaveLength(1);
  });
  it('a key outside the documented format fails the format check (slash, at-sign, empty, over-long)', () => {
    for (const bad of ['t/abc/snapshots/count', 'a@b', '', 'x'.repeat(501), '   ']) expect(KEY_RE.test(bad) && bad.length <= 500).toBe(false);
  });
});
