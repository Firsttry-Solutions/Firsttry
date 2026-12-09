// Layer-0 forbidden-value gate, syntax-tree based (fail closed).
// A resolver response must never carry the status values UNKNOWN or NOT_AVAILABLE.
// OWNER DECISION (R18 product reality check): INITIALIZING is a GENUINE first-run state (new install, no evidence yet) and is allowed;
// the contract for it (explained, time-limited, distinguishable from failure) is tests/ci/first_run_contract.test.ts.
// The gate parses each file with the TypeScript compiler and statically evaluates every string-producing expression
// (literals, + and += concatenation, template spans, arrays/objects/spread/destructuring, sequential reassignment, pure string and
// array methods incl. join/replace/slice/split/reverse/padStart, String.fromCharCode, atob, one-hop relative imports of constants) plus every property key (identifier, string, computed). A value that evaluates to a
// forbidden token (surrounding unknown fragments and whitespace ignored) is an emission unless it is
//   - an operand of a comparison (===, !==, ==, !=): reading a status is not emitting one;
//   - inside a type position (union members etc.);
//   - the value of a field in ALLOWED_FIELDS (riskTier, snapshotKind, snapshotKindNormalized), which are separate enums
//     whose UNKNOWN is legitimate.
// SCOPE (by design): FOUR files only (gadget-resolver.ts, backbone/scheduler.ts, backbone/forge-entry.ts, resolvers/refreshNow.ts).
// The values actually returned by getStatusSnapshot are built in other modules (resolvers/getStatusSnapshot.ts, shared/statusSchema.ts)
// that this scan does NOT cover; tests/ci/l0_runtime_response_values.test.ts checks real responses and pins the known deviations. src/shared/DashboardSnapshotV1.ts and
// statusSchema.ts define SEPARATE legacy contracts with their own legitimate enums; scanning them would need an
// allowlist, so they are out of this gate's scope and are not claimed to be covered.
// KNOWN LIMITS (recorded; not claimed covered): string building through loops or higher-order callbacks (for/while accumulation,
// map/filter/reduce), values flowing through function parameters, spread-argument fromCharCode, regex replace, runtime-computed
// values (JSON.parse, base64, decodeURIComponent), dynamic import()/require, re-exports (`export ... from`), path aliases, and
// constants imported from further than one hop. The runtime complement tests/ci/l0_runtime_response_values.test.ts calls the real
// resolver entry and inspects actual response values, which is what catches the runtime-computed forms.
// Exit: 0 clean, 1 forbidden value found, 2 gate error (parse/IO), 3 source file missing. (127 is returned by the .sh wrapper.)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let ts;
try { ts = require('typescript'); } catch { console.error('MISSING_REQUIRED_TOOL: typescript'); process.exit(127); }

const TOKENS = ['UNKNOWN', 'NOT_AVAILABLE'];
const ALLOWED_FIELDS = new Set(['riskTier', 'snapshotKind', 'snapshotKindNormalized']);
const root = process.env.FT_L0_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const files = process.argv.slice(2).length ? process.argv.slice(2)
  : ['src/gadget-resolver.ts', 'src/backbone/scheduler.ts', 'src/backbone/forge-entry.ts', 'src/resolvers/refreshNow.ts'];

const U = Symbol('unknown'); // a non-literal fragment
const isForbidden = (s) => typeof s === 'string' && TOKENS.some((t) => new RegExp(`^[\\s?]*${t}[\\s?]*$`).test(s));
const COMPARE = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);

// ---- partial evaluator: values are string | number | array | plain object | U (unknown) ----
const PURE_STR = new Set(['join', 'replace', 'replaceAll', 'slice', 'substring', 'substr', 'padStart', 'padEnd', 'split', 'reverse', 'concat',
  'toUpperCase', 'toLowerCase', 'trim', 'trimStart', 'trimEnd', 'repeat', 'at', 'charAt', 'normalize', 'toString', 'flat']);
const vals = (arr, env, d) => arr.map((a) => evalV(a, env, d + 1));
const known = (v) => v !== U;
const fill = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '?');

