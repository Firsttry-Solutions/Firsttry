/**
 * Executable proof that no file reachable from the manifest handler (src/gadget-resolver.ts) uses the unsupported legacy `storage`
 * export of @forge/api. The import graph is computed statically from literal static imports, re-exports, literal dynamic imports
 * and literal require() calls, then every reachable file is scanned (TypeScript AST) for legacy storage access.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

const ROOT = path.resolve(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'src', 'gadget-resolver.ts');

/** Owned by another engineer; each still has the single legacy call on the FT_SNAPSHOT_CHAIN_V1 record. The ONLY allow-listed files. */
const ALLOW_LISTED_LEGACY = ['src/governance/hashChain.ts', 'src/resolvers/ft_deleteSnapshots_v1.ts'];
/** Holds only an unused `storage` import (no call). Not edited here; tracked separately and asserted to be unused. */
const UNUSED_IMPORT_PENDING_REMOVAL = ['src/resolvers/ft_runAccessIntelligence_v1.ts'];

const LEGACY_PACKAGES = new Set(['@forge/api', '@forge/storage']);
const LEGACY_NAMES = new Set(['storage', 'startsWith', 'WhereConditions', 'FilterConditions', 'SortOrder', 'EntityStorageApi', 'QueryApi', 'GlobalStorage']);
const LEGACY_MEMBER_CALLS = new Set(['get', 'set', 'delete', 'query', 'list', 'getSecret', 'setSecret', 'deleteSecret', 'entity', 'getRecordCache', 'setRecordCache', 'deleteRecordCache']);

function resolveRelative(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, path.join(base, 'index.ts'), path.join(base, 'index.js')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

function moduleSpecifiers(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) out.push(n.moduleSpecifier.text);
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteralLike(n.moduleReference.expression)) out.push(n.moduleReference.expression.text);
    if (ts.isCallExpression(n) && n.arguments.length > 0 && ts.isStringLiteralLike(n.arguments[0])) {
      const isDynamicImport = n.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(n.expression) && n.expression.text === 'require';
      if (isDynamicImport || isRequire) out.push((n.arguments[0] as ts.StringLiteralLike).text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export function computeReachableGraph(entry: string): string[] {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const f = stack.pop() as string;
    if (seen.has(f)) continue;
    seen.add(f);
    if (!/\.(ts|tsx|js)$/.test(f)) continue;
    for (const spec of moduleSpecifiers(parse(f))) {
      const r = resolveRelative(f, spec);
      if (r && !seen.has(r)) stack.push(r);
    }
  }
  return [...seen].filter((f) => /\.(ts|tsx|js)$/.test(f)).map((f) => path.relative(ROOT, f).split(path.sep).join('/')).sort();
}

/** Strip parentheses, `as` casts, non-null assertions and angle-bracket casts: `(api as any).storage` is still `api.storage`. */
function unwrap(e: ts.Expression): ts.Expression {
  let cur = e;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isNonNullExpression(cur) || ts.isTypeAssertionExpression(cur)) cur = cur.expression;
  return cur;
}

interface Finding { line: number; what: string }

