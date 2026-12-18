/**
 * Handler graph compile gate (R68): the three Forge entry files (`src/gadget-resolver.ts`, `src/enterprise/scheduled.ts`, `src/enterprise/consumer.ts`) and everything they import are compiled
 * with the repository's compiler options plus declaration emit, in memory (nothing is written). Any diagnostic that originates in a file of that graph fails the test. This catches errors that the
 * repository-wide `tsc --noEmit` hides among its 74 known errors in unshipped modules, and declaration diagnostics (TS4xxx, for example "Return type of exported function has or is using private
 * name") that only appear when declarations are produced. Known errors elsewhere in the repository are out of scope here.
 */
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import ts from 'typescript';

const ROOT = join(__dirname, '../..');
const ENTRIES = ['src/gadget-resolver.ts', 'src/enterprise/scheduled.ts', 'src/enterprise/consumer.ts'].map((f) => join(ROOT, f));

describe('handler graph compiles with declaration emit', () => {
  it('has no diagnostic in any file the three entry files import', () => {
    const cfg = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined });
    expect(cfg).toBeTruthy();
    const options: ts.CompilerOptions = { ...cfg!.options, noEmit: false, emitDeclarationOnly: true, declaration: true, declarationMap: false, sourceMap: false, outDir: join(ROOT, '.handler-graph-out'), types: ['node'], typeRoots: [join(ROOT, 'node_modules/@types')], incremental: false, composite: false };
    const program = ts.createProgram({ rootNames: ENTRIES, options });
    const graph = program.getSourceFiles().filter((f) => !f.fileName.includes('/node_modules/') && f.fileName.startsWith(ROOT));
    expect(graph.length, 'the graph is the shipped handler graph').toBeGreaterThan(200);
    const diags: ts.Diagnostic[] = [...ts.getPreEmitDiagnostics(program)];
    const emit = program.emit(undefined, () => undefined, undefined, true);   // declarations only, discarded
    diags.push(...emit.diagnostics);
    const inGraph = new Set(graph.map((f) => f.fileName));
    const mine = diags.filter((d) => d.file !== undefined && inGraph.has(d.file.fileName)).map((d) => { const p = d.file!.getLineAndCharacterOfPosition(d.start ?? 0); return `${d.file!.fileName.slice(ROOT.length + 1)}(${p.line + 1},${p.character + 1}) TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 160)}`; });
    const global = diags.filter((d) => d.file === undefined).map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 160)}`);
    expect(mine).toEqual([]); expect(global).toEqual([]);
  }, 180_000);
});