let BUDGET = 0;
function evalV(node, env, depth = 0) {
  if (!node || depth > 40) return U;
  if (++BUDGET > 400000) throw new Error('evaluation budget exceeded (pathological expression); failing closed');
  const k = node.kind;
  switch (k) {
    case ts.SyntaxKind.StringLiteral: case ts.SyntaxKind.NoSubstitutionTemplateLiteral: return node.text;
    case ts.SyntaxKind.NumericLiteral: return Number(node.text);
    case ts.SyntaxKind.ParenthesizedExpression: case ts.SyntaxKind.AsExpression: case ts.SyntaxKind.NonNullExpression:
    case ts.SyntaxKind.TypeAssertionExpression: case ts.SyntaxKind.SatisfiesExpression: return evalV(node.expression, env, depth + 1);
    case ts.SyntaxKind.Identifier: return resolveName(node.text, node, env, depth);
    case ts.SyntaxKind.TemplateExpression: {
      let out = node.head.text;
      for (const sp of node.templateSpans) out += fill(evalV(sp.expression, env, depth + 1)) + sp.literal.text;
      return out;
    }
    case ts.SyntaxKind.ArrayLiteralExpression: {
      const out = [];
      for (const e of node.elements) {
        if (ts.isSpreadElement(e)) { const v = evalV(e.expression, env, depth + 1); if (Array.isArray(v)) out.push(...v); else if (typeof v === 'string') out.push(...v); else out.push(U); }
        else out.push(evalV(e, env, depth + 1));
      }
      return out;
    }
    case ts.SyntaxKind.ObjectLiteralExpression: {
      const o = {};
      for (const pr of node.properties) {
        if (ts.isSpreadAssignment(pr)) { const v = evalV(pr.expression, env, depth + 1); if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(o, v); }
        else if (ts.isPropertyAssignment(pr)) { const nm = pr.name; const key = ts.isComputedPropertyName(nm) ? evalV(nm.expression, env, depth + 1) : nm.text; if (typeof key === 'string') o[key] = evalV(pr.initializer, env, depth + 1); }
        else if (ts.isShorthandPropertyAssignment(pr)) o[pr.name.text] = resolveName(pr.name.text, pr.name, env, depth);
      }
      return o;
    }
    case ts.SyntaxKind.PropertyAccessExpression: {
      const base = evalV(node.expression, env, depth + 1);
      if (known(base) && base !== null && typeof base === 'object' && Object.prototype.hasOwnProperty.call(base, node.name.text)) return base[node.name.text];
      return U;
    }
    case ts.SyntaxKind.ElementAccessExpression: {
      const base = evalV(node.expression, env, depth + 1); const idx = evalV(node.argumentExpression, env, depth + 1);
      if (known(base) && known(idx) && base !== null && (typeof base === 'object' || typeof base === 'string') && (typeof idx === 'string' || typeof idx === 'number') && Object.prototype.hasOwnProperty.call(Object(base), idx)) return base[idx];
      return U;
    }
    case ts.SyntaxKind.ConditionalExpression: { // both arms are candidate values: report the first forbidden one
      const a = evalV(node.whenTrue, env, depth + 1), b = evalV(node.whenFalse, env, depth + 1);
      return isForbidden(a) ? a : isForbidden(b) ? b : U;
    }
    case ts.SyntaxKind.BinaryExpression: {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) {
        const a = evalV(node.left, env, depth + 1), b = evalV(node.right, env, depth + 1);
        if (!known(a) && !known(b)) return U;
        if (typeof a === 'number' && typeof b === 'number') return a + b;
        return fill(a) + fill(b);
      }
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        const a = evalV(node.left, env, depth + 1), b = evalV(node.right, env, depth + 1);
        return isForbidden(a) ? a : isForbidden(b) ? b : known(a) ? a : b;
      }
      return U;
    }
    case ts.SyntaxKind.CallExpression: {
      const c = node.expression;
      if (ts.isIdentifier(c) && c.text === 'atob') { const v = evalV(node.arguments[0], env, depth + 1); return typeof v === 'string' ? Buffer.from(v, 'base64').toString('latin1') : U; }
      if (ts.isPropertyAccessExpression(c)) {
        const m = c.name.text;
        if (ts.isIdentifier(c.expression) && c.expression.text === 'String' && (m === 'fromCharCode' || m === 'fromCodePoint')) {
          const a = vals(node.arguments, env, depth); return a.every((x) => typeof x === 'number') ? String[m](...a) : U;
        }
        if (ts.isIdentifier(c.expression) && c.expression.text === 'String' && m === 'raw') return U;
        if (PURE_STR.has(m)) {
          const base = evalV(c.expression, env, depth + 1); const args = vals(node.arguments, env, depth);
          if (known(base) && args.every(known) && (typeof base === 'string' || Array.isArray(base))) {
            try {
              const fn = base[m]; if (typeof fn !== 'function') return U;
              const r = m === 'reverse' ? [...base].reverse() : fn.apply(base, args);
              return r;
            } catch { return U; }
          }
          if (m === 'join' && Array.isArray(base)) { const sep = args.length ? fill(args[0]) : ','; return base.map(fill).join(sep); } // partially unknown arrays
          if (m === 'concat' && typeof base === 'string') return base + args.map(fill).join('');
          if ((m === 'toUpperCase' || m === 'toLowerCase') && typeof base === 'string') return base[m]();
        }
      }
      if (ts.isArrowFunction(c) || ts.isFunctionExpression(c)) return U;
      return U;
    }
    default: return U;
  }
}

