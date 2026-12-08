#!/usr/bin/env node
// Phase 10 / Pattern 1 (catch without error propagation), syntax-tree edition.
// The earlier text heuristic inspected the 25 lines AFTER every `catch (`, so an unrelated `return null` / `return {}` further down the file was attributed to the handler
// (false fail-grade findings on a read-through cache and on a fail-closed permission check). This version analyses ONLY the handler itself: the catch block of try/catch, or
// the function passed to `.catch(...)` / the second argument of `.then(ok, err)`. A handler is a FINDING when it logs to console or yields null/undefined/[]/{} and does not
// propagate the error (throw / process.exit / error-carrying return / structured error helper / explicit AUDIT-ALLOW comment). Those legacy rules are unchanged.
//
// R76b expansion (rules above NOT weakened; new classes ADDED, each reported under its own label):
//   catch_silent_failure     legacy rule (console-only / empty-value return), now evaluated on the handler's OWN text: code and comments of nested handlers and nested
//                            callbacks are masked, so a `throw` or AUDIT-ALLOW inside an inner callback/catch can no longer excuse the outer handler (nested handlers).
//   catch_empty              empty catch, comment-only catch, optional-binding `catch {}`; only a strict `// AUDIT-ALLOW: <reason>` excuses it.
//   catch_inert              the handler only discards the error: `void e`, `e;`, `const _ = e`, or assigning the error to a variable that is never read.
//   catch_indirect_swallow   the handler's only action is a call to a swallow/ignore/noop-named helper, or to a same-file helper whose body is empty or only logs (resolved
//                            transitively); same for `.catch(helper)` / `.then(ok, helper)`.
//   then_error_swallow       `.then(ok, err)` second-argument error handler that swallows (same analysis as catch).
//   promise_catch_empty      `.catch(() => {})`, `.catch(noop)` (empty/inert function passed to .catch).
//   allsettled_ignored       Promise.allSettled(...) whose result is discarded or never inspected for rejected/status/reason.
//   fire_and_forget          `void <call>`, async IIFE, or floating `.then(f)` / `.finally(f)` statement with no `.catch` / error handler and no whole-body try-catch in the callee.
// Sanctioned per-site exemption: `// AUDIT-ALLOW: <specific reason>` (reason of >= 8 non-space chars) INSIDE the handler (or on the line directly above the statement for
// fire_and_forget / allsettled_ignored). Every such site must also be listed in tools/audit/v3_1/allowlists/audit_allow_reviewed.json (asserted by tests/audit_scanner).
// usage: catch_scan.mjs <file...>   prints one line per finding: <class><TAB>file<TAB>line<TAB>snippet   (exit 0 always; exit 2 on parse/IO error)
import fs from 'node:fs';
import ts from 'typescript';

const THROW = /\bthrow\b|rethrow/;
const EXIT = /process\.exit\(/;
const ALLOW_COMMENT = /\/\/.*(AUDIT-ALLOW:|safe to|Ignore|not an error|return error status)/i;
export const STRICT_ALLOW = /\/\/\s*AUDIT-ALLOW:\s*\S[^\n]{6,}|\/\*\s*AUDIT-ALLOW:\s*\S[\s\S]{6,}?\*\//;
const ERROR_RETURN = /return\s+\{[^}]*error|return\s+\{[^}]*ok:\s*false|return\s[^;\n]*Error|return\s[^;\n]*errorStatus/;
const STRUCTURED = /errorCode|traceIdStable|traceIdInstance|emitResolverErrorLog|createFailStateContract/;
const RECORDS_ERROR = /\b\w*(error|failure|failed|reason)\w*\s*=[^=]/i;   // the failure is stored in an error/state variable that the caller later reports
const LOGS = /console\./;
const EMPTY_VALUE_RETURN = /return\s+(null|undefined|\[\]|\{\})\s*[;}\n]|return\s+(null|undefined|\[\]|\{\})$/;
const SWALLOW_NAME = /(^|[^a-z])(swallow|ignore|noop|nop|suppress|silence|silent|discard|blackhole)|(swallow|ignore|noop|suppress|silence|discard)[A-Z_]?\w*$/i;

