#!/usr/bin/env node
// the stored-shape inventory, MADE BY A PROGRAM FROM THE CODE (nothing is listed by hand). Run from atlassian/forge-app.
//   node tools/stored_shapes_inventory.mjs            print JSON
//   node tools/stored_shapes_inventory.mjs --write    write tests/ci/stored_shapes.lock.json (the committed lock; a test compares it with a fresh run)
// What it finds: (A) key families (storageKeys.ts), each with every file that reads or writes it, through its prefix, its key functions, or recordKey(kind); (B) strict checkers: compileStrict call sites AND hand-written key-set / validate*Record checks; (C) entity rows (manifest.yml);
// (D) direct writers: source files that write to storage, and whether each is tied to a family; (E) legacy (pre-enterprise) key patterns.
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const walk = (d, out = []) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); const s = statSync(p); if (s.isDirectory()) { if (n === 'gadget-ui' || n === '__tests__' || n === 'node_modules') continue; walk(p, out); } else if (/\.ts$/.test(n) && !/\.d\.ts$/.test(n)) out.push(p); } return out; };
const files = walk(SRC); const rel = (f) => relative(ROOT, f).split('\\').join('/');
const text = new Map(files.map((f) => [rel(f), readFileSync(f, 'utf8')]));
const KEYS = 'src/domain/enterprise/storageKeys.ts'; const sk = text.get(KEYS);

// (A) families
const families = [];
for (const m of sk.matchAll(/^\s{2}([A-Z_]+): (?:rec\('(\w+)', '(\w+)'|\{ prefix: `\$\{KEY_NAMESPACE\}(\w+):`, ttlClass: '?(\w+)'?)/gm)) {
  const id = m[1], recordKind = m[3] ?? null, prefix = m[2] ?? m[4], ttl = m[2] ? 'AUDIT_PERIOD_MAX_365D' : m[5];
  const fns = [...sk.matchAll(new RegExp(`export const (\\w+) = [^\\n]*KEY_FAMILIES\\.${id}\\b`, 'g'))].map((x) => x[1]);
  const pats = [new RegExp(`KEY_FAMILIES\\.${id}\\b`), ...fns.map((f) => new RegExp(`\\b${f}\\b`))];
  if (recordKind) { pats.push(new RegExp(`['"]${recordKind}['"]`)); }
  const users = [...text].filter(([f, t]) => f !== KEYS && pats.some((p) => p.test(t))).map(([f]) => f);
  families.push({ id, prefix: `ft:gov:v1:${prefix}:`, lifetime: ttl, recordKind, keyFunctions: fns, files: users });
}
// (B) checkers (by file and name; no line numbers, so that only a changed shape or checker turns the lock red, not a moved line)
const checkers = [];
for (const [f, t] of text) {
  for (const m of t.matchAll(/(?:const|let)\s+(\w+)\s*=\s*compileStrict\(([^)]*)\)/g)) {
    const arg = m[2].trim(); let body = arg;
    const sch = /^\w+$/.test(arg) ? new RegExp(`(?:const|let)\\s+${arg}\\s*(?::[^=]+)?=\\s*\\{`).exec(t) : null; if (sch) body = t.slice(sch.index, sch.index + 4000);
    const version = [...new Set([...body.matchAll(/\b(schemaVersion|formatVersion|version|v)\s*:\s*\{\s*(?:const|enum)/g)].map((x) => x[1]))].sort();
    checkers.push({ file: f, kind: 'compileStrict', name: m[1], versionField: version, additionalPropertiesFalse: /additionalProperties:\s*false/.test(body) });
  }
  for (const m of t.matchAll(/export function (validate\w*)\s*\(/g)) {
    if (/compileStrict/.test(t)) { if (checkers.some((c) => c.file === f)) continue; }
    const body = t.slice(m.index, m.index + 2500); if (!/Object\.keys\(|sort\(\)\.join\(','\)|!== 1\b|schemaVersion/.test(body)) continue;
    checkers.push({ file: f, kind: 'hand-written', name: m[1], versionField: /schemaVersion|\bversion\b/.test(body) ? ['(in code)'] : [], additionalPropertiesFalse: /Object\.keys\(/.test(body) });
  }
}
// (C) entity rows
const manifest = readFileSync(join(ROOT, 'manifest.yml'), 'utf8');
const entities = [...manifest.matchAll(/^\s+- name: (ft[a-z]+)\s*$/gm)].map((m) => m[1]);
// (D) direct writers
const WRITE = /\b(kvs?|storage|store|kvStore|entities?)\.(set|setSecret|delete|transact|put|write|create|replace)\(|\bkvs\.entity\(|\.transact\(/;
const writers = [...text].filter(([, t]) => WRITE.test(t)).map(([f, t]) => ({ file: f, tiedToFamily: families.some((fam) => fam.files.includes(f)) || /KEY_FAMILIES|storageKeys/.test(t) }));
// (E) legacy
const legacy = new Set(); for (const [f, t] of text) { if (/enterprise/.test(f)) continue; for (const m of t.matchAll(/['`](ft:[a-z0-9_:\-${}A-Z]+)/g)) legacy.add(m[1]); }
const out = { generatedFrom: 'atlassian/forge-app/src + manifest.yml (no hand-written rows)', counts: { families: families.length, checkers: checkers.length, checkersWithoutVersionField: checkers.filter((c) => c.versionField.length === 0).length, entities: entities.length, directWriters: writers.length, directWritersOutsideFamilies: writers.filter((w) => !w.tiedToFamily).length, legacyKeyPatterns: legacy.size }, families, checkers, entities, directWriters: writers, legacyKeyPatterns: [...legacy].sort() };
if (process.argv.includes('--write')) { writeFileSync(join(ROOT, 'tests/ci/stored_shapes.lock.json'), JSON.stringify(out, null, 1) + '\n'); console.log('written', JSON.stringify(out.counts)); } else process.stdout.write(JSON.stringify(out, null, 1) + '\n');
