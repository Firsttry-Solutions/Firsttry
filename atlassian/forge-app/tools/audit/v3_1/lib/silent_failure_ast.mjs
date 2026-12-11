#!/usr/bin/env node
// Semantic silent-failure detector (TypeScript AST). It is ADDITIVE to lib/silent_failures.sh (which is a line-window text heuristic): the shell scan is unchanged.
//
// Why it exists: the text scan only looks at the 25 lines after a `catch (` token. It cannot see `catch {` (optional binding), it matches comment text, and it has no
// notion of promise-rejection handlers. This detector parses the code and flags a failure that is DISCARDED:
//   - a catch clause (with or without a binding) whose body is empty, comment-only, or only logs (console.* / logger.*), or whose only exit is a bare
//     `return` / `return undefined|null|void 0|[]|{}` (the failure becomes "no data");
//   - a promise rejection handler, `.catch(fn)` or the second argument of `.then(ok, fn)`, whose function body is empty, only logs, or yields undefined/null/[]/{}.
// A failure is ACCOUNTED (accepted) when the handler rethrows, returns a value other than the empties above (a result object such as { ok:false, code }, or a boolean the
// caller checks), or records it (assignment, ++/--, push/add/record/set on something, i.e. a statement with an effect that is not logging), or hands the error to a named function.
// Comments never count as accounting.
import ts from 'typescript';
import fs from 'node:fs';

const LOG = /^(console|logger|log)\b/;
const isLogCall = (e) => ts.isCallExpression(e) && /^(console|logger|log)(\.|$)/.test(e.expression.getText());
const isEmptyValue = (e) => !e || e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined') || ts.isVoidExpression(e)
  || (ts.isArrayLiteralExpression(e) && e.elements.length === 0) || (ts.isObjectLiteralExpression(e) && e.properties.length === 0);

/** Returns 'DISCARDS' or null for a handler body (a Block). */
function bodyDiscards(block) {
  let accounted = false;
  const visit = (n) => {
    if (accounted) return;
    if (ts.isThrowStatement(n)) { accounted = true; return; }
    if (ts.isReturnStatement(n)) { if (n.expression && !isEmptyValue(n.expression)) accounted = true; return; }
    if (ts.isExpressionStatement(n)) {
      const e = n.expression;
      if (ts.isAwaitExpression(e) ? isLogCall(e.expression) : isLogCall(e)) return;                          // logging is not accounting
      if (ts.isBinaryExpression(e) && e.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && e.operatorToken.kind <= ts.SyntaxKind.LastAssignment) { accounted = true; return; }
      if (ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) { accounted = true; return; }
      if (ts.isCallExpression(e) || (ts.isAwaitExpression(e) && ts.isCallExpression(e.expression))) { accounted = true; return; }   // a recording / cleanup / reporting call
      return;
    }
    if (ts.isVariableStatement(n)) { accounted = true; return; }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(block, visit);
  return accounted ? null : 'DISCARDS';
}

function fnDiscards(fn) {
  if (!fn) return null;
  if (ts.isIdentifier(fn) || ts.isPropertyAccessExpression(fn)) return null;                                    // a named handler: accounted elsewhere
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return null;
  if (ts.isBlock(fn.body)) return bodyDiscards(fn.body);
  const e = fn.body; return isEmptyValue(e) || isLogCall(e) ? 'DISCARDS' : null;                                // expression body: () => undefined / () => ({}) / () => console.log(..)
}

export function scanSilentFailures(text, fileName = 'x.ts') {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out = [];
  const at = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (n) => {
    if (ts.isCatchClause(n)) { const r = bodyDiscards(n.block); if (r) out.push({ kind: 'CATCH_DISCARDS_FAILURE', line: at(n) }); }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const name = n.expression.name.text;
      if (name === 'catch' && n.arguments.length >= 1 && fnDiscards(n.arguments[0])) out.push({ kind: 'PROMISE_CATCH_DISCARDS_FAILURE', line: at(n) });
      if (name === 'then' && n.arguments.length >= 2 && fnDiscards(n.arguments[1])) out.push({ kind: 'PROMISE_THEN_REJECTION_DISCARDS_FAILURE', line: at(n) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2); let bad = 0;
  for (const f of files) { for (const x of scanSilentFailures(fs.readFileSync(f, 'utf8'), f)) { bad++; console.log(`  [SILENT_FAIL_AST] ${x.kind} | ${f}:${x.line}`); } }
  console.log(`  Total AST silent-failure findings: ${bad}`);
  process.exit(bad ? 1 : 0);
}
