/**
 * Handler graph compile gate (R68): every handler module declared in manifest.yml and everything they import are compiled
 * with the repository's compiler options plus declaration emit, in memory (nothing is written). Any diagnostic that originates in a file of that graph fails the test. This catches errors that the
 * repository-wide `tsc --noEmit` hides among its 74 known errors in unshipped modules, and declaration diagnostics (TS4xxx, for example "Return type of exported function has or is using private
 * name") that only appear when declarations are produced. Known errors elsewhere in the repository are out of scope here.
 */
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import ts from 'typescript';
import YAML from 'yaml';

const ROOT = join(__dirname, '../..');
// Entry files = the handler modules the manifest actually declares (shipped graph), not a hard-coded list.
const manifest = YAML.parse(readFileSync(join(ROOT, 'manifest.yml'), 'utf8'));
const handlers: string[] = (manifest.modules?.function ?? []).map((f: { handler: string }) => f.handler);
const ENTRIES = [...new Set(handlers.map((h) => h.replace(/\.[A-Za-z0-9_]+$/, '')))].sort().map((m) => join(ROOT, 'src', `${m}.ts`));

describe('handler graph compiles with declaration emit', () => {
  it('every manifest handler resolves to a source file', () => {
    expect(ENTRIES.length).toBeGreaterThan(0);
    for (const e of ENTRIES) expect(existsSync(e), e).toBe(true);
  });

  it('has no diagnostic in any file a manifest handler imports', () => {
    const cfg = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined });
    expect(cfg).toBeTruthy();
    const options: ts.CompilerOptions = { ...cfg!.options, noEmit: false, emitDeclarationOnly: true, declaration: true, declarationMap: false, sourceMap: false, outDir: join(ROOT, '.handler-graph-out'), types: ['node'], typeRoots: [join(ROOT, 'node_modules/@types')], incremental: false, composite: false };
    const program = ts.createProgram({ rootNames: ENTRIES, options });
    const graph = program.getSourceFiles().filter((f) => !f.fileName.includes('/node_modules/') && f.fileName.startsWith(ROOT));
    expect(graph.length, 'the graph is the shipped handler graph').toBeGreaterThan(50);
    const diags: ts.Diagnostic[] = [...ts.getPreEmitDiagnostics(program)];
    const emit = program.emit(undefined, () => undefined, undefined, true);   // declarations only, discarded
    diags.push(...emit.diagnostics);
    const inGraph = new Set(graph.map((f) => f.fileName));
    const key = (d: ts.Diagnostic) => `${d.file!.fileName.slice(ROOT.length + 1)} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 200)}`;
    const found = [...new Set(diags.filter((d) => d.file !== undefined && inGraph.has(d.file.fileName)).map(key))].sort();
    const global = diags.filter((d) => d.file === undefined).map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 160)}`);
    // Ratchet: known historical diagnostics in the shipped graph are recorded (line-independent) in handler_graph_baseline.json.
    // A diagnostic outside the baseline fails (no new debt); a baseline entry that no longer occurs also fails (the baseline may
    // only shrink, and must be edited when debt is paid). Missing generated build files are NOT baseline: run `node tools/build_meta.mjs`.
    const baseline: string[] = JSON.parse(readFileSync(join(__dirname, 'handler_graph_baseline.json'), 'utf8')).known_historical_diagnostics;
    expect(found.filter((k) => !baseline.includes(k)), 'new diagnostics in the shipped handler graph').toEqual([]);
    expect(baseline.filter((k) => !found.includes(k)), 'stale baseline entries (debt paid: remove them)').toEqual([]);
    expect(global).toEqual([]);
  }, 180_000);

  it('the packaged gadget UI sources (excluding test files) compile with no diagnostic', () => {
    const uiRoot = join(ROOT, 'src/gadget-ui');
    const cfg = ts.getParsedCommandLineOfConfigFile(join(uiRoot, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined });
    expect(cfg).toBeTruthy();
    const isTest = (f: string) => /\/__tests__\//.test(f) || /\.(test|spec)\.tsx?$/.test(f);
    const roots = cfg!.fileNames.filter((f) => !f.includes('/node_modules/') && !isTest(f));
    expect(roots.length, 'the UI source set is not empty').toBeGreaterThan(5);
    const program = ts.createProgram({ rootNames: roots, options: { ...cfg!.options, noEmit: true } });
    const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.file === undefined || (!d.file.fileName.includes('/node_modules/') && !isTest(d.file.fileName)));
    const msgs = diags.map((d) => `${d.file ? d.file.fileName.slice(ROOT.length + 1) : '(global)'} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 160)}`);
    const found = [...new Set(msgs)].sort();
    // Same ratchet as the handler graph: known historical UI diagnostics are recorded; none may be added; the list may only shrink.
    const baseline: string[] = JSON.parse(readFileSync(join(__dirname, 'handler_graph_baseline.json'), 'utf8')).known_historical_ui_diagnostics;
    expect(found.filter((k) => !baseline.includes(k)), 'new diagnostics in the packaged UI sources').toEqual([]);
    expect(baseline.filter((k) => !found.includes(k)), 'stale UI baseline entries (debt paid: remove them)').toEqual([]);
  }, 180_000);
});
