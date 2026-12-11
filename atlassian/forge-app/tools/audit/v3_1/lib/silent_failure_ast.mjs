#!/usr/bin/env node
// Semantic silent-failure detector (TypeScript AST). ADDITIVE to lib/catch_scan.mjs and the text heuristics in lib/silent_failures.sh (nothing there is changed or weakened).
//
// A failure is DISCARDED when a failure handler (a catch clause, `.catch(fn)`, the second argument of `.then(ok, fn)`) ends without ACCOUNTING for it.
// ACCOUNTING is a data-flow property, not the mere presence of a statement. A handler accounts for the failure only through one of these SINKS:
//   throw                                 any `throw` in the handler (rethrow / wrap);
//   return <value>                        a returned value that SIGNALS the failure (`false`, `{ ok:false, code }`, `{ error }`, `{ status:'FAILED' }`, a value derived from the caught
//                                         error, a call to a fail/error/reject-named helper) or is a COMPUTED recovery value. A returned CONSTANT is not accounting (`return 1`,
//                                         `return true`, `return 'x'`), and neither is a FALSE-SUCCESS claim (`{ ok:true }`, `{ status:'DELETED' }`, `{ success:true }`);
//   assignment / ++ / += / .push / .record   to state declared OUTSIDE the handler, and that state must be READ somewhere (a counter nobody reads, `lastError = e` never consumed
//                                         and `errors.push(e)` on an array nobody inspects are discarded failures); state reachable through `this` / a parameter is accepted;
//   a call that receives the caught error (or a value derived from it), or whose name signals a failure (`markFailed`, `reportError`, ...), or a recording method
//                                         (`ledger.record(code)`, `failures.add(...)`) on state outside the handler. A call into a same-file helper whose own body discards is not accounting.
// These are NEVER accounting: an empty / comment-only body; logging (console.*, logger.*, log*/debug* helpers, `.catch(console.error)`); a variable declaration or an assignment to a
// handler-local variable (`const _x = 1`, `const r = foo()`, `const unused = e`); a call that neither receives the error nor records anything; `void e` / `e;`; a bare `return`
// or `return undefined|null|void 0|[]|{}`; named handlers that are swallow/ignore/noop-named, or that resolve (same file) to a body that discards.
// Nested functions inside a handler are not searched for sinks (a throw inside an unrelated callback does not excuse the handler). Comments never count.
// LIMITS (additive, not a proof): no type information and no cross-file resolution. An imported named handler, a method on a parameter, or state reachable through `this` is accepted
// on trust. It does not verify that a returned failure code is checked by the caller.
//   usage: silent_failure_ast.mjs [--json] <file...>      exit 1 when a finding exists
import ts from 'typescript';
import fs from 'node:fs';

const LOG_RECV = /(^|\.)(console|logger|log|logging)(\.|$)/;
const LOG_NAME = /^(log|debug|trace|info|warn|print|dump|console)|[a-z0-9_](Log|Debug|Trace|Warn)\b|[Ll]ogger/;
const SWALLOW = /(^|[^a-z])(swallow|ignore|noop|nop|suppress|silence|silent|discard|blackhole)|(swallow|ignore|noop|suppress|silence|discard)[A-Z_]?\w*$/i;
const RECORD_METHOD = /^(record|push|unshift|add|set|append|increment|inc|incr|mark|count|fail|report|enqueue|register|note|collect|capture|reject|abort|rollback|quarantine|flag|downgrade|escalate|insert|put)/i;
const FAILURE_NAME = /fail|error|reject|den(y|ied)|unavail|abort|incomplete|partial|refus|cannot|unsupported/i;
const FAIL_VOCAB = /fail|error|denied|refus|reject|unavailable|not.?available|not.?evaluated|not.?enumerable|not.?permitted|incomplete|partial|unknown|undetermined|invalid|malformed|unreadable|unparseable|threw|throw|timeout|timed.?out|expired|stale|degraded|pending|unverified|blocked|aborted|unsafe|forbidden|unauthori[sz]ed/i;
const SUCCESS_VOCAB = /^(ok|okay|success|succeeded|successful|done|deleted|completed?|proven|passed|valid|ready|active|healthy|synced|saved|purged|removed|cleared|verified|accepted|granted|licensed|allowed)$/i;
const ERR_KEY = /^(error|err|errors|errorcode|code|reason|failed|failure|failures|failedcount|cause|exception|message|detail|details)$/i;
const OK_KEY = /^(ok|success|succeeded|passed|valid|complete|completed|done|deleted|proven)$/i;
const STATUS_KEY = /^(status|state|result|outcome|verdict|kind)$/i;
const FN = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) || ts.isClassLike(n);
const unwrap = (e) => { while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isAwaitExpression(e) || ts.isTypeAssertionExpression?.(e) || ts.isSatisfiesExpression?.(e))) e = e.expression; return e; };
const isAssignOp = (k) => k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;

