/**
 * Unmocked runtime contract of the shipped handler graph (R70 task A). Uses the ACTUALLY INSTALLED @forge packages (no vi.mock) and checks, over every module a
 * manifest handler imports:
 *   1 named imports from @forge/api and @forge/resolver exist as runtime exports (types can lie; mocks hide it);
 *   2 every `storage.<method>(` call names a method the installed storage object actually has (storage.list does not exist);
 *   3 `storage.set(key, value, { ttl })`: the installed storage.set takes two arguments, so a third (TTL) argument is silently ignored: record, never assume expiry;
 *   4 every bare package import resolves from the installed node_modules (missing runtime dependency);
 *   5 every manifest handler file exists and exports a function with the declared name.
 * 6 (R72) named imports and kvs.<method> calls resolve against the real @forge/kvs; kvs.set must accept an options argument.
 * KNOWN_DEFECTS is empty since the @forge/kvs migration removed the five main violations; the ratchet keeps it so, and RUNTIME_CONTRACT_STRICT=1 passes.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { builtinModules } from 'node:module';
import ts from 'typescript';
import YAML from 'yaml';

const ROOT = join(__dirname, '../..');
const req = createRequire(join(ROOT, 'package.json'));
const manifest = YAML.parse(readFileSync(join(ROOT, 'manifest.yml'), 'utf8'));
const handlerDecls: string[] = (manifest.modules?.function ?? []).map((f: { handler: string }) => f.handler);
const ENTRIES = [...new Set(handlerDecls.map((h) => h.replace(/\.[A-Za-z0-9_]+$/, '')))].sort().map((m) => join(ROOT, 'src', `${m}.ts`));

/** Zero known defects since the @forge/kvs migration (R72). A new violation fails the contract; do not add entries to hide one. */
const KNOWN_DEFECTS: readonly string[] = [];

function scan() {
  const cfg = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })!;
  const program = ts.createProgram({ rootNames: ENTRIES, options: cfg.options });
  const graph = program.getSourceFiles().filter((f) => !f.fileName.includes('/node_modules/') && f.fileName.startsWith(join(ROOT, 'src') + '/'));
  const api = req('@forge/api'); const resolver = req('@forge/resolver');
  const kvsPkg = req('@forge/kvs');
  const runtime: Record<string, Record<string, unknown>> = { '@forge/api': api, '@forge/resolver': resolver, '@forge/kvs': kvsPkg };
  const found = new Set<string>(); const missingDeps = new Set<string>();
  const storage = api.storage as Record<string, unknown>;
  for (const sf of graph) {
    const rel = relative(ROOT, sf.fileName);
    const visit = (n: ts.Node): void => {
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
        const spec = n.moduleSpecifier.text;
        if (!spec.startsWith('.') && !spec.startsWith('node:') && !builtinModules.includes(spec)) {
          try { req.resolve(spec); } catch { missingDeps.add(`${rel} ${spec}`); }
        }
        const nb = n.importClause?.namedBindings;
        if (runtime[spec] && nb && ts.isNamedImports(nb)) for (const el of nb.elements) { const name = (el.propertyName ?? el.name).text; if (!(name in runtime[spec])) found.add(`IMPORT ${rel} ${spec}:${name}`); }
      }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'storage') {
        const m = n.expression.name.text;
        if (!(m in storage)) found.add(`STORAGE_UNSUPPORTED ${rel} storage.${m}`);
        if (m === 'set' && n.arguments.length >= 3 && typeof storage.set === 'function' && (storage.set as (...a: unknown[]) => unknown).length < 3) found.add(`TTL_IGNORED ${rel} storage.set`);
      }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'kvs') {
        const m = n.expression.name.text;
        if (!(m in kvsPkg.kvs)) found.add(`KVS_UNSUPPORTED ${rel} kvs.${m}`);
        if (m === 'set' && n.arguments.length >= 3 && (kvsPkg.kvs.set as (...a: unknown[]) => unknown).length < 3) found.add(`KVS_OPTIONS_IGNORED ${rel} kvs.set`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { found: [...found].sort(), missingDeps: [...missingDeps].sort(), graphSize: graph.length };
}
const result = scan();

describe('unmocked runtime contract of the shipped handler graph', () => {
  it('scans a real graph with the real installed packages', () => {
    expect(result.graphSize).toBeGreaterThan(50);
    expect(typeof (req('@forge/api').storage as { get: unknown }).get).toBe('function');
  });
  it('has no runtime dependency missing from the install', () => { expect(result.missingDeps).toEqual([]); });
  it('introduces no runtime-contract violation beyond the recorded known defects, and every known defect still reproduces', () => {
    expect(result.found.filter((k) => !KNOWN_DEFECTS.includes(k)), 'NEW runtime-contract violations').toEqual([]);
    expect(KNOWN_DEFECTS.filter((k) => !result.found.includes(k)), 'fixed defects must be removed from KNOWN_DEFECTS').toEqual([]);
  });
  it.runIf(process.env.RUNTIME_CONTRACT_STRICT === '1')('STRICT: no violation of any kind (zero known defects)', () => { expect(result.found).toEqual([]); });
  it('every manifest handler file exists and exports the declared function', async () => {
    for (const decl of handlerDecls) {
      const [mod, fn] = [decl.replace(/\.[A-Za-z0-9_]+$/, ''), decl.split('.').pop()!];
      const file = join(ROOT, 'src', `${mod}.ts`);
      expect(existsSync(file), file).toBe(true);
      const src = readFileSync(file, 'utf8');
      expect(new RegExp(`export\\s+(async\\s+)?(function\\s+${fn}\\b|const\\s+${fn}\\b|\\{[^}]*\\b${fn}\\b[^}]*\\})`).test(src), `${decl} is not exported by ${mod}`).toBe(true);
    }
  });
  it('@forge/kvs: the named exports and methods the app uses exist in the REAL installed package, and kvs.set takes an options argument (TTL honoured)', () => {
    const k = req('@forge/kvs');
    for (const n of ['kvs', 'WhereConditions']) expect(n in k, n).toBe(true);
    for (const m of ['get', 'set', 'delete', 'query']) expect(typeof k.kvs[m], `kvs.${m}`).toBe('function');
    expect(k.kvs.set.length).toBeGreaterThanOrEqual(3);
    expect(typeof k.WhereConditions.beginsWith).toBe('function');
    expect(typeof k.kvs.query().where).toBe('function');
  });
  it('@forge/kvs is a declared runtime dependency, pinned exactly, with its @forge/api pinned by override (main stays on @forge/api 7.0.0)', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.dependencies['@forge/kvs']).toBe('2.1.3');
    expect(pkg.dependencies['@forge/api']).toBe('7.0.0');
    expect(pkg.overrides['@forge/kvs']['@forge/api']).toBe('8.5.1');
    expect(pkg.dependencies['@forge/events']).toBeUndefined();
  });
  it('the unsupported methods and ignored TTL are real properties of the installed package, not artefacts of the scan', () => {
    const s = req('@forge/api').storage as Record<string, unknown>;
    expect('list' in s).toBe(false);
    expect((s.set as (...a: unknown[]) => unknown).length).toBeLessThan(3);
    expect('api' in req('@forge/api')).toBe(false);
  });
});
