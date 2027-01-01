// Phase 8 warning triage, one row per scanner finding (rule, file, line, column, sha-256 of the exact source the scanner flagged), compared with a COMMITTED register.
// The source is read with the TypeScript compiler (types, constants, call arguments), never with line regexes.
//   automatic decisions (only where the source proves them):  NOT_SHIPPED (file unreachable from every manifest function and UI entry), NO_DATA_CONSTANT (every argument is a constant),
//     BOUNDED_BY_TYPE (every argument has a boolean / number / literal-union type), SANITISED (argument is a product log sanitiser call)
//   everything else is OPEN until a row in the register carries a decision with who read it and what each value can hold.
// Red (exit code 1) when: a finding has no row in the register, a row has no finding (moved, changed or removed code), an automatic result differs from the register, a reviewed row lacks who/evidence,
//   the scanner reported errors or skipped rules, or the reader could not find the flagged call. Exit code 3 when every row matches but a SHIPPED row is still OPEN.
// usage: node phase8_triage.mjs <semgrep.json> <app dir> <register.json> [<out.jsonl>] [--write]   (--write keeps reviewed rows whose key and hash still match, rewrites the rest)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, normalize, resolve } from 'node:path';

const require_ = createRequire(import.meta.url);
const ts = require_('typescript');
const SRC_EXT = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx'];
const sha = (s) => createHash('sha256').update(s).digest('hex');
export const SANITISERS = ['safeToken', 'errorFields', 'tenantRef', 'subjectRef', 'auditSubjectRef'];
// A sanitiser counts only when the name RESOLVES (through its import) to the product's own module: src/shared/safeLog (server) or src/gadget-ui/src/uiSafeLog (page twin).
// A local function that happens to be called safeToken, or one imported from anywhere else, decides nothing. Without type information nothing is proven.
const SANITISER_FILES = [/\/src\/shared\/safeLog\.(ts|js)$/, /\/src\/gadget-ui\/src\/uiSafeLog\.(ts|js)$/];
const FIELDS_OF_ERRORFIELDS = new Set(['errorClass', 'errorCode']);
function sanitiserName(call, checker) {
  call = stripWrap(call); if (!checker || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || !SANITISERS.includes(call.expression.text)) return null;
  let sym = checker.getSymbolAtLocation(call.expression); if (!sym) return null;
  if (sym.flags & ts.SymbolFlags.Alias) { try { sym = checker.getAliasedSymbol(sym); } catch { return null; } }
  const ok = (sym.declarations ?? []).some((d) => SANITISER_FILES.some((re) => re.test(d.getSourceFile().fileName.replace(/\\/g, '/'))));
  return ok ? call.expression.text : null;
}

// ---------- reachability from the manifest functions and the UI entry ----------
export function resolveImport(from, spec, exists) {
  if (!spec.startsWith('.')) return null;
  const base = normalize(join(dirname(from), spec));
  for (const c of [base, ...SRC_EXT.map((e) => base + e), ...SRC_EXT.map((e) => join(base, 'index' + e)), base.replace(/\.(m?js)$/, '.ts')]) if (SRC_EXT.some((e) => c.endsWith(e)) && exists(c)) return c;
  return null;
}
export function importsOf(path, text) {
  const sf = ts.preProcessFile(text, true, true); return [...sf.importedFiles.map((i) => i.fileName)];
}
export function reachable(entries, readText, exists) {
  const seen = new Set(); const q = [...entries];
  while (q.length) { const f = q.pop(); if (seen.has(f) || !exists(f)) continue; seen.add(f); for (const s of importsOf(f, readText(f))) { const r = resolveImport(f, s, exists); if (r && !seen.has(r)) q.push(r); } }
  return seen;
}
export function buildReach(app, exists, read) {
  const manifest = read('manifest.yml'); const handlers = [...manifest.matchAll(/^\s+handler:\s*(\S+)\.handler\s*$/gm)].map((m) => m[1]);
  const entries = handlers.flatMap((h) => SRC_EXT.map((e) => 'src/' + h + e)).filter(exists);
  const html = exists('src/gadget-ui/index.html') ? read('src/gadget-ui/index.html') : '';
  const uiEntries = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => normalize(join('src/gadget-ui', m[1]))).map((p) => SRC_EXT.map((e) => p.replace(/\.(m?js)$/, '') + e).concat(p)).flat().filter(exists);
  if (entries.length === 0 || uiEntries.length === 0) throw new Error('no manifest function entry or UI entry found: reachability cannot be established');
  return { backend: reachable(entries, read, exists), ui: reachable(uiEntries, read, exists) };
}