// Name resolution (scope-aware): a name resolves in the nearest enclosing scope that declares it, so a benign variable of the same
// name elsewhere in the file can neither mask nor create a finding. Within a scope, declarations and static reassignments fold in order.
function scopeOf(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n) || ts.isCaseBlock(n) || ts.isFunctionLike(n) || ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isCatchClause(n)) return n;
  }
  return null;
}
function declScope(name, fromNode, env) {
  for (let n = fromNode; n; n = n.parent) { const m = env.scopes.get(n); if (m && m.has(name)) return m; }
  return null;
}
const importCache = new Map();
function resolveName(name, useNode, env, depth) {
  if (depth > 40) return U;
  const m = declScope(name, useNode.parent ? useNode.parent : useNode, env);
  if (!m) return U;
  return foldDefs(m.get(name), env, depth);
}
function foldDefs(defs, env, depth) {
  let cur = U;
  for (const d of defs) {
    if (d.kind === 'init' || d.kind === 'assign') cur = evalV(d.node, env, depth + 1);
    else if (d.kind === 'plus') { const r = evalV(d.node, env, depth + 1); cur = (!known(cur) && !known(r)) ? U : fill(cur) + fill(r); }
    else if (d.kind === 'arr') { const base = evalV(d.node, env, depth + 1); cur = Array.isArray(base) ? base[d.index] ?? U : U; }
    else if (d.kind === 'obj') { const base = evalV(d.node, env, depth + 1); cur = base && typeof base === 'object' && Object.prototype.hasOwnProperty.call(base, d.key) ? base[d.key] : U; }
    else if (d.kind === 'value') cur = d.value;
  }
  return cur;
}
function buildEnv(sf, abs) {
  const env = { scopes: new Map() };
  const add = (n, d, at) => {
    // a reassignment belongs to the scope that DECLARES the name; a declaration to its own scope
    let sc;
    if (d.kind === 'assign' || d.kind === 'plus') { const m = declScope(n, at, env); if (!m) return; m.get(n).push(d); return; }
    sc = scopeOf(at); if (!env.scopes.has(sc)) env.scopes.set(sc, new Map());
    const m = env.scopes.get(sc); if (!m.has(n)) m.set(n, []); m.get(n).push(d);
  };
  const loadImports = (node) => {
    const spec = node.moduleSpecifier.text; if (!spec.startsWith('.') || !node.importClause) return;
    const base = path.resolve(path.dirname(abs), spec.replace(/\.(js|mjs|cjs)$/, ''));
    const target = [base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find((c) => fs.existsSync(c)); if (!target) return;
    // Each imported module is parsed and evaluated ONCE (memoised by path). Without this the walk re-parsed every shared import per importer (exponential time) and recursed
    // as deep as the longest import chain (RangeError: Maximum call stack size exceeded once the enterprise modules deepened the graph). A cycle reads the partial environment.
    let hit = importCache.get(target);
    if (!hit) {
      const tsf0 = ts.createSourceFile(target, fs.readFileSync(target, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      hit = { tsf: tsf0, tenv: null }; importCache.set(target, hit);
      hit.tenv = buildEnv(tsf0, target, true);
    }
    const tsf = hit.tsf; const tenv = hit.tenv;
    if (!tenv) return;
    const top = tenv.scopes.get(tsf) || new Map();
    const exported = new Set();
    const exportAs = new Map(); // exported name -> local name (for `export { a as b }`)
    let defaultNode = null;
    for (const st of tsf.statements) {
      if (ts.isVariableStatement(st) && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) for (const dcl of st.declarationList.declarations) if (ts.isIdentifier(dcl.name)) { exported.add(dcl.name.text); exportAs.set(dcl.name.text, dcl.name.text); }
      if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) for (const el of st.exportClause.elements) { exportAs.set(el.name.text, (el.propertyName || el.name).text); exported.add(el.name.text); }
      if (ts.isExportAssignment(st) && !st.isExportEquals) defaultNode = st.expression;
    }
    if (defaultNode) exportAs.set('default', null);
    const val = (n) => { if (n === 'default') return defaultNode ? evalV(defaultNode, tenv, 0) : U; const loc = exportAs.get(n) ?? n; return top.has(loc) ? foldDefs(top.get(loc), tenv, 0) : U; };
    const nb = node.importClause.namedBindings;
    if (node.importClause.name && defaultNode) add(node.importClause.name.text, { kind: 'value', value: val('default') }, node.importClause);
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) { const orig = (el.propertyName || el.name).text; if (exported.has(orig) || orig === 'default') add(el.name.text, { kind: 'value', value: val(orig) }, el); }
    if (nb && ts.isNamespaceImport(nb)) { const o = {}; for (const e of exported) o[e] = val(e); add(nb.name.text, { kind: 'value', value: o }, nb); }
  };
  (function collect(n) {
    if (ts.isImportDeclaration(n)) loadImports(n);
    if (ts.isVariableDeclaration(n) && n.initializer) {
      if (ts.isIdentifier(n.name)) add(n.name.text, { kind: 'init', node: n.initializer }, n);
      else if (ts.isArrayBindingPattern(n.name)) n.name.elements.forEach((el, i) => { if (ts.isBindingElement(el) && ts.isIdentifier(el.name) && !el.dotDotDotToken) add(el.name.text, { kind: 'arr', node: n.initializer, index: i }, n); });
      else if (ts.isObjectBindingPattern(n.name)) for (const el of n.name.elements) if (ts.isIdentifier(el.name)) add(el.name.text, { kind: 'obj', node: n.initializer, key: (el.propertyName || el.name).text }, n);
    }
    ts.forEachChild(n, collect);
  })(sf);
  // reassignments need declarations to exist first
  (function assigns(n) {
    if (ts.isBinaryExpression(n) && ts.isIdentifier(n.left)) {
      if (n.operatorToken.kind === ts.SyntaxKind.EqualsToken) add(n.left.text, { kind: 'assign', node: n.right }, n);
      else if (n.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) add(n.left.text, { kind: 'plus', node: n.right }, n);
    }
    ts.forEachChild(n, assigns);
  })(sf);
  return env;
}

function inType(node) { for (let n = node.parent; n; n = n.parent) { if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return true; if (ts.isStatement(n)) return false; } return false; }
function isComparisonOperand(node) {
  let n = node;
  while (n.parent && (ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent) || ts.isNonNullExpression(n.parent))) n = n.parent;
  return n.parent && ts.isBinaryExpression(n.parent) && COMPARE.has(n.parent.operatorToken.kind);
}
// Name of the nearest field/variable this value flows into, looking through || ?? ?: () as and similar wrappers.
function ownerName(node) {
  let n = node;
  for (;;) {
    const p = n.parent; if (!p) return null;
    if (ts.isPropertyAssignment(p) && p.initializer === n) return ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null;
    if (ts.isShorthandPropertyAssignment(p)) return p.name.text;
    if (ts.isVariableDeclaration(p) && p.initializer === n) return ts.isIdentifier(p.name) ? p.name.text : null;
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === n) {
      return ts.isPropertyAccessExpression(p.left) ? p.left.name.text : ts.isIdentifier(p.left) ? p.left.text : null;
    }
    if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p) || ts.isConditionalExpression(p) ||
        (ts.isBinaryExpression(p) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(p.operatorToken.kind))) { n = p; continue; }
    return null;
  }
}