export function analyseHandler(text, bodyIsExpression) {
  if (THROW.test(text) || EXIT.test(text) || ALLOW_COMMENT.test(text) || ERROR_RETURN.test(text) || STRUCTURED.test(text) || RECORDS_ERROR.test(text)) return false;
  if (LOGS.test(text)) return true;
  if (bodyIsExpression) return /^\s*\(?\s*(null|undefined|\[\]|\{\})\s*\)?\s*$/.test(text);
  return EMPTY_VALUE_RETURN.test(text);
}

const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n);
const calleeName = (call) => { const e = call.expression; return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null; };
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const isAsync = (fn) => !!(fn && fn.modifiers && fn.modifiers.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));

export function scanSource(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const add = (cls, n, t) => out.push([lineOf(n), t.replace(/\s+/g, ' ').slice(0, 160), cls]);

  // ---- same-file helper resolution (functions / const arrows / methods by name) ----
  const helpers = new Map();   // name -> function-like node
  (function collect(n) {
    if (ts.isFunctionDeclaration(n) && n.name && n.body) helpers.set(n.name.text, n);
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) helpers.set(n.name.text, n.initializer);
    else if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name) && n.body) helpers.set(n.name.text, n);
    ts.forEachChild(n, collect);
  })(sf);

  // handler text with nested functions / nested catch clauses blanked (their throws / allow-comments / returns do not belong to this handler)
  function ownText(handler) {
    const start = handler.getFullStart(); const end = handler.getEnd();
    const ranges = [];
    (function walk(n) {
      if (n !== handler && ts.isCatchClause(n)) { ranges.push([n.getFullStart(), n.getEnd()]); return; }
      if (n !== handler && isFn(n)) { ranges.push([n.getStart(sf), n.getEnd()]); return; }
      ts.forEachChild(n, walk);
    })(handler);
    let t = source.slice(start, end);
    for (const [a, b] of ranges.sort((x, y) => y[0] - x[0])) t = t.slice(0, a - start) + source.slice(a, b).replace(/[^\n]/g, ' ') + t.slice(b - start);
    return t;
  }

  const isInertStmt = (s) => ts.isEmptyStatement(s) || (ts.isExpressionStatement(s) && (ts.isVoidExpression(s.expression) || ts.isIdentifier(s.expression)));
  // is identifier `name` read anywhere in `scope` other than as declaration / plain-assignment target?
  const hasRead = (name, scope) => {
    let reads = 0;
    (function walk(n) {
      if (ts.isIdentifier(n) && n.text === name) {
        const p = n.parent;
        const isDecl = p && ts.isVariableDeclaration(p) && p.name === n;
        const isLhs = p && ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken;
        if (!isDecl && !isLhs) reads++;
      }
      ts.forEachChild(n, walk);
    })(scope);
    return reads > 0;
  };
  const enclosingScope = (n) => { let p = n.parent; while (p && !isFn(p) && !ts.isSourceFile(p)) p = p.parent; return p || sf; };

  // helper body empty or only inert / logging statements (transitive through calls to other swallowing helpers)
  const helperSwallows = (name, depth = 0) => {
    const fn = helpers.get(name);
    if (!fn || depth > 3) return false;
    const body = fn.body;
    if (!ts.isBlock(body)) { const t = body.getText(sf); return /^console\./.test(t) || /^\(?\s*(undefined|null|void 0)\s*\)?$/.test(t); }
    if (body.statements.length === 0) return !STRICT_ALLOW.test(source.slice(body.getFullStart(), body.getEnd()));
    if (THROW.test(stripComments(body.getText(sf))) || STRICT_ALLOW.test(source.slice(body.getFullStart(), body.getEnd()))) return false;
    return body.statements.every((s) => {
      if (isInertStmt(s)) return true;
      if (ts.isExpressionStatement(s) && ts.isCallExpression(s.expression)) {
        const callee = s.expression.expression;
        if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'console') return true;
        const nm = calleeName(s.expression); return !!nm && (SWALLOW_NAME.test(nm) || helperSwallows(nm, depth + 1));
      }
      return false;
    });
  };
  const swallowingName = (nm) => !!nm && (SWALLOW_NAME.test(nm) || helperSwallows(nm));

  // ---- analyse one error handler: CatchClause | arrow/function expression | identifier reference ----
  function analyseErrorHandler(node, kind) {
    const fnLabel = kind === 'then' ? 'then_error_swallow' : 'promise_catch_empty';
    if (ts.isIdentifier(node)) { if (swallowingName(node.text)) add(kind === 'then' ? 'then_error_swallow' : 'catch_indirect_swallow', node, node.text); return; }
    const isCatch = ts.isCatchClause(node);
    const body = isCatch ? node.block : node.body;
    const text = ownText(node);
    const exprBody = !isCatch && !ts.isBlock(body);
    const bodyText = body.getText(sf);
    const allowed = STRICT_ALLOW.test(text);
    const bind = isCatch ? node.variableDeclaration : node.parameters[0];
    const bindName = bind && ts.isIdentifier(bind.name) ? bind.name.text : null;
    const cls = (c) => (isCatch ? c : kind === 'then' ? 'then_error_swallow' : c === 'catch_empty' ? 'promise_catch_empty' : c);
    if (!exprBody) {
      const stmts = body.statements.filter((s) => !ts.isEmptyStatement(s) || true);
      // 1. empty / comment-only (including optional-binding catch and `.catch(() => {})`)
      if (stripComments(bodyText).replace(/^\{|\}$/g, '').trim() === '') { if (!allowed) add(cls('catch_empty'), node, bodyText); return; }
      // 2. inert: void e / e; / const _ = e / assignment to a never-read variable
      const scope = enclosingScope(node);
      const inertAll = stmts.every((s) => {
        if (isInertStmt(s)) return true;
        if (ts.isVariableStatement(s)) return s.declarationList.declarations.every((d) => d.initializer && bindName && ts.isIdentifier(d.initializer) && d.initializer.text === bindName && ts.isIdentifier(d.name) && !hasRead(d.name.text, scope));
        if (ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression) && s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(s.expression.left)) return !hasRead(s.expression.left.text, scope);
        return false;
      });
      if (inertAll) { if (!allowed) add(cls('catch_inert'), node, bodyText); return; }
      // 3. indirect: the only action is a call to a swallowing helper
      if (stmts.length === 1 && ts.isExpressionStatement(stmts[0])) {
        let e = stmts[0].expression; if (ts.isAwaitExpression(e)) e = e.expression;
        if (ts.isCallExpression(e) && swallowingName(calleeName(e)) && !allowed && !STRUCTURED.test(text)) { add(kind === 'then' ? 'then_error_swallow' : 'catch_indirect_swallow', node, bodyText); return; }
      }
    } else {
      let e = body; while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isCallExpression(e) && swallowingName(calleeName(e)) && !allowed) { add(kind === 'then' ? 'then_error_swallow' : 'catch_indirect_swallow', node, bodyText); return; }
      if ((ts.isVoidExpression(e) || (bindName && ts.isIdentifier(e) && e.text === bindName)) && !allowed) { add(cls('catch_inert'), node, bodyText); return; }
    }
    // 4. legacy rule on the handler's OWN text (nested handlers / callbacks masked)
    if (isCatch) { if (analyseHandler(text, false)) add('catch_silent_failure', node, bodyText); }
    else if (analyseHandler(text, false) || (exprBody && analyseHandler(bodyText, true))) add(kind === 'then' ? 'then_error_swallow' : 'catch_silent_failure', node, bodyText);
  }

  // does the promise chain ending at `call` carry an error handler?
  const chainHasHandler = (call) => {
    let e = call;
    while (e) {
      if (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e) || ts.isVoidExpression(e)) { e = e.expression; continue; }
      if (ts.isCallExpression(e)) {
        const nm = calleeName(e);
        if (nm === 'catch' || (nm === 'then' && e.arguments.length >= 2)) return true;
        e = ts.isPropertyAccessExpression(e.expression) ? e.expression.expression : null; continue;
      }
      return false;
    }
    return false;
  };
  const precedingAllow = (n) => STRICT_ALLOW.test(source.slice(n.getFullStart(), n.getStart(sf)));
  // callee whose whole body is try/catch(es): its failures are handled inside (and the catch itself is scanned)
  const bodyIsTryCatch = (fn) => {
    const b = fn && fn.body; if (!b || !ts.isBlock(b)) return false;
    const st = b.statements.filter((s) => !ts.isEmptyStatement(s));
    return st.length >= 1 && st.every((s) => ts.isTryStatement(s) && !!s.catchClause);
  };

  (function visit(n) {
    if (ts.isCatchClause(n)) analyseErrorHandler(n, 'catch');
    else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const nm = n.expression.name.text;
      const h = nm === 'catch' && n.arguments.length >= 1 ? n.arguments[0] : nm === 'then' && n.arguments.length >= 2 ? n.arguments[1] : null;
      if (h && (ts.isArrowFunction(h) || ts.isFunctionExpression(h) || ts.isIdentifier(h))) analyseErrorHandler(h, nm === 'then' ? 'then' : 'catch');
    }
    // Promise.allSettled result discarded or never inspected
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'Promise' && n.expression.name.text === 'allSettled') {
      let up = n.parent; while (up && (ts.isAwaitExpression(up) || ts.isParenthesizedExpression(up))) up = up.parent;
      let bad = false; let host = null;
      if (up && (ts.isExpressionStatement(up) || ts.isVoidExpression(up))) { bad = true; host = ts.isExpressionStatement(up) ? up : up.parent; }
      else if (up && ts.isVariableDeclaration(up) && ts.isIdentifier(up.name)) { const sc = enclosingScope(n); bad = !(hasRead(up.name.text, sc) && /rejected|\.status|\.reason|fulfilled/.test(sc.getText(sf))); host = up.parent.parent; }
      if (bad && !(host && precedingAllow(host))) add('allsettled_ignored', n, n.getText(sf));
    }
    // fire-and-forget
    if (ts.isExpressionStatement(n) && !precedingAllow(n)) {
      let e = n.expression; let isVoid = false;
      if (ts.isVoidExpression(e)) { isVoid = true; e = e.expression; }
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isCallExpression(e) && !chainHasHandler(e)) {
        const callee = e.expression; let inner = callee; while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
        const nm = calleeName(e);
        const resolved = nm && ts.isIdentifier(callee) ? helpers.get(nm) : null;
        if ((ts.isArrowFunction(inner) || ts.isFunctionExpression(inner)) && isAsync(inner)) { if (!bodyIsTryCatch(inner)) add('fire_and_forget', n, n.getText(sf)); }
        else if ((nm === 'then' && e.arguments.length < 2) || nm === 'finally') add('fire_and_forget', n, n.getText(sf));
        else if (isVoid && !(ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'console')) { if (!(resolved && !isAsync(resolved)) && !bodyIsTryCatch(resolved)) add('fire_and_forget', n, n.getText(sf)); }
        else if (!isVoid && resolved && isAsync(resolved) && !bodyIsTryCatch(resolved)) add('fire_and_forget', n, n.getText(sf));
      }
    }
    ts.forEachChild(n, visit);
  })(sf);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    for (const f of process.argv.slice(2)) for (const [line, s, cls] of scanSource(f, fs.readFileSync(f, 'utf8'))) console.log(`${cls}\t${f}\t${line}\t${s}`);
  } catch (e) { console.error(`CATCH_SCAN_ERROR: ${e && e.message || e}`); process.exit(2); }
}
