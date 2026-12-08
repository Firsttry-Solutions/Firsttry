#!/usr/bin/env node
// Phase 10 / Pattern 1 (catch without error propagation), syntax-tree edition.
// The earlier text heuristic inspected the 25 lines AFTER every `catch (`, so an unrelated `return null` / `return {}` further down the file was attributed to the handler
// (false fail-grade findings on a read-through cache and on a fail-closed permission check). This version analyses ONLY the handler itself: the catch block of try/catch, or
// the function passed to `.catch(...)`. Rules are unchanged: a handler is a FINDING when it logs to console or yields null/undefined/[]/{} and does not propagate the error
// (throw / process.exit / error-carrying return / structured error helper / explicit AUDIT-ALLOW comment).
// usage: catch_scan.mjs <file...>   prints one line per finding: catch_silent_failure<TAB>file<TAB>line<TAB>snippet   (exit 0 always; exit 2 on parse/IO error)
import fs from 'node:fs';
import ts from 'typescript';

const THROW = /\bthrow\b|rethrow/;
const EXIT = /process\.exit\(/;
const ALLOW_COMMENT = /\/\/.*(AUDIT-ALLOW:|safe to|Ignore|not an error|return error status)/i;
const ERROR_RETURN = /return\s+\{[^}]*error|return\s+\{[^}]*ok:\s*false|return\s[^;\n]*Error|return\s[^;\n]*errorStatus/;
const STRUCTURED = /errorCode|traceIdStable|traceIdInstance|emitResolverErrorLog|createFailStateContract/;
const RECORDS_ERROR = /\b\w*(error|failure|failed|reason)\w*\s*=[^=]/i;   // the failure is stored in an error/state variable that the caller later reports
const LOGS = /console\./;
const EMPTY_VALUE_RETURN = /return\s+(null|undefined|\[\]|\{\})\s*[;}\n]|return\s+(null|undefined|\[\]|\{\})$/;

export function analyseHandler(text, bodyIsExpression) {
  if (THROW.test(text) || EXIT.test(text) || ALLOW_COMMENT.test(text) || ERROR_RETURN.test(text) || STRUCTURED.test(text) || RECORDS_ERROR.test(text)) return false;
  if (LOGS.test(text)) return true;
  if (bodyIsExpression) return /^\s*\(?\s*(null|undefined|\[\]|\{\})\s*\)?\s*$/.test(text);
  return EMPTY_VALUE_RETURN.test(text);
}

export function scanSource(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out = [];
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const fullText = (n) => source.slice(n.getFullStart(), n.getEnd());   // includes leading comments
  (function visit(n) {
    if (ts.isCatchClause(n)) {
      const t = source.slice(n.block.getStart(sf), n.block.getEnd());
      if (analyseHandler(fullText(n), false) && !/^\s*\{\s*\}\s*$/.test(t.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''))) out.push([lineOf(n), t.replace(/\s+/g, ' ').slice(0, 160)]);
    } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'catch' && n.arguments.length >= 1) {
      const fn = n.arguments[0];
      if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
        const exprBody = ts.isArrowFunction(fn) && !ts.isBlock(fn.body);
        const t = source.slice(fn.body.getStart(sf), fn.body.getEnd());
        if (analyseHandler(fullText(fn), false) || (exprBody && analyseHandler(t, true))) out.push([lineOf(n), t.replace(/\s+/g, ' ').slice(0, 160)]);
      }
    }
    ts.forEachChild(n, visit);
  })(sf);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    for (const f of process.argv.slice(2)) for (const [line, snip] of scanSource(f, fs.readFileSync(f, 'utf8'))) console.log(`catch_silent_failure\t${f}\t${line}\t${snip}`);
  } catch (e) { console.error(`CATCH_SCAN_ERROR: ${e && e.message || e}`); process.exit(2); }
}