// ---------- reading the flagged source ----------
function loadPrograms(app) {
  const mk = (cfgRel) => {
    const cfgPath = join(app, cfgRel); if (!existsSync(cfgPath)) return null;
    const c = ts.readConfigFile(cfgPath, ts.sys.readFile); const p = ts.parseJsonConfigFileContent(c.config, ts.sys, dirname(cfgPath));
    return ts.createProgram(p.fileNames, { ...p.options, noEmit: true });
  };
  return [mk('tsconfig.json'), mk('src/gadget-ui/tsconfig.json')].filter(Boolean);
}
// Types are only as good as the program: a relative import that does not resolve (a generated build file that was not generated) turns every value from it into `any`, so the result would depend on the machine.
export function unresolvedImports(programs, app) {
  const bad = new Set();
  for (const p of programs) { const o = p.getCompilerOptions(); for (const sf of p.getSourceFiles()) {
    if (sf.isDeclarationFile || !sf.fileName.startsWith(app + '/') || sf.fileName.includes('/node_modules/')) continue;
    for (const i of ts.preProcessFile(sf.text, true, true).importedFiles) if (i.fileName.startsWith('.') && !ts.resolveModuleName(i.fileName, sf.fileName, o, ts.sys).resolvedModule && !ts.sys.fileExists(join(dirname(sf.fileName), i.fileName))) bad.add(`${sf.fileName.slice(app.length + 1)} imports ${i.fileName}`);
  } }
  return [...bad].sort();
}
function sourceOf(programs, app, rel, text) {
  const abs = join(app, rel);
  for (const p of programs) { const sf = p.getSourceFile(abs); if (sf) return { sf, checker: p.getTypeChecker() }; }
  return { sf: ts.createSourceFile(rel, text, ts.ScriptTarget.ES2020, true), checker: null };
}
const charPos = (text, byteOffset) => Buffer.from(text).subarray(0, byteOffset).toString().length;
function nodeAt(sf, pos, kinds) { let best = null; (function v(n) { if (n.getStart(sf) === pos && kinds(n)) best = best && best.getEnd() >= n.getEnd() ? best : n; if (n.getStart(sf) <= pos && pos < n.getEnd()) ts.forEachChild(n, v); })(sf); return best; }
const stripWrap = (e) => { while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || (ts.isTypeAssertionExpression && ts.isTypeAssertionExpression(e))) e = e.expression; return e; };
const isTypeBounded = (t) => (t.isUnion() ? t.types : [t]).every((x) => x.flags & (ts.TypeFlags.BooleanLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.StringLiteral | ts.TypeFlags.NumberLiteral | ts.TypeFlags.EnumLike));
// A value is BOUNDED only by its compile-time type, and only when that type was not put there by an assertion (`as T`, `<T>x`): an assertion tells the compiler what a value is and proves nothing about it.
// The proof is NOT checked at run time, so every bounded row says so. Method NAMES prove nothing (a method called count or max can return text): only the type of the call decides.
const rootIdent = (e) => { e = stripWrap(e); while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression; return ts.isIdentifier(e) ? e : null; };
const ANYISH = (t) => !!(t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
// where a value of a bounded type really comes from: a declared type is a CLAIM, and the compiler accepts `any` for any declared type
//   const q: 'x' | 'y' = req.payload.groupName   and   function f(n: number) {}  f(anyValue)   both compile; the row stays open. Chains are followed to a depth of 4.
const siteIndex = new WeakMap();
function callSitesOf(checker, programs) {
  if (siteIndex.has(checker)) return siteIndex.get(checker);
  const sites = new Map(), escaped = new Set(); const symOf = (n) => { let s = checker.getSymbolAtLocation(n); if (s && s.flags & ts.SymbolFlags.Alias) { try { s = checker.getAliasedSymbol(s); } catch { /* keep */ } } return s; };
  for (const p of programs) { if (p.getTypeChecker() !== checker) continue; for (const sf of p.getSourceFiles()) {
    if (sf.isDeclarationFile || sf.fileName.includes('/node_modules/')) continue;
    (function v(n) {
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) { const c = ts.isCallExpression(n) ? stripWrap(n.expression) : n.expression; const id = ts.isIdentifier(c) ? c : ts.isPropertyAccessExpression(c) ? c.name : null; const sy = id && symOf(id); if (sy) { if (!sites.has(sy)) sites.set(sy, []); sites.get(sy).push(n); } }
      if (ts.isIdentifier(n) && !(ts.isCallExpression(n.parent) && n.parent.expression === n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n && ts.isCallExpression(n.parent.parent) && n.parent.parent.expression === n.parent) && !ts.isFunctionLike(n.parent) && !ts.isImportSpecifier(n.parent) && !ts.isExportSpecifier(n.parent) && !ts.isImportClause(n.parent)) { const sy = symOf(n); if (sy) escaped.add(sy); }
      ts.forEachChild(n, v);
    })(sf);
  } }
  const r = { sites, escaped, programs }; siteIndex.set(checker, r); return r;
}
function anyOrigin(e, checker, programs, depth = 0) {
  if (!checker || depth > 4) return depth > 4 ? 'the chain of assignments is longer than the reader follows' : null;
  e = stripWrap(e); const id = rootIdent(e); if (!id) return null;
  const sym = checker.getSymbolAtLocation(id); const d0 = sym?.valueDeclaration; if (!d0) return null;
  let d = d0; while (d && ts.isBindingElement(d)) d = d.parent.parent;
  if (ts.isVariableDeclaration(d)) {
    if (d.initializer) { const it = checker.getTypeAtLocation(d.initializer); if (ANYISH(it)) return `${id.text} is declared with a type but filled from a value of type ${checker.typeToString(it)}`; if (ts.isIdentifier(stripWrap(d.initializer)) || ts.isPropertyAccessExpression(stripWrap(d.initializer))) { const r = anyOrigin(d.initializer, checker, programs, depth + 1); if (r) return r; } }
    if (!(d.parent.flags & ts.NodeFlags.Const)) {   // let / var: every later assignment counts
      const sf = d.getSourceFile(); let bad = null;
      (function v(n) { if (!bad && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && checker.getSymbolAtLocation(n.left) === sym) { if (ANYISH(checker.getTypeAtLocation(n.right))) bad = `${id.text} is assigned a value of type any`; else if (ts.isIdentifier(stripWrap(n.right)) || ts.isPropertyAccessExpression(stripWrap(n.right))) bad = anyOrigin(n.right, checker, programs, depth + 1); } ts.forEachChild(n, v); })(sf);
      if (bad) return bad; if (!d.initializer && !ts.isForOfStatement(d.parent.parent) && !ts.isForInStatement(d.parent.parent)) return `${id.text} has a declared type and no initial value; the reader cannot see where it is filled`;
    }
    return null;
  }
  if (ts.isParameter(d)) {
    const fn = d.parent; if (!fn || !ts.isFunctionLike(fn)) return null; const idx = fn.parameters.indexOf(d);
    let fsym = null; if (fn.name) fsym = checker.getSymbolAtLocation(fn.name); else if (fn.parent && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) fsym = checker.getSymbolAtLocation(fn.parent.name); else if (fn.parent && ts.isPropertyAssignment(fn.parent)) fsym = checker.getSymbolAtLocation(fn.parent.name);
    if (!fsym) return d.type ? `${id.text} is a typed parameter of an anonymous function; its callers are not visible` : null;   // an untyped callback parameter takes the type its caller declares
    const idxs = callSitesOf(checker, programs); const sites = idxs.sites.get(fsym) ?? [];
    if (idxs.escaped.has(fsym) || ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Export && sites.length === 0) return `${id.text} is a parameter of ${fsym.name}, which is passed around or has no visible caller`;
    if (sites.length === 0) return `${id.text} is a parameter of ${fsym.name}, which has no visible caller`;
    for (const c of sites) { const a = c.arguments?.[idx]; if (!a) continue; if (ts.isSpreadElement(a)) return `a call of ${fsym.name} spreads its arguments`; if (ANYISH(checker.getTypeAtLocation(a))) return `${fsym.name} is called with a value of type any for ${id.text}`; const inner = stripWrap(a); if (ts.isAsExpression(a) || a !== inner && !ts.isParenthesizedExpression(a)) return `${fsym.name} is called with an asserted value for ${id.text}`; const r = anyOrigin(a, checker, programs, depth + 1); if (r) return r; }
    return null;
  }
  return null;
}
function assertedOrigin(e, checker, programs) {
  const any_ = anyOrigin(e, checker, programs); if (any_) return any_;
  const id = rootIdent(e); if (!id || !checker) return null;
  let d = checker.getSymbolAtLocation(id)?.valueDeclaration; if (!d) return null;
  while (d && ts.isBindingElement(d)) d = d.parent.parent;           // const { a } = x  ->  the variable declaration
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer) return null;
  let init = d.initializer; while (ts.isParenthesizedExpression(init) || ts.isNonNullExpression(init)) init = init.expression;
  const asserted = (ts.isAsExpression(init) && !(ts.isTypeReferenceNode(init.type) && init.type.typeName.getText() === 'const')) || (ts.isTypeAssertionExpression && ts.isTypeAssertionExpression(init));
  return asserted ? `${id.text} is declared as an assertion (\`${init.getText().slice(0, 50)}\`)` : null;
}
// the only methods whose result is bounded by what the method IS, and only on these receiver types (Date text is digits and fixed punctuation; a fixed-notation number is digits)
const BOUNDED_METHODS = { toISOString: 'Date', toFixed: 'Number', toUTCString: 'Date', toJSON: 'Date' };
function boundedMethod(e, checker) {
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression) || !checker) return null;
  const want = BOUNDED_METHODS[e.expression.name.text]; if (!want) return null;
  const rt = checker.getTypeAtLocation(e.expression.expression); const nm = rt.symbol?.name ?? checker.typeToString(rt);
  const ok = want === 'Date' ? nm === 'Date' : !!(rt.flags & ts.TypeFlags.NumberLike);
  return ok ? `.${e.expression.name.text}() on a ${want}` : null;
}
const CMP = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken, ts.SyntaxKind.InstanceOfKeyword, ts.SyntaxKind.InKeyword]);
// the leaves of an expression that can carry a value into the output: each is CONSTANT, SANITISED, BOUNDED_TYPE or FREE (free = a person must say what it can hold)
let PROGRAMS = [];   // the programs of the current run (set by runTriage; the call-site index of a parameter needs every file)
export function leaves(e, checker, out = []) {
  e = stripWrap(e); const K = ts.SyntaxKind;
  if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(e.kind) || (ts.isIdentifier(e) && e.text === 'undefined')) { out.push({ k: 'CONSTANT' }); return out; }
  if (ts.isTemplateExpression(e)) { for (const sp of e.templateSpans) leaves(sp.expression, checker, out); return out; }
  if (ts.isObjectLiteralExpression(e)) { for (const p of e.properties) { if (p.name && ts.isComputedPropertyName(p.name)) leaves(p.name.expression, checker, out);   // a computed KEY is a value too: { [name]: 1 }
    if (ts.isPropertyAssignment(p)) leaves(p.initializer, checker, out); else if (ts.isShorthandPropertyAssignment(p)) leaves(p.name, checker, out); else if (ts.isSpreadAssignment(p) && sanitiserName(p.expression, checker) === 'errorFields') out.push({ k: 'SANITISED', fn: 'errorFields' }); else out.push({ k: 'FREE', text: p.getText().slice(0, 60), why: 'spread or method inside an object literal' }); } return out; }
  if (ts.isArrayLiteralExpression(e)) { for (const x of e.elements) leaves(x, checker, out); return out; }
  if (ts.isConditionalExpression(e)) { leaves(e.whenTrue, checker, out); leaves(e.whenFalse, checker, out); return out; }
  if (ts.isBinaryExpression(e)) { const op = e.operatorToken.kind; if (CMP.has(op)) { out.push({ k: 'BOUNDED_TYPE', type: 'boolean' }); return out; } if (op === K.AmpersandAmpersandToken) { leaves(e.left, checker, out); leaves(e.right, checker, out); return out; } leaves(e.left, checker, out); leaves(e.right, checker, out); return out; }
  if (ts.isPrefixUnaryExpression(e) || ts.isTypeOfExpression(e)) { out.push({ k: 'BOUNDED_TYPE', type: 'boolean, number or typeof result' }); return out; }
  // a field of a sanitiser's result (errorFields(err).errorClass): the sanitiser built that value from a validated token, so the field is as safe as the call. Only a DIRECT property of a sanitiser CALL counts, never a property of a variable holding one.
  if (ts.isPropertyAccessExpression(e) && sanitiserName(e.expression, checker) === 'errorFields' && FIELDS_OF_ERRORFIELDS.has(e.name.text)) { out.push({ k: 'SANITISED', fn: 'errorFields.' + e.name.text }); return out; }
  if (ts.isCallExpression(e)) {
    const c = e.expression;
    { const sn = sanitiserName(e, checker); if (sn) { out.push({ k: 'SANITISED', fn: sn }); return out; } }
    if (ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === 'JSON' && c.name.text === 'stringify') { if (e.arguments[0]) leaves(e.arguments[0], checker, out); return out; }
    if (ts.isIdentifier(c) && /^(String|Number|Boolean)$/.test(c.text)) { if (c.text === 'String' && e.arguments[0]) leaves(e.arguments[0], checker, out); else out.push({ k: 'BOUNDED_TYPE', type: c.text }); return out; }
    { const bm = boundedMethod(e, checker); if (bm) { out.push({ k: 'BOUNDED_TYPE', type: bm }); return out; } }
    if (ts.isPropertyAccessExpression(c) && /^(repeat|padStart|padEnd)$/.test(c.name.text)) { leaves(c.expression, checker, out); return out; }
  }
  if (ts.isIdentifier(e) && checker) { const d = checker.getSymbolAtLocation(e)?.valueDeclaration; if (d && ts.isVariableDeclaration(d) && d.initializer && (d.parent.flags & ts.NodeFlags.Const) && (ts.isStringLiteralLike(d.initializer) || ts.isNumericLiteral(d.initializer) || [K.TrueKeyword, K.FalseKeyword].includes(d.initializer.kind))) { out.push({ k: 'CONSTANT', via: 'const ' + e.text }); return out; } }
  if (!checker) { out.push({ k: 'FREE', text: e.getText().slice(0, 80), why: 'no type information' }); return out; }
  let t; try { t = checker.getTypeAtLocation(e); } catch { out.push({ k: 'FREE', text: e.getText().slice(0, 80), why: 'type unavailable' }); return out; }
  const txt = checker.typeToString(t).slice(0, 60);
  if (isTypeBounded(t)) { const ao = assertedOrigin(e, checker, PROGRAMS); if (ao) { out.push({ k: 'FREE', type: txt, text: e.getText().slice(0, 80), why: 'the type comes from an assertion: ' + ao }); return out; } }
  out.push(isTypeBounded(t) ? { k: 'BOUNDED_TYPE', type: txt, text: e.getText().slice(0, 60) } : { k: 'FREE', type: txt, text: e.getText().slice(0, 80) });
  return out;
}
// the text of a storage key argument: a literal, a template, or a constant it names; anything else is said so
export function keyText(arg, checker) {
  const e = stripWrap(arg);
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isTemplateExpression(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.getText().slice(1, -1);
  if (ts.isIdentifier(e) && checker) { const d = checker.getSymbolAtLocation(e)?.valueDeclaration; if (d && ts.isVariableDeclaration(d) && d.initializer && ts.isStringLiteralLike(stripWrap(d.initializer))) return stripWrap(d.initializer).text + `   [constant ${e.text}]`; }
  return `[not a literal: ${e.getText().slice(0, 80)}]`;
}
const FUNCLIKE = (n) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n);
function nameOf(n, sf) {
  if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) && n.name) { const own = n.name.getText(sf); return ts.isClassLike(n.parent) && n.parent.name ? `${n.parent.name.text}.${own}` : own; }
  if (ts.isConstructorDeclaration(n)) return (ts.isClassLike(n.parent) && n.parent.name ? n.parent.name.text + '.' : '') + 'constructor';
  const p = n.parent; if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text; if (p && ts.isPropertyAssignment(p)) return p.name.getText(sf); if (p && ts.isPropertyDeclaration(p)) return p.name.getText(sf);
  return '<anonymous>';
}
export function unitOf(sf, pos) {
  let n = sf; (function d(x) { ts.forEachChild(x, (c) => { if (c.getStart(sf) <= pos && pos < c.getEnd()) { n = c; d(c); } }); })(sf);
  const chain = []; let innermost = null, top = null;
  for (let x = n; x && x !== sf; x = x.parent) { if (FUNCLIKE(x)) { chain.unshift(nameOf(x, sf)); innermost = innermost || x; } if (x.parent === sf) top = x; }
  const node = innermost || top; if (!node) return { unit: '<module>', unitSha256: sha(sf.text) };
  return { unit: innermost ? chain.join(' > ') : '<module>', unitSha256: sha(node.getText(sf)) };
}
const TENANTISH = /(cloud|tenant|account|site|customer|org|user|installation)/i;

