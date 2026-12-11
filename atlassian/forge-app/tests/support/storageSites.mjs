/**
 * Storage call-site scanner (TypeScript type checker, no name heuristics). Finds every call that can write or delete in Forge hosted storage
 * (@forge/kvs key-value store, custom entities, transactions; and, defensively, the legacy @forge/api storage) in a list of files, and every
 * use of the imported `kvs` binding that is not a plain `kvs.<member>` access (an "escape": the binding passed on, aliased or destructured,
 * which would hide a writer from the scan). Used by tests/hotfix_r77/storage_writer_inventory.test.ts; the machine-readable inventory is
 * docs/hotfix/storage_writer_inventory_r77.json. One engine only: the import graph comes from tests/support/shippedGraph.mts.
 */
import { createRequire } from 'node:module';
import * as path from 'node:path';
const require = createRequire(import.meta.url);
const ts = require('typescript');

export const WRITE_MEMBERS = new Set(['set', 'setSecret', 'batchSet']);
export const DELETE_MEMBERS = new Set(['delete', 'deleteSecret', 'batchDelete']);
export const READ_MEMBERS = new Set(['get', 'getSecret', 'query']);
/** App functions that write the key they are given (their own kvs.set is keyed by a parameter), so the CALLERS decide which keys exist. */
export const WRITE_WRAPPERS = new Set(['storageSetJson', 'setWithRetention', 'commitWithRetention']);
const STORAGE_PKG = /node_modules[\\/]@forge[\\/](kvs|api|storage)[\\/]/;

function loadProgram(root, files) {
  const cfgPath = path.join(root, 'tsconfig.json');
  const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, root);
  const options = { ...parsed.options, noEmit: true, skipLibCheck: true, incremental: false, composite: false };
  return ts.createProgram(files.map((f) => path.join(root, f)), options);
}
const norm = (t) => t.replace(/\s+/g, ' ').trim();

/** @returns {{sites: Array<{file:string,line:number,member:string,kind:string,receiver:string,keyExpr:string,n:number}>, escapes: string[], importers: string[]}} */
export function scanStorageSites(root, files) {
  const program = loadProgram(root, files);
  const checker = program.getTypeChecker();
  const sites = [], escapes = [], importers = [];
  const seenKey = new Map();
  const fromStoragePkg = (type) => {
    const syms = [type.getSymbol?.(), type.aliasSymbol].filter(Boolean);
    for (const s of syms) for (const d of s.declarations ?? []) if (STORAGE_PKG.test(d.getSourceFile().fileName)) return true;
    if (type.isUnion?.()) return type.types.some(fromStoragePkg);
    return false;
  };
  for (const rel of files) {
    const sf = program.getSourceFile(path.join(root, rel));
    if (!sf) throw new Error(`storageSites: cannot load ${rel}`);
    const visit = (n) => {
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && /^@forge\/(kvs|storage)$/.test(n.moduleSpecifier.text)) importers.push(`${rel} <- ${n.moduleSpecifier.text}`);
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && WRITE_WRAPPERS.has(n.expression.text)) {
        const keyExpr = n.arguments[0] ? norm(n.arguments[0].getText(sf)) : '';
        const id = `${rel}#${n.expression.text}#${keyExpr}`;
        const k = (seenKey.get(id) ?? 0) + 1; seenKey.set(id, k);
        sites.push({ file: rel, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, member: n.expression.text, kind: 'WRAPPER', receiver: '', keyExpr, n: k });
      }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const member = n.expression.name.text;
        const kind = WRITE_MEMBERS.has(member) ? 'WRITE' : DELETE_MEMBERS.has(member) ? 'DELETE' : null;
        if (kind) {
          const recvType = checker.getTypeAtLocation(n.expression.expression);
          // Typed receiver (kvs, entity(), transaction builders) OR a receiver rooted at a binding imported from a Forge storage package (covers `storage`, which is `any` in this lockfile's typings).
          let root = n.expression.expression;
          while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root) || ts.isNonNullExpression(root) || ts.isParenthesizedExpression(root) || ts.isAsExpression(root)) root = root.expression;
          const rootDecl = ts.isIdentifier(root) ? checker.getSymbolAtLocation(root)?.declarations?.[0] : undefined;
          const rootSpec = rootDecl && (ts.isImportSpecifier(rootDecl) || ts.isImportClause(rootDecl) || ts.isNamespaceImport(rootDecl)) ? (rootDecl.parent?.parent?.moduleSpecifier ?? rootDecl.parent?.parent?.parent?.moduleSpecifier)?.text : undefined;
          if (fromStoragePkg(recvType) || (rootSpec && /^@forge\/(kvs|api|storage)$/.test(rootSpec))) {
            const keyExpr = n.arguments[0] ? norm(n.arguments[0].getText(sf)) : '';
            const id = `${rel}#${member}#${keyExpr}`;
            const k = (seenKey.get(id) ?? 0) + 1; seenKey.set(id, k);
            sites.push({ file: rel, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, member, kind, receiver: norm(n.expression.expression.getText(sf)).slice(0, 80), keyExpr, n: k });
          }
        }
      }
      // An imported storage binding used other than as `<binding>.<member>` (aliased, passed on, destructured, re-exported) can hide a writer.
      if (ts.isIdentifier(n)) {
        const sym = checker.getSymbolAtLocation(n);
        const decl = sym?.declarations?.[0];
        const isImportBinding = decl && (ts.isImportSpecifier(decl) || ts.isImportClause(decl) || ts.isNamespaceImport(decl)) && ts.isStringLiteral((decl.parent?.parent?.moduleSpecifier ?? decl.parent?.parent?.parent?.moduleSpecifier) ?? {});
        if (isImportBinding) {
          const spec = (decl.parent?.parent?.moduleSpecifier ?? decl.parent?.parent?.parent?.moduleSpecifier)?.text;
          const p = n.parent;
          const isDecl = decl === p || p === decl.parent || ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p);
          if (spec === '@forge/kvs' && /^(kvs|default)$/.test(decl.propertyName?.text ?? decl.name?.text ?? 'kvs') && !isDecl) {
            const plain = ts.isPropertyAccessExpression(p) && p.expression === n;
            if (!plain) escapes.push(`${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} ${norm(p.getText(sf)).slice(0, 80)}`);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { sites, escapes, importers };
}
