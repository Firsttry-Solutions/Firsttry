// Layer-0 forbidden-value gate, syntax-tree based (fail closed).
// A resolver response must never carry the status values UNKNOWN, INITIALIZING or NOT_AVAILABLE.
// The gate parses each file with the TypeScript compiler and statically evaluates every string-producing expression
// (single/double/template literals, + concatenation, template spans, [..].join, .concat, .toUpperCase/.toLowerCase/.trim,
// same-file const identifiers) plus every property key (identifier, string, computed). A value that evaluates to a
// forbidden token (surrounding unknown fragments and whitespace ignored) is an emission unless it is
//   - an operand of a comparison (===, !==, ==, !=): reading a status is not emitting one;
//   - inside a type position (union members etc.);
//   - the value of a field in ALLOWED_FIELDS (riskTier, snapshotKind, snapshotKindNormalized), which are separate enums
//     whose UNKNOWN is legitimate.
// Exit: 0 clean, 1 forbidden value found, 2 gate error (parse/IO), 3 source file missing. (127 is returned by the .sh wrapper.)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let ts;
try { ts = require('typescript'); } catch { console.error('MISSING_REQUIRED_TOOL: typescript'); process.exit(127); }

const TOKENS = ['UNKNOWN', 'INITIALIZING', 'NOT_AVAILABLE'];
const ALLOWED_FIELDS = new Set(['riskTier', 'snapshotKind', 'snapshotKindNormalized']);
const root = process.env.FT_L0_ROOT || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const files = process.argv.slice(2).length ? process.argv.slice(2)
  : ['src/gadget-resolver.ts', 'src/backbone/scheduler.ts', 'src/backbone/forge-entry.ts', 'src/resolvers/refreshNow.ts'];

const U = Symbol('unknown'); // a non-literal fragment
const isForbidden = (s) => typeof s === 'string' && TOKENS.some((t) => new RegExp(`^[\\s?]*${t}[\\s?]*$`).test(s));
const COMPARE = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);

function evalStr(node, consts, depth = 0) {
  if (depth > 20) return U;
  switch (node.kind) {
    case ts.SyntaxKind.StringLiteral: case ts.SyntaxKind.NoSubstitutionTemplateLiteral: return node.text;
    case ts.SyntaxKind.ParenthesizedExpression: case ts.SyntaxKind.AsExpression: case ts.SyntaxKind.NonNullExpression:
    case ts.SyntaxKind.TypeAssertionExpression: case ts.SyntaxKind.SatisfiesExpression: return evalStr(node.expression, consts, depth + 1);
    case ts.SyntaxKind.Identifier: return consts.has(node.text) ? evalStr(consts.get(node.text), consts, depth + 1) : U;
    case ts.SyntaxKind.TemplateExpression: {
      let out = node.head.text;
      for (const sp of node.templateSpans) { const v = evalStr(sp.expression, consts, depth + 1); out += (typeof v === 'string' ? v : '?') + sp.literal.text; }
      return out;
    }
    case ts.SyntaxKind.BinaryExpression:
      if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const a = evalStr(node.left, consts, depth + 1), b = evalStr(node.right, consts, depth + 1);
        if (a === U && b === U) return U;
        return (typeof a === 'string' ? a : '?') + (typeof b === 'string' ? b : '?');
      }
      return U;
    case ts.SyntaxKind.CallExpression: {
      const c = node.expression;
      if (ts.isPropertyAccessExpression(c)) {
        const m = c.name.text;
        if (m === 'join' && ts.isArrayLiteralExpression(c.expression)) {
          const sepV = node.arguments[0] ? evalStr(node.arguments[0], consts, depth + 1) : ',';
          const sep = typeof sepV === 'string' ? sepV : '?';
          return c.expression.elements.map((e) => { const v = evalStr(e, consts, depth + 1); return typeof v === 'string' ? v : '?'; }).join(sep);
        }
        const base = evalStr(c.expression, consts, depth + 1);
        if (typeof base === 'string') {
          if (m === 'toUpperCase') return base.toUpperCase();
          if (m === 'toLowerCase') return base.toLowerCase();
          if (m === 'trim') return base.trim();
          if (m === 'concat') return base + node.arguments.map((a) => { const v = evalStr(a, consts, depth + 1); return typeof v === 'string' ? v : '?'; }).join('');
        }
      }
      return U;
    }
    default: return U;
  }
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
  const consts = new Map();
  (function collect(n) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isVariableDeclarationList(n.parent) && (n.parent.flags & ts.NodeFlags.Const)) consts.set(n.name.text, n.initializer);
    ts.forEachChild(n, collect);
  })(sf);
  const found = [];
  const report = (node, why) => { const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf)); found.push(`${file}:${line + 1}: ${why}: ${node.getText(sf).slice(0, 100)}`); };
  const seen = new Set();
  (function visit(n) {
    // Property keys: { UNKNOWN: 1 }, { "UNKNOWN": 1 }, { ['UNKNOWN']: 1 } (type members and enum members included: they declare the value).
    if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isEnumMember(n)) && n.name && !inType(n)) {
      const nm = n.name;
      const key = ts.isIdentifier(nm) ? nm.text : ts.isComputedPropertyName(nm) ? evalStr(nm.expression, consts) : (ts.isStringLiteral(nm) || ts.isNumericLiteral(nm)) ? nm.text : U;
      if (isForbidden(key)) report(nm, 'forbidden property key');
    }
    // Value expressions. Evaluate only maximal string expressions (skip children already covered).
    const strKinds = [ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateExpression, ts.SyntaxKind.BinaryExpression, ts.SyntaxKind.CallExpression, ts.SyntaxKind.Identifier];
    if (strKinds.includes(n.kind) && !seen.has(n) && !inType(n) && !ts.isImportDeclaration(n.parent ?? n)) {
      const isKeyName = n.parent && (ts.isPropertyAssignment(n.parent) && n.parent.name === n || ts.isPropertyAccessExpression(n.parent) && n.parent.name === n || ts.isEnumMember(n.parent) && n.parent.name === n);
      if (!isKeyName) {
        const v = evalStr(n, consts);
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