// ---------- one row per finding ----------
export function classify(finding, ctx) {
  const rule = finding.check_id.split('.').pop(), path = finding.path, line = finding.start.line, col = finding.start.col;
  const text = ctx.text(path); const flagged = Buffer.from(text).subarray(finding.start.offset, finding.end.offset).toString();
  const base = { rule, rules: finding.rules ?? [rule], path, line, col, callSha256: sha(flagged), shipped: ctx.backend.has(path) ? 'BACKEND_BUNDLE' : ctx.ui.has(path) ? 'UI_BUNDLE' : 'NOT_REACHABLE_FROM_ANY_ENTRY' };
  const { sf, checker } = ctx.source(path, text); const pos = charPos(text, finding.start.offset);
  Object.assign(base, unitOf(sf, pos), { startOffset: finding.start.offset });
  const open = (cls, ev, extra = {}) => ({ ...base, class: cls, decision: 'OPEN', evidence: ev, ...extra });
  if (base.shipped === 'NOT_REACHABLE_FROM_ANY_ENTRY') return { ...base, class: 'NOT_SHIPPED', decision: 'NOT_SHIPPED', evidence: 'the file is not imported (transitively) from any manifest function or from the UI entry' };
  if (/console-log/.test(rule)) {
    const call = nodeAt(sf, pos, ts.isCallExpression); if (!call) return open('UNREADABLE', 'the flagged call could not be found in the source with the TypeScript reader', { unreadable: true });
    const lv = call.arguments.flatMap((a) => leaves(a, checker)); const free = lv.filter((x) => x.k === 'FREE');
    if (lv.every((x) => x.k === 'CONSTANT')) return { ...base, class: 'CONSOLE_CONSTANT', decision: 'NO_DATA_CONSTANT', evidence: 'every argument is a constant' };
    if (free.length === 0) return { ...base, class: 'CONSOLE_BOUNDED', decision: 'BOUNDED_BY_TYPE', evidence: 'every logged value is a constant, a product sanitiser result, or has a boolean/number/literal type that is not an assertion (the type is checked by the compiler, NOT at run time): ' + [...new Set(lv.filter((x) => x.k !== 'CONSTANT').map((x) => x.fn ?? x.type))].join('; ') };
    return open('CONSOLE_FREE_VALUES', 'values a person must judge: ' + free.map((x) => `${x.text}${x.type ? ' : ' + x.type : ''}${x.why ? ' (' + x.why + ')' : ''}`).slice(0, 8).join('; '), { values: free.map((x) => x.text) });
  }
  if (rule === 'forge-storage-static-key-no-tenant') {
    const call = nodeAt(sf, pos, ts.isCallExpression); if (!call) return open('UNREADABLE', 'the flagged call could not be found in the source', { unreadable: true });
    const key = call.arguments[0] ? keyText(call.arguments[0], checker) : '[no key argument]';
    return open(TENANTISH.test(key) ? 'STORAGE_KEY_NAMES_A_TENANT' : 'STORAGE_FIXED_KEY', 'storage call ' + call.expression.getText(sf).slice(0, 60) + ' with key text: ' + key, { key });
  }
  return open(rule === 'ft-innerhtml-assignment' ? 'INNERHTML' : rule === 'ft-regex-dos' ? 'REGEX_DOS' : 'UNCLASSIFIED', 'needs a decision for this exact occurrence');
}
// A row is bound to the FILE, the FUNCTION (innermost function-like node, or the top-level statement) and the number of the call in it; the line and column are only shown.
// The SHA-256 of the flagged call and of the whole function sit in the row: a reviewed decision is dead when either changes (a value assigned earlier in the function may differ).
// ONE row per call: two rules that flag the same call (console rules, ft + forge) are one row listing both rules.
const keyOf = (r) => `${r.path}|${r.unit}|${r.ordinal}`;

