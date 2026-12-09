#!/usr/bin/env node
// R77 portability measurement. Counts non-test .ts/.tsx files per layer, files that import @forge/*, and files mentioning product vocabulary. Read-only, no dependencies.
// Usage: node tools/measure_portability.mjs [--json]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === '__tests__' || n === 'node_modules' ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) && !/\.(test|spec)\.tsx?$/.test(n) ? [p] : []; });
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const forgeImport = (s) => /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]@forge\//.test(strip(s));
const vocab = /jira|atlassian/i;
const layers = { 'src/domain (excl. platform)': (f) => f.includes('/domain/') && !f.includes('/domain/platform/'), 'src/domain/platform': (f) => f.includes('/domain/platform/'), 'src/infra': (f) => f.includes('/infra/'), 'src/resolvers': (f) => f.includes('/resolvers/') };
const all = walk(ROOT); const out = {};
for (const [name, pred] of Object.entries(layers)) {
  const fs = all.filter((f) => pred(relative(ROOT, f).replace(/^/, '/')));
  let forge = 0, mention = 0, mentionCode = 0;
  for (const f of fs) { const t = readFileSync(f, 'utf8'); if (forgeImport(t)) forge++; if (vocab.test(t)) mention++; if (vocab.test(strip(t))) mentionCode++; }
  out[name] = { files: fs.length, importForge: forge, mentionJiraOrAtlassianAnywhere: mention, mentionOutsideComments: mentionCode };
}
if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 2)); else for (const [k, v] of Object.entries(out)) console.log(`${k.padEnd(30)} files=${v.files} @forge-importing=${v.importForge} vocab(any)=${v.mentionJiraOrAtlassianAnywhere} vocab(code, non-comment)=${v.mentionOutsideComments}`);
