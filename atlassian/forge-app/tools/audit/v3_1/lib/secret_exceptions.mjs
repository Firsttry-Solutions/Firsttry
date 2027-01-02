// Phase 02: compares the finds of the history and tag search with the file of exceptions. Usage: node secret_exceptions.mjs <finds.tsv> <exceptions.json|-> <summary.json>
// A find is (kind, object, path, sha256 of the whole line). It is covered only by ONE entry with exactly those four values, one class and one reason. No pattern, folder, wildcard or "any commit".
// Exit 0: every find is covered and every entry is good. Exit 1: a find without an entry, a bad or double entry, or a class that may never be excepted. Any other exit: the check did not run.
import { readFileSync, existsSync } from 'node:fs';
const CLASSES = ['SYNTHETIC_FIXTURE', 'RESOLVER_OR_SYMBOL_NAME_MATCH', 'EXPIRED_TOKEN', 'PUBLIC_EXAMPLE_VALUE', 'UPSTREAM_PUBLIC_CODE', 'STRUCTURALLY_INVALID_NON_CREDENTIAL'];
const NEVER = ['GENUINE_CREDENTIAL', 'UNRESOLVED'];
const KEYS = ['kind', 'object', 'path', 'lineSha256', 'class', 'reason'];
const HEX40 = /^[0-9a-f]{40}$/, HEX64 = /^[0-9a-f]{64}$/;
const [, , findsFile, excFile, outFile, reportFile] = process.argv;
const bad = [], key = (k, o, p, h) => [k, o, p, h].join('\u0001');
const entries = excFile && excFile !== '-' && existsSync(excFile) ? (() => { try { return JSON.parse(readFileSync(excFile, 'utf8')); } catch { bad.push('exceptions file is not valid JSON'); return { entries: [] }; } })() : { entries: [] };
if (!entries || typeof entries !== 'object' || !Array.isArray(entries.entries) || Object.keys(entries).some((k) => k !== 'schema' && k !== 'entries')) bad.push('exceptions file must be {schema, entries:[...]}');
const list = Array.isArray(entries?.entries) ? entries.entries : [];
const byKey = new Map();
list.forEach((e, i) => {
  const at = `entry ${i + 1}`;
  if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).sort().join() !== [...KEYS].sort().join()) { bad.push(`${at}: fields are not exactly ${KEYS.join(', ')}`); return; }
  if (e.kind !== 'commit' && e.kind !== 'tag') bad.push(`${at}: kind must be commit or tag`);
  if (!HEX40.test(e.object)) bad.push(`${at}: object must be the full 40-hex commit or tag object`);
  if (typeof e.path !== 'string' || /[*?\[\]{}]/.test(e.path) || e.path.endsWith('/') || e.path.includes('\t')) bad.push(`${at}: path must be one file path without wildcards (empty for a commit or tag message)`);
  else if (/(^|\/)src\//.test(e.path)) bad.push(`${at}: no exception for a file under src`);
  if (!HEX64.test(e.lineSha256)) bad.push(`${at}: lineSha256 must be the sha256 of the whole line`);
  if (NEVER.includes(e.class)) bad.push(`${at}: class ${e.class} can never be excepted`);
  else if (!CLASSES.includes(e.class)) bad.push(`${at}: class is not one of the allowed classes`);
  if (typeof e.reason !== 'string' || e.reason.trim().length < 8 || e.reason.length > 200) bad.push(`${at}: reason must be 8 to 200 characters`);
  const k = key(e.kind, e.object, e.path, e.lineSha256);
  if (byKey.has(k)) bad.push(`${at}: double entry (same find as entry ${byKey.get(k) + 1})`); else byKey.set(k, i);
});
const finds = new Map();
for (const l of readFileSync(findsFile, 'utf8').split('\n')) { if (!l) continue; const [kind, object, path = '', sha = '', pat = ''] = l.split('\t'); finds.set(key(kind, object, path, sha), { kind, object, path, sha, pat }); }
const uncovered = [], used = new Set(); const perClass = {};
for (const [k, f] of finds) {
  const i = byKey.get(k);
  if (i === undefined) { uncovered.push(f); continue; }
  const e = list[i]; if (NEVER.includes(e?.class) || !CLASSES.includes(e?.class)) { uncovered.push(f); continue; }
  used.add(i); perClass[e.class] = (perClass[e.class] ?? 0) + 1;
}
const summary = { finds: finds.size, covered: used.size, uncovered: uncovered.length, entries: list.length, entriesWithoutFind: list.length - used.size, bad: bad.length, perClass, uncoveredFirst: uncovered.slice(0, 20).map((f) => `${f.kind} ${f.object.slice(0, 12)} ${f.path} ${f.sha.slice(0, 12)}`), badFirst: bad.slice(0, 20) };
if (reportFile) { const cov = (k) => (byKey.has(k) && !NEVER.includes(list[byKey.get(k)]?.class) && CLASSES.includes(list[byKey.get(k)]?.class) ? 'covered' : 'NOT COVERED'); (await import('node:fs')).writeFileSync(reportFile, [...finds].map(([k, f]) => `${f.kind} ${f.object} ${f.path || '(message)'} pattern ${f.pat || '?'} sha256 ${f.sha} ${cov(k)}`).join('\n') + '\n'); }
if (outFile) (await import('node:fs')).writeFileSync(outFile, JSON.stringify(summary, null, 1));
console.log(`finds ${summary.finds}, covered by an entry ${summary.covered}, without entry ${summary.uncovered}, bad entries ${summary.bad}, entries that cover no find ${summary.entriesWithoutFind}`);
process.exit(uncovered.length === 0 && bad.length === 0 ? 0 : 1);