// compare the computed rows with the committed register; returns {rows, problems, open}
export function compare(computed, register) {
  const problems = []; const reg = new Map((register.rows ?? []).map((r) => [keyOf(r), r])); const seen = new Set(); const rows = [];
  for (const c of computed) {
    const k = keyOf(c); const r = reg.get(k); seen.add(k);
    if (!r) { problems.push(`${k}: new or moved finding with no row in the register`); rows.push({ ...c, register: 'MISSING' }); continue; }
    if (r.callSha256 !== c.callSha256) { problems.push(`${k}: the flagged code changed since the row was written (hash differs)`); rows.push({ ...c, register: 'CHANGED' }); continue; }
    if ((r.rules ?? []).join(',') !== c.rules.join(',')) { problems.push(`${k}: the rules that flag this call changed (${(r.rules ?? []).join(',')} -> ${c.rules.join(',')})`); rows.push({ ...c, register: 'RULES' }); continue; }
    if (c.unreadable) { problems.push(`${k}: the flagged call could not be read`); rows.push({ ...c, register: 'UNREADABLE' }); continue; }
    if (c.decision !== 'OPEN') { if (r.decision !== c.decision) problems.push(`${k}: automatic result ${c.decision} differs from the register (${r.decision})`); rows.push({ ...c, register: 'OK' }); continue; }
    if (r.decision === 'OPEN') { rows.push({ ...c, register: 'OK' }); continue; }
    if (r.unitSha256 !== c.unitSha256) { problems.push(`${k}: the function ${c.unit} changed since this row was reviewed (a value assigned earlier may differ): read it again`); rows.push({ ...c, register: 'FUNCTION_CHANGED' }); continue; }
    const why = []; if (!r.decidedBy || String(r.decidedBy).length < 5) why.push('who read it'); if (!r.evidence || String(r.evidence).length < 30) why.push('what each value can hold'); if (!/^(REVIEWED_[A-Z_]+|FIXED_IN_CODE)$/.test(r.decision)) why.push('a decision word of the form REVIEWED_*');
    if (c.class === 'STORAGE_KEY_NAMES_A_TENANT' && r.decision !== 'FIXED_IN_CODE') why.push('a tenant-named key cannot be reviewed away: fix the code');
    if (why.length) problems.push(`${k}: the decision lacks ${why.join(', ')}`);
    rows.push({ ...c, decision: r.decision, evidence: r.evidence, decidedBy: r.decidedBy, register: 'OK' });
  }
  for (const [k] of reg) if (!seen.has(k)) problems.push(`${k}: a register row with no finding (code moved, changed or removed; the row is dead)`);
  const open = rows.filter((r) => r.decision === 'OPEN');
  return { rows, problems, open };
}
export function runTriage(semgrepJson, appDir, registerPath, { exists = (p) => existsSync(join(appDir, p)), read = (p) => readFileSync(join(appDir, p), 'utf8') } = {}) {
  const app = resolve(appDir); const j = JSON.parse(readFileSync(semgrepJson, 'utf8')); const pre = [];
  if ((j.errors ?? []).length) pre.push(`the scanner reported ${j.errors.length} error(s)`);
  if ((j.skipped_rules ?? []).length) pre.push(`the scanner skipped ${j.skipped_rules.length} rule(s)`);
  const findings = (j.results ?? []).filter((r) => r.extra.severity !== 'ERROR').sort((a, b) => a.path.localeCompare(b.path) || a.start.line - b.start.line || a.start.col - b.start.col || a.check_id.localeCompare(b.check_id));
  const reach = findings.length ? buildReach(app, exists, read) : { backend: new Set(), ui: new Set() };
  const programs = findings.length ? loadPrograms(app) : []; PROGRAMS = programs; const cache = new Map();
  const ctx = { ...reach, text: (p) => { if (!cache.has(p)) cache.set(p, read(p)); return cache.get(p); }, source: (p, t) => sourceOf(programs, app, p, t) };
  // one row per call: findings of different rules on the very same range are one call
  const byCall = new Map(); for (const f of findings) { const k = `${f.path}|${f.start.offset}|${f.end.offset}`; if (!byCall.has(k)) byCall.set(k, []); byCall.get(k).push(f); }
  const PRIORITY = (f) => (/console-log/.test(f.check_id) ? 0 : /storage/.test(f.check_id) ? 1 : 2);
  const calls = [...byCall.values()].map((g) => { const sorted = [...g].sort((a, b) => PRIORITY(a) - PRIORITY(b) || a.check_id.localeCompare(b.check_id)); return { ...sorted[0], rules: [...new Set(sorted.map((x) => x.check_id.split('.').pop()))].sort() }; });
  const computed = calls.map((f) => classify(f, ctx));
  const nth = new Map(); for (const c of computed.sort((a, b) => a.path.localeCompare(b.path) || a.startOffset - b.startOffset)) { const g = `${c.path}|${c.unit}`; const n = nth.get(g) ?? 0; nth.set(g, n + 1); c.ordinal = n; }
  const register = existsSync(registerPath) ? JSON.parse(readFileSync(registerPath, 'utf8')) : { rows: [] };
  const unresolved = unresolvedImports(programs, app); const want = [...(register.unresolvedImports ?? [])].sort();
  if (JSON.stringify(unresolved) !== JSON.stringify(want)) pre.push(`type information differs from the register (a generated build file missing? run node tools/gen_build_artifacts.mjs): imports that do not resolve now: ${unresolved.length}, in the register: ${want.length}; first difference: ${[...unresolved.filter((x) => !want.includes(x)), ...want.filter((x) => !unresolved.includes(x))][0]}`);
  const res = compare(computed, register); res.problems.unshift(...pre);
  return { ...res, computed, findings: findings.length, calls: computed.length, unresolved };
}
export function writeRegister(computed, register, registerPath, unresolved = register.unresolvedImports ?? []) {
  const old = new Map((register.rows ?? []).map((r) => [keyOf(r), r]));
  const rows = computed.map((c) => { const o = old.get(keyOf(c)); const keep = o && o.callSha256 === c.callSha256 && o.unitSha256 === c.unitSha256 && c.decision === 'OPEN' && o.decision !== 'OPEN'; return keep ? { ...c, decision: o.decision, evidence: o.evidence, decidedBy: o.decidedBy } : c; });
  for (const r of rows) { delete r.startOffset; delete r.line; delete r.col; delete r.register; }   // positions are not recorded: a row follows its function, so an unrelated edit above it changes nothing
  writeFileSync(registerPath, JSON.stringify({ _doc: 'One row per CALL flagged by the Phase 8 scanner (two rules on one call are one row), bound to the file, the function and the SHA-256 of the call and of the function. Rows with an automatic decision are recomputed and compared by the audit; reviewed rows (REVIEWED_*) name who read the code and what each value can hold, and are dead when the call or its function changes. Lines and columns are not recorded (a row follows its function; the per-call output of the audit shows the position).', rows, unresolvedImports: unresolved }, null, 1) + '\n');
}
if (import.meta.url === 'file://' + process.argv[1]) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--')); const [sj, app, reg, out] = args; const write = process.argv.includes('--write');
  const r = runTriage(sj, app, reg);
  if (write) { writeRegister(r.computed, existsSync(reg) ? JSON.parse(readFileSync(reg, 'utf8')) : { rows: [] }, reg, r.unresolved); console.log(`triage register written: rows=${r.computed.length}`); process.exit(0); }
  if (out) writeFileSync(out, r.rows.map((x) => JSON.stringify(x)).join('\n') + (r.rows.length ? '\n' : ''));
  const by = {}; for (const x of r.rows) by[`${x.class}/${x.decision}`] = (by[`${x.class}/${x.decision}`] || 0) + 1;
  const openShipped = r.open.filter((x) => x.shipped !== 'NOT_REACHABLE_FROM_ANY_ENTRY').length;
  const surf = { BACKEND_BUNDLE: 0, UI_BUNDLE: 0, NOT_REACHABLE_FROM_ANY_ENTRY: 0 }; for (const x of r.rows) surf[x.shipped]++;
  console.log(`triage calls: backend=${surf.BACKEND_BUNDLE} page=${surf.UI_BUNDLE} not-shipped=${surf.NOT_REACHABLE_FROM_ANY_ENTRY} (scanner findings=${r.findings})`);
  console.log(`triage rows=${r.rows.length} findings=${r.findings} open=${r.open.length} problems=${r.problems.length} ` + Object.entries(by).sort().map(([k, v]) => `${k}=${v}`).join(' '));
  for (const p of r.problems.slice(0, 40)) console.log('  PROBLEM ' + p);
  process.exit(r.problems.length ? 1 : openShipped ? 3 : 0);
}