const isEmptyValue = (e) => { e = unwrap(e); return !e || e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined') || ts.isVoidExpression(e)
  || (ts.isArrayLiteralExpression(e) && e.elements.length === 0) || (ts.isObjectLiteralExpression(e) && e.properties.length === 0); };
const calleeText = (call) => call.expression.getText();
const calleeLastName = (call) => { const e = call.expression; return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : ''; };
const isLogCall = (c) => { if (!ts.isCallExpression(c)) return false; const t = calleeText(c); return LOG_RECV.test(t) || LOG_NAME.test(calleeLastName(c)); };

/** every identifier name bound by a binding name (identifier or destructuring pattern) */
function boundNames(name, out = []) {
  if (!name) return out;
  if (ts.isIdentifier(name)) out.push(name.text);
  else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) for (const el of name.elements) if (ts.isBindingElement(el)) boundNames(el.name, out);
  return out;
}

/** visit a subtree without descending into nested functions / classes */
function walkNoFn(node, cb) {
  const v = (n) => { if (cb(n) === false) return; if (FN(n)) return; ts.forEachChild(n, v); };
  ts.forEachChild(node, v);
}
const refs = (node, names) => { if (!node || names.size === 0) return false; let hit = false; const v = (n) => { if (hit) return; if (ts.isIdentifier(n) && names.has(n.text) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) { hit = true; return; } ts.forEachChild(n, v); }; v(node); return hit; };