/** Every way a file can reach the legacy storage API through @forge/api or @forge/storage. */
function legacyFindings(file: string): { findings: Finding[]; importedBindings: string[]; bindingUses: number } {
  const sf = parse(path.join(ROOT, file));
  const findings: Finding[] = [];
  const legacyBindings = new Set<string>(); // local names bound to a legacy export
  const apiObjects = new Set<string>();     // local names bound to the whole @forge/api module / default export
  const importedBindings: string[] = [];
  const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  const noteBindingPattern = (name: ts.BindingName, pkg: string, n: ts.Node): void => {
    if (ts.isObjectBindingPattern(name)) {
      for (const el of name.elements) {
        const imported = (el.propertyName ?? el.name) as ts.Identifier;
        if (ts.isIdentifier(imported) && LEGACY_NAMES.has(imported.text) && ts.isIdentifier(el.name)) {
          legacyBindings.add(el.name.text); importedBindings.push(el.name.text);
          findings.push({ line: lineOf(n), what: `${pkg}: ${imported.text} (destructured)` });
        }
      }
    } else if (ts.isIdentifier(name)) apiObjects.add(name.text);
  };

  const visitImports = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && LEGACY_PACKAGES.has(n.moduleSpecifier.text)) {
      const pkg = n.moduleSpecifier.text;
      const clause = n.importClause;
      if (clause?.name) apiObjects.add(clause.name.text);
      const nb = clause?.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) apiObjects.add(nb.name.text);
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          const imported = (el.propertyName ?? el.name).text;
          if (LEGACY_NAMES.has(imported)) {
            legacyBindings.add(el.name.text); importedBindings.push(el.name.text);
            findings.push({ line: lineOf(el), what: `import ${imported} from ${pkg}` });
          }
        }
      }
    }
    if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) && LEGACY_PACKAGES.has(n.moduleSpecifier.text)) {
      const ex = n.exportClause;
      if (!ex) findings.push({ line: lineOf(n), what: `export * from ${n.moduleSpecifier.text}` });
      else if (ts.isNamedExports(ex)) for (const el of ex.elements) if (LEGACY_NAMES.has((el.propertyName ?? el.name).text)) findings.push({ line: lineOf(el), what: `re-export ${(el.propertyName ?? el.name).text} from ${n.moduleSpecifier.text}` });
    }
    // const { storage } = require('@forge/api'), const api = require('@forge/api'), await import('@forge/api')
    if (ts.isVariableDeclaration(n) && n.initializer) {
      let init: ts.Expression = n.initializer;
      if (ts.isAwaitExpression(init)) init = init.expression;
      if (ts.isAsExpression(init)) init = init.expression;
      if (ts.isCallExpression(init) && init.arguments.length > 0 && ts.isStringLiteralLike(init.arguments[0]) && LEGACY_PACKAGES.has(init.arguments[0].text)
        && (init.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(init.expression) && init.expression.text === 'require'))) noteBindingPattern(n.name, init.arguments[0].text, n);
    }
    ts.forEachChild(n, visitImports);
  };
  visitImports(sf);

  // Usage: any reference to a legacy binding, `<apiObject>.storage`, `<apiObject>.startsWith`, `<x>.requestStorage`, `<apiObject>['storage']`.
  let bindingUses = 0;
  const visitUses = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && legacyBindings.has(n.text)) {
      const p = n.parent;
      const isDeclaration = ts.isImportSpecifier(p) || ts.isBindingElement(p) || ts.isVariableDeclaration(p) && p.name === n;
      const isPropertyName = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n);
      if (!isDeclaration && !isPropertyName) { bindingUses++; findings.push({ line: lineOf(n), what: `use of legacy binding "${n.text}"` }); }
    }
    if (ts.isPropertyAccessExpression(n) && LEGACY_NAMES.has(n.name.text) && n.name.text !== 'WhereConditions') {
      const o = unwrap(n.expression);
      if (ts.isIdentifier(o) && apiObjects.has(o.text)) findings.push({ line: lineOf(n), what: `${o.text}.${n.name.text}` });
    }
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && LEGACY_NAMES.has(n.argumentExpression.text)) {
      const o = unwrap(n.expression);
      if (ts.isIdentifier(o) && apiObjects.has(o.text)) findings.push({ line: lineOf(n), what: `${o.text}['${n.argumentExpression.text}']` });
    }
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'requestStorage') findings.push({ line: lineOf(n), what: 'requestStorage (legacy storage accessor)' });
    // (anything).storage.<legacy method>(...) on a value that came from @forge/api
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && LEGACY_MEMBER_CALLS.has(n.expression.name.text)
      && ts.isPropertyAccessExpression(unwrap(n.expression.expression)) && (unwrap(n.expression.expression) as ts.PropertyAccessExpression).name.text === 'storage'
      && ts.isIdentifier(unwrap((unwrap(n.expression.expression) as ts.PropertyAccessExpression).expression))
      && apiObjects.has((unwrap((unwrap(n.expression.expression) as ts.PropertyAccessExpression).expression) as ts.Identifier).text)) {
      findings.push({ line: lineOf(n), what: `<api>.storage.${n.expression.name.text}()` });
    }
    ts.forEachChild(n, visitUses);
  };
  visitUses(sf);

  // De-duplicate (an import produces one finding; a use produces one more)
  const uniq = new Map<string, Finding>();
  for (const f of findings) uniq.set(`${f.line}:${f.what}`, f);
  return { findings: [...uniq.values()], importedBindings, bindingUses };
}

