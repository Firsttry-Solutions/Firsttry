// Type-check the gadget page with its own tsconfig (the root tsconfig excludes it). Used by tests/ci/ui_page_typecheck.test.ts; `--write` records the baseline.
// Diagnostics of test files (src/__tests__, *.test.ts) are not counted: the page is what ships.
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
const ts = createRequire(import.meta.url)('typescript');
// names that are not in scope (TS2304 cannot find name, TS2552 did you mean, TS2663/TS2686 namespace/global misuse, TS18004 shorthand property without a value, TS2503 namespace not found)
export const SCOPE_CODES = new Set([2304, 2552, 2663, 2686, 18004, 2503]);
const isTest = (f) => /(^|\/)__tests__\//.test(f) || /\.test\.ts$/.test(f);
export function uiTypecheck(app, { extra = {} } = {}) {
  const root = resolve(app, 'src/gadget-ui'); const cfgPath = join(root, 'tsconfig.json');
  const c = ts.readConfigFile(cfgPath, ts.sys.readFile); const p = ts.parseJsonConfigFileContent(c.config, ts.sys, root);
  const host = ts.createCompilerHost(p.options); const read = host.readFile.bind(host); const exists = host.fileExists.bind(host);
  const planted = new Map(Object.entries(extra).map(([k, v]) => [join(root, k), v]));
  host.readFile = (f) => (planted.has(f) ? planted.get(f) : read(f)); host.fileExists = (f) => planted.has(f) || exists(f);
  const program = ts.createProgram([...p.fileNames, ...planted.keys()], { ...p.options, noEmit: true }, host);
  const diagnostics = []; const counts = {};
  for (const d of ts.getPreEmitDiagnostics(program)) {
    if (!d.file || d.category !== ts.DiagnosticCategory.Error) continue;
    const rel = relative(root, d.file.fileName); if (rel.startsWith('..') || rel.includes('node_modules') || isTest(rel)) continue;
    const { line } = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
    diagnostics.push({ file: rel, line: line + 1, code: d.code, text: `${rel}(${line + 1}): TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 160)}` });
    counts[rel] = counts[rel] || {}; counts[rel]['TS' + d.code] = (counts[rel]['TS' + d.code] || 0) + 1;
  }
  const unresolved = new Set();
  for (const sf of program.getSourceFiles()) {
    const rel = relative(root, sf.fileName); if (sf.isDeclarationFile || rel.startsWith('..') || rel.includes('node_modules') || isTest(rel)) continue;
    for (const i of ts.preProcessFile(sf.text, true, true).importedFiles) if (i.fileName.startsWith('.') && !ts.resolveModuleName(i.fileName, sf.fileName, p.options, host).resolvedModule) unresolved.add(`${rel} -> ${i.fileName}`);
  }
  const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, Object.fromEntries(Object.keys(o[k]).sort().map((q) => [q, o[k][q]]))]));
  return { diagnostics, counts: sorted(counts), unresolved: [...unresolved].sort() };
}
if (import.meta.url === 'file://' + process.argv[1]) {
  const app = resolve(dirname(new URL(import.meta.url).pathname), '..', '..'); const r = uiTypecheck(app);
  const scope = r.diagnostics.filter((d) => SCOPE_CODES.has(d.code));
  if (scope.length) { console.log('name-resolution errors (never recorded):\n' + scope.map((d) => '  ' + d.text).join('\n')); process.exit(1); }
  if (process.argv.includes('--write')) {
    const out = join(app, 'tests/ci/ui_typecheck_baseline.json');
    writeFileSync(out, JSON.stringify({ _doc: 'Type errors of the gadget page (src/gadget-ui/src), per file and code, and imports that do not resolve. The counts may only go down: node tools/ci/ui_typecheck.mjs --write after a fix. Name-resolution errors are never recorded.', errors: r.counts, unresolvedImports: r.unresolved }, null, 2) + '\n'); console.log('wrote', out, 'files:', Object.keys(r.counts).length, 'errors:', r.diagnostics.length);
  } else { console.log('errors:', r.diagnostics.length, 'files:', Object.keys(r.counts).length); }
  void existsSync; void readFileSync;
}