function scan(file) {
  const abs = path.join(root, file);
  if (!fs.existsSync(abs)) { console.error(`GATE_ERROR: required source file missing: ${file}`); process.exit(3); }
  const text = fs.readFileSync(abs, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const env = buildEnv(sf, abs);
  const found = [];
  const report = (node, why) => { const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf)); found.push(`${file}:${line + 1}: ${why}: ${node.getText(sf).slice(0, 100)}`); };
  const seen = new Set();
  (function visit(n) {
    // Property keys: { UNKNOWN: 1 }, { "UNKNOWN": 1 }, { ['UNKNOWN']: 1 } (type members and enum members included: they declare the value).
    if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isEnumMember(n)) && n.name && !inType(n)) {
      const nm = n.name;
      const key = ts.isIdentifier(nm) ? nm.text : ts.isComputedPropertyName(nm) ? evalV(nm.expression, env) : (ts.isStringLiteral(nm) || ts.isNumericLiteral(nm)) ? nm.text : U;
      if (isForbidden(key)) report(nm, 'forbidden property key');
    }
    // Value expressions. Evaluate only maximal string expressions (skip children already covered).
    const strKinds = [ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateExpression, ts.SyntaxKind.BinaryExpression, ts.SyntaxKind.CallExpression, ts.SyntaxKind.Identifier, ts.SyntaxKind.ElementAccessExpression, ts.SyntaxKind.PropertyAccessExpression, ts.SyntaxKind.ConditionalExpression];
    if (strKinds.includes(n.kind) && !seen.has(n) && !inType(n) && !ts.isImportDeclaration(n.parent ?? n)) {
      const par = n.parent;
      const isKeyName = par && ((par.name === n && !ts.isShorthandPropertyAssignment(par)) || ts.isPropertyAssignment(par) && par.name === n || ts.isPropertyAccessExpression(par) && par.name === n || ts.isEnumMember(par) && par.name === n
        || ts.isVariableDeclaration(par) && par.name === n || ts.isBindingElement(par) && (par.name === n || par.propertyName === n) || ts.isParameter(par) && par.name === n
        || ts.isBinaryExpression(par) && par.left === n && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken].includes(par.operatorToken.kind)
        || (ts.isCallExpression(par) && par.expression === n));
      if (!isKeyName) {
        const v = evalV(n, env);
        if (isForbidden(v)) {
          if (!isComparisonOperand(n) && !ALLOWED_FIELDS.has(ownerName(n))) report(n, 'forbidden status value');
          const mark = (x) => { seen.add(x); ts.forEachChild(x, mark); };
          mark(n);
        }
      }
    }
    ts.forEachChild(n, visit);
  })(sf);
  return found;
}

let all = [];
try { for (const f of files) all = all.concat(scan(f)); } catch (e) { console.error(`GATE_ERROR: ${e && e.message || e}`); process.exit(2); }
if (all.length) { console.error('FORBIDDEN_STRING_FOUND:'); for (const l of all) console.error(l); process.exit(1); }
console.log(`ok: no forbidden status values emitted in ${files.length} file(s) (syntax-tree check)`);