function makeAnalyser(sf) {
  /* ---- same-file helpers by name ---- */
  const helpers = new Map();
  (function collect(n) {
    if (ts.isFunctionDeclaration(n) && n.name && n.body) helpers.set(n.name.text, n);
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) helpers.set(n.name.text, n.initializer);
    else if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name) && n.body) helpers.set(n.name.text, n);
    ts.forEachChild(n, collect);
  })(sf);

  /* ---- is the (outer) variable READ anywhere in its scope? ---- */
  function declaringScope(name, from) {
    for (let p = from.parent; p; p = p.parent) {
      if ((ts.isFunctionLike(p)) && p.parameters && p.parameters.some((q) => boundNames(q.name).includes(name))) return { kind: 'param' };
      if (ts.isBlock(p) || ts.isSourceFile(p) || ts.isModuleBlock(p) || ts.isCaseClause(p)) {
        const stmts = p.statements;
        for (const s of stmts) {
          if (ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => boundNames(d.name).includes(name))) {
            const exported = ts.isSourceFile(p) && s.modifiers && s.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
            return { kind: exported ? 'exported' : 'local', scope: p };
          }
          if (ts.isFunctionDeclaration(s) && s.name && s.name.text === name) return { kind: 'param' };
        }
      }
      if (ts.isCatchClause(p) && p.variableDeclaration && boundNames(p.variableDeclaration.name).includes(name)) return { kind: 'param' };
    }
    return { kind: 'unknown' };
  }
  const exportedViaList = (name) => sf.statements.some((s) => ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause) && s.exportClause.elements.some((el) => el.name.text === name || el.propertyName?.text === name));
  function isRead(id) {
    const p = id.parent;
    if (ts.isVariableDeclaration(p) && p.name === id) return false;
    if (ts.isBindingElement(p) && p.name === id) return false;
    if (ts.isParameter(p) && p.name === id) return false;
    if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
    if (ts.isPropertyAssignment(p) && p.name === id) return false;
    if (ts.isBinaryExpression(p) && p.left === id && isAssignOp(p.operatorToken.kind)) {
      if (p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return false;
      return !ts.isExpressionStatement(p.parent);                                   // `x += 1;` alone is a self-update, not a read
    }
    if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) && ts.isExpressionStatement(p.parent) && (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)) return false;
    if (ts.isExpressionStatement(p) || ts.isVoidExpression(p)) return false;      // `x;` / `void x`
    if (ts.isPropertyAccessExpression(p) && p.expression === id && ts.isCallExpression(p.parent) && p.parent.expression === p && ts.isExpressionStatement(unwrapStmtParent(p.parent)) && RECORD_METHOD.test(p.name.text)) return false;   // `errors.push(e);`
    for (let q = id.parent; q && !ts.isStatement(q); q = q.parent) if (ts.isCallExpression(q) && isLogCall(q) && ts.isExpressionStatement(unwrapStmtParent(q))) return false;   // only passed to a logger (result discarded)
    return true;
  }
  function unwrapStmtParent(call) { let n = call; while (n.parent && (ts.isAwaitExpression(n.parent) || ts.isParenthesizedExpression(n.parent))) n = n.parent; return n.parent; }
  function consumed(name, from) {
    const d = declaringScope(name, from);
    if (d.kind !== 'local') return true;                                            // parameter / import / global / exported: cannot be disproved here
    if (exportedViaList(name)) return true;
    let read = false;
    const v = (n) => { if (read) return; if (ts.isIdentifier(n) && n.text === name && isRead(n)) { read = true; return; } ts.forEachChild(n, v); };
    v(d.scope);
    return read;
  }

  /* ---- classification of a returned expression ---- */
  function isConstant(e, locals, depth = 0) {
    e = unwrap(e); if (!e || depth > 6) return false;
    if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || ts.isBigIntLiteral(e) || ts.isRegularExpressionLiteral(e)) return true;
    if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword || e.kind === ts.SyntaxKind.NullKeyword) return true;
    if (ts.isIdentifier(e)) { if (e.text === 'undefined') return true; const init = locals.get(e.text); return !!init && isConstant(init, locals, depth + 1); }
    if (ts.isTemplateExpression(e)) return e.templateSpans.every((s) => isConstant(s.expression, locals, depth + 1));
    if (ts.isPrefixUnaryExpression(e)) return isConstant(e.operand, locals, depth + 1);
    if (ts.isBinaryExpression(e)) return isConstant(e.left, locals, depth + 1) && isConstant(e.right, locals, depth + 1);
    if (ts.isArrayLiteralExpression(e)) return e.elements.every((x) => isConstant(x, locals, depth + 1));
    if (ts.isObjectLiteralExpression(e)) return e.properties.every((p) => ts.isPropertyAssignment(p) && isConstant(p.initializer, locals, depth + 1));
    return false;
  }
  const propKey = (p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : '');
  const isTrue = (e) => unwrap(e)?.kind === ts.SyntaxKind.TrueKeyword;
  const isFalse = (e) => unwrap(e)?.kind === ts.SyntaxKind.FalseKeyword;
  /** 'FAIL_SIGNAL' | 'SUCCESS_CLAIM' | 'CONSTANT' | 'COMPUTED' */
  function classify(e, ctx) {
    e = unwrap(e);
    if (isFalse(e)) return 'FAIL_SIGNAL';
    if (ts.isStringLiteralLike(e)) return FAIL_VOCAB.test(e.text) ? 'FAIL_SIGNAL' : SUCCESS_VOCAB.test(e.text.trim()) ? 'SUCCESS_CLAIM' : 'CONSTANT';
    if (ts.isObjectLiteralExpression(e)) {
      let fail = false, ok = false, weakFalse = false;
      for (const p of e.properties) {
        if (ts.isSpreadAssignment(p)) { if (refs(p.expression, ctx.tainted)) fail = true; continue; }
        const k = propKey(p).replace(/^_+/, ''); const val = ts.isPropertyAssignment(p) ? unwrap(p.initializer) : ts.isShorthandPropertyAssignment(p) ? p.name : null;
        if (!k || !val) continue;
        const nullish = val.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(val) && val.text === 'undefined') || isFalse(val);
        if (OK_KEY.test(k)) { if (isFalse(val)) fail = true; else if (isTrue(val)) ok = true; continue; }
        if (/unparse|unread|malformed|invalid|unavailable|degraded|stale/i.test(k) && !isFalse(val) && !nullish) { fail = true; continue; }
        if (isFalse(val)) { weakFalse = true; continue; }
        if (/^(failed|failure)$/i.test(k)) { if (isTrue(val) || (!nullish && !ts.isNumericLiteral(val)) || (ts.isNumericLiteral(val) && Number(val.text) > 0)) fail = true; continue; }
        if (ERR_KEY.test(k) && !nullish && !(ts.isNumericLiteral(val) && Number(val.text) === 0) && !(ts.isStringLiteralLike(val) && val.text === '') && !isEmptyValue(val)) { fail = true; continue; }
        if (STATUS_KEY.test(k) && ts.isStringLiteralLike(val)) { if (FAIL_VOCAB.test(val.text)) fail = true; else if (SUCCESS_VOCAB.test(val.text.trim())) ok = true; }
      }
      if (fail) return 'FAIL_SIGNAL';
      if (ok) return 'SUCCESS_CLAIM';
      if (weakFalse) return 'FAIL_SIGNAL';
      if (refs(e, ctx.tainted)) return 'FAIL_SIGNAL';
      return isConstant(e, ctx.locals) ? 'CONSTANT' : 'COMPUTED';
    }
    if (ts.isArrayLiteralExpression(e) && e.elements.some((x) => classify(x, ctx) === 'FAIL_SIGNAL')) return 'FAIL_SIGNAL';   // a typed note list: ['CACHE_WRITE_FAILED']
    if (refs(e, ctx.tainted)) return 'FAIL_SIGNAL';
    if (ts.isCallExpression(e)) return FAILURE_NAME.test(calleeLastName(e)) ? 'FAIL_SIGNAL' : 'COMPUTED';
    if (ts.isNewExpression(e)) return 'COMPUTED';
    if (ts.isIdentifier(e) && ctx.locals.has(e.text)) { const init = ctx.locals.get(e.text); return init ? classify(init, ctx) : 'CONSTANT'; }
    if (isConstant(e, ctx.locals)) return 'CONSTANT';
    return 'COMPUTED';
  }

  /* ---- is a call statement accounting? ---- */
  function callAccounts(call, ctx) {
    const last = calleeLastName(call); const text = calleeText(call);
    if (LOG_RECV.test(text) || LOG_NAME.test(last) || SWALLOW.test(last)) return false;
    if (text === 'process.exit') { const a = call.arguments[0]; return !(a && ts.isNumericLiteral(a) && Number(a.text) === 0); }
    if (ts.isIdentifier(call.expression) || (ts.isPropertyAccessExpression(call.expression) && call.expression.expression.kind === ts.SyntaxKind.ThisKeyword)) {
      const h = helpers.get(last);
      if (h && h.body) { if (ctx.seen.has(h)) return false; return !discardsFn(h, ctx.seen); }   // a same-file helper accounts iff its own body does (it records / returns / throws)
    }
    if (FAILURE_NAME.test(last)) return true;
    if (ts.isPropertyAccessExpression(call.expression) && RECORD_METHOD.test(last)) {            // recording into a collection / ledger: decided by whether that state is consumed
      let root = call.expression.expression; while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isCallExpression(root)) root = root.expression;
      if (root.kind === ts.SyntaxKind.ThisKeyword || !ts.isIdentifier(root)) return true;
      if (ctx.locals.has(root.text) || ctx.bound.has(root.text)) return false;           // recording into a handler-local object nobody sees
      return consumed(root.text, ctx.node);
    }
    const plainArgs = call.arguments.filter((a) => !ts.isArrowFunction(unwrap(a)) && !ts.isFunctionExpression(unwrap(a)));   // a callback that mentions the error is not a hand-off of it
    if (plainArgs.some((a) => refs(a, ctx.tainted))) return true;
    if (plainArgs.some((a) => { const u = unwrap(a); return (ts.isStringLiteralLike(u) && FAIL_VOCAB.test(u.text)) || (ts.isObjectLiteralExpression(u) && classify(u, ctx) === 'FAIL_SIGNAL'); })) return true;   // `stop('TRANSPORT_ERROR')`, `resolve('ERROR')`
    return false;
  }

  /* ---- analyse a handler body ---- */
  function analyseBlock(block, paramNames, seen) {
    const bound = new Set(paramNames); const locals = new Map(); const tainted = new Set(paramNames);
    walkNoFn(block, (n) => { if (ts.isVariableDeclaration(n)) for (const nm of boundNames(n.name)) { locals.set(nm, ts.isIdentifier(n.name) ? n.initializer : undefined); bound.add(nm); } });
    for (let i = 0; i < 6; i++) walkNoFn(block, (n) => {                      // taint: locals derived from the caught error
      if (ts.isVariableDeclaration(n) && n.initializer && refs(n.initializer, tainted)) for (const nm of boundNames(n.name)) tainted.add(nm);
      if (ts.isBinaryExpression(n) && isAssignOp(n.operatorToken.kind) && ts.isIdentifier(n.left) && bound.has(n.left.text) && refs(n.right, tainted)) tainted.add(n.left.text);
    });
    const ctx = { tainted, locals, bound, seen, node: block };
    let accounted = false; let sawSuccess = false, sawConstant = false;
    const sink = (n) => {
      if (accounted) return false;
      if (ts.isThrowStatement(n)) { accounted = true; return false; }
      if (ts.isReturnStatement(n)) {
        if (n.expression && !isEmptyValue(n.expression)) { const c = classify(n.expression, ctx); if (c === 'FAIL_SIGNAL' || c === 'COMPUTED') accounted = true; else if (c === 'SUCCESS_CLAIM') sawSuccess = true; else sawConstant = true; }
        return false;
      }
      if (ts.isVariableDeclaration(n) && n.initializer) { const i = unwrap(n.initializer); if (ts.isCallExpression(i) && callAccounts(i, ctx)) accounted = true; return; }
      if (ts.isExpressionStatement(n)) {
        const e = unwrap(n.expression);
        if (ts.isVoidExpression(e)) return false;
        if (ts.isBinaryExpression(e) && isAssignOp(e.operatorToken.kind)) {
          const l = e.left;
          if (ts.isIdentifier(l)) { if (!ctx.bound.has(l.text) && consumed(l.text, block)) accounted = true; return false; }
          let root = l; while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
          if (root.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(root) && !ctx.bound.has(root.text))) accounted = true;
          return false;
        }
        if ((ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) && (e.operator === ts.SyntaxKind.PlusPlusToken || e.operator === ts.SyntaxKind.MinusMinusToken)) {
          const t = e.operand; if (ts.isIdentifier(t)) { if (!ctx.bound.has(t.text) && consumed(t.text, block)) accounted = true; }
          else { let root = t; while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression; if (root.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(root) && !ctx.bound.has(root.text))) accounted = true; }
          return false;
        }
        if (ts.isCallExpression(e)) { if (callAccounts(e, ctx)) accounted = true; return false; }
        return false;
      }
    };
    walkNoFn(block, sink);
    if (accounted) return null;
    const stmts = block.statements;
    if (stmts.length === 0) return 'EMPTY_HANDLER';
    if (sawSuccess) return 'FALSE_SUCCESS_RETURN';
    if (sawConstant) return 'CONSTANT_RETURN';
    let onlyLog = true, anyDecl = false, anyReturnEmpty = false;
    for (const s of stmts) {
      if (ts.isExpressionStatement(s) && isLogCall(unwrap(s.expression))) continue;
      if (ts.isVariableStatement(s)) { anyDecl = true; onlyLog = false; continue; }
      if (ts.isReturnStatement(s)) { anyReturnEmpty = true; continue; }
      onlyLog = false;
    }
    if (anyReturnEmpty) return 'EMPTY_RETURN';
    if (onlyLog) return 'LOG_ONLY';
    if (anyDecl) return 'UNREAD_VARIABLE';
    return 'NON_ACCOUNTING_STATEMENTS';
  }

  function discardsFn(fn, seen = new Set()) {
    if (seen.has(fn)) return null; seen.add(fn);
    const params = fn.parameters ? fn.parameters.flatMap((p) => boundNames(p.name)) : [];
    if (ts.isBlock(fn.body)) return analyseBlock(fn.body, params, seen);
    const e = unwrap(fn.body);
    if (isEmptyValue(e)) return 'EMPTY_RETURN';
    if (ts.isCallExpression(e) && (isLogCall(e) || SWALLOW.test(calleeLastName(e)))) return 'LOG_ONLY';
    const ctx = { tainted: new Set(params), locals: new Map(), bound: new Set(params), seen, node: fn };
    const c = classify(e, ctx);
    return c === 'SUCCESS_CLAIM' ? 'FALSE_SUCCESS_RETURN' : c === 'CONSTANT' ? 'CONSTANT_RETURN' : null;
  }
  /** the handler argument of .catch / .then(_, h) */
  function handlerDiscards(arg) {
    const a = unwrap(arg);
    if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) return discardsFn(a);
    const t = a.getText();
    if (ts.isIdentifier(a) || ts.isPropertyAccessExpression(a)) {
      if (LOG_RECV.test(t) || LOG_NAME.test(ts.isIdentifier(a) ? a.text : a.name.text)) return 'LOG_ONLY';
      if (SWALLOW.test(ts.isIdentifier(a) ? a.text : a.name.text)) return 'SWALLOW_NAMED_HANDLER';
      const nm = ts.isIdentifier(a) ? a.text : (a.expression.kind === ts.SyntaxKind.ThisKeyword ? a.name.text : '');
      const h = nm && helpers.get(nm);
      if (h) return discardsFn(h);
    }
    return null;                                                                   // imported / unresolvable named handler: accepted on trust (documented limit)
  }
  return { analyseBlock, handlerDiscards };
}