describe('shipped import graph contains no legacy @forge/api storage', () => {
  const graph = computeReachableGraph(ENTRY);

  it('computes a plausible reachable graph from the manifest handler', () => {
    expect(fs.readFileSync(path.join(ROOT, 'manifest.yml'), 'utf8')).toMatch(/handler:\s*gadget-resolver\.handler/);
    expect(graph).toContain('src/gadget-resolver.ts');
    expect(graph).toContain('src/phase6/snapshot_storage.ts');
    expect(graph).toContain('src/backbone/ledger.ts');
    expect(graph.length).toBeGreaterThan(80);
    // every allow-listed path really is in the shipped graph (so the allow-list cannot silently go stale)
    for (const f of [...ALLOW_LISTED_LEGACY, ...UNUSED_IMPORT_PENDING_REMOVAL]) expect(graph).toContain(f);
  });

  it('no reachable file other than the allow-listed ones uses legacy storage', () => {
    const offenders: string[] = [];
    for (const f of graph) {
      if (ALLOW_LISTED_LEGACY.includes(f) || UNUSED_IMPORT_PENDING_REMOVAL.includes(f)) continue;
      for (const x of legacyFindings(f).findings) offenders.push(`${f}:${x.line} ${x.what}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the allow-list is exactly the two files with the FT_SNAPSHOT_CHAIN_V1 legacy call, and they still use it only for that record', () => {
    expect([...ALLOW_LISTED_LEGACY].sort()).toEqual(['src/governance/hashChain.ts', 'src/resolvers/ft_deleteSnapshots_v1.ts']);
    for (const f of ALLOW_LISTED_LEGACY) {
      const r = legacyFindings(f);
      expect(r.importedBindings, f).toEqual(['storage']);
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      // every legacy storage call in these files targets HASH_CHAIN_STORAGE_KEY (the FT_SNAPSHOT_CHAIN_V1 record)
      const calls = src.match(/\bstorage\.(get|set|delete|query|getSecret|setSecret|deleteSecret)\(([^)]*)\)/g) ?? [];
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) expect(c, `${f}: ${c}`).toContain('HASH_CHAIN_STORAGE_KEY');
    }
  });

  it('the pending-removal file only carries an unused legacy import (no call)', () => {
    for (const f of UNUSED_IMPORT_PENDING_REMOVAL) {
      const r = legacyFindings(f);
      expect(r.bindingUses, f).toBe(0);
      expect(r.findings.every((x) => x.what.startsWith('import storage'))).toBe(true);
    }
  });

  it('migrated modules use @forge/kvs', () => {
    const users = graph.filter((f) => /from ['"]@forge\/kvs['"]/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    for (const f of ['src/backbone/storage.ts', 'src/backbone/ledger.ts', 'src/phase6/snapshot_storage.ts', 'src/infra/list_by_prefix.ts', 'src/status/collectSnapshotCore.ts', 'src/governance/actionLog.ts']) expect(users).toContain(f);
  });

  it('the scanner itself detects each way of reaching legacy storage (so a pass above is meaningful)', () => {
    const dir = fs.mkdtempSync(path.join(ROOT, 'tests', 'migration', '.scan-'));
    try {
      const cases: Array<[string, string]> = [
        ['a.ts', `import { storage } from '@forge/api';\nexport const f = () => storage.get('k');`],
        ['b.ts', `import api from '@forge/api';\nexport const f = () => (api as any).storage;`],
        ['c.ts', `import * as forgeApi from '@forge/api';\nexport const f = () => (forgeApi as any).storage;`],
        ['d.ts', `const { storage } = require('@forge/api');\nexport const f = () => storage.get('k');`],
        ['e.ts', `import { startsWith } from '@forge/api';\nexport const f = startsWith('x');`],
        ['f.ts', `export { storage } from '@forge/api';`],
        ['g.ts', `export const f = async () => { const { storage } = await import('@forge/api'); return storage.get('k'); };`],
      ];
      for (const [name, body] of cases) {
        fs.writeFileSync(path.join(dir, name), body);
        const rel = path.relative(ROOT, path.join(dir, name)).split(path.sep).join('/');
        expect(legacyFindings(rel).findings.length, name).toBeGreaterThan(0);
      }
      fs.writeFileSync(path.join(dir, 'ok.ts'), `import api from '@forge/api';\nimport { kvs } from '@forge/kvs';\nexport const f = () => [api.asApp(), kvs.get('k')];`);
      expect(legacyFindings(path.relative(ROOT, path.join(dir, 'ok.ts')).split(path.sep).join('/')).findings).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