/** nearest enclosing named function / method / const-arrow (stable across line shifts; used as the site id of the ratcheted baseline) */
function enclosingName(n) {
  for (let p = n.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p) || ts.isClassDeclaration(p)) && p.name) return p.name.getText();
    if (ts.isFunctionLike(p) && p.parent) {
      if (ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text;
      if (ts.isPropertyAssignment(p.parent) && p.parent.name) return p.parent.name.getText();
    }
  }
  return '<module>';
}

export function scanSilentFailures(text, fileName = 'x.ts') {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const A = makeAnalyser(sf); const out = [];
  const at = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (n) => {
    if (ts.isCatchClause(n)) { const r = A.analyseBlock(n.block, n.variableDeclaration ? boundNames(n.variableDeclaration.name) : [], new Set()); if (r) out.push({ kind: 'CATCH_DISCARDS_FAILURE', line: at(n), why: r, fn: enclosingName(n) }); }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const name = n.expression.name.text;
      if (name === 'catch' && n.arguments.length >= 1) { const r = A.handlerDiscards(n.arguments[0]); if (r) out.push({ kind: 'PROMISE_CATCH_DISCARDS_FAILURE', line: at(n), why: r, fn: enclosingName(n) }); }
      if (name === 'then' && n.arguments.length >= 2) { const r = A.handlerDiscards(n.arguments[1]); if (r) out.push({ kind: 'PROMISE_THEN_REJECTION_DISCARDS_FAILURE', line: at(n), why: r, fn: enclosingName(n) }); }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2); const json = args[0] === '--json'; const files = json ? args.slice(1) : args; let bad = 0; const all = [];
  for (const f of files) { for (const x of scanSilentFailures(fs.readFileSync(f, 'utf8'), f)) { bad++; all.push({ file: f, ...x }); if (!json) console.log(`  [SILENT_FAIL_AST] ${x.kind} | ${f}:${x.line}`); } }
  if (json) console.log(JSON.stringify(all)); else console.log(`  Total AST silent-failure findings: ${bad}`);
  process.exit(bad ? 1 : 0);
}
