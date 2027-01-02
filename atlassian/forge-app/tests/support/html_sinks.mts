// Finds every way the gadget UI could put a string into the page as markup, by reading the code with the TypeScript compiler (not text patterns), so formatting, comments, missing semicolons and
// element-access spellings do not matter. The only assignment allowed is the empty string (clearing an element).
import ts from 'typescript';
const SINK_PROPS = new Set(['innerHTML', 'outerHTML', 'srcdoc']);
const SINK_CALLS = new Set(['insertAdjacentHTML', 'setHTMLUnsafe', 'parseHTMLUnsafe', 'createContextualFragment', 'write', 'writeln', 'parseFromString', 'dangerouslySetInnerHTML']);
// Properties that hold an address or code: a value must not reach them unless it comes from safeHref(...) or is a literal.
const ADDRESS_PROPS = new Set(['href', 'src', 'action', 'formAction', 'formaction', 'data', 'srcset', 'poster', 'codebase', 'xlink:href']);
const ADDRESS_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'data', 'srcset', 'poster', 'xlink:href', 'style', 'srcdoc']);
// An address may come from: a literal; a blob URL made in the same file (URL.createObjectURL), also through a const; or the named support-address constant. Anything else (a value from the server, an argument) is a finding.
const isObjectUrlCall = (e: ts.Expression): boolean => ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'createObjectURL';
function isLiteralOrSafe(e: ts.Expression, sf?: ts.SourceFile): boolean {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
  if (ts.isStringLiteralLike(e) || isObjectUrlCall(e)) return true;
  if (ts.isIdentifier(e)) {
    if (e.text === 'SUPPORT_URL') return true;
    if (!sf) return false; let ok = false;
    (function v(n: ts.Node) { if (!ok && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === e.text && n.initializer && (n.parent.flags & ts.NodeFlags.Const) && isObjectUrlCall(n.initializer)) ok = true; ts.forEachChild(n, v); })(sf);
    return ok;
  }
  return false;
}
const isEmptyString = (e: ts.Expression): boolean => { while (ts.isParenthesizedExpression(e)) e = e.expression; return (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) && e.text === ''; };
// A computed key is resolved when it is a literal, a concatenation of literals, or a const of the same file initialised with one; a key only known at run time cannot be read statically (a stated limit).
function fold(e: ts.Expression, sf: ts.SourceFile, depth = 0): string | null {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) { const a = fold(e.left, sf, depth), b = fold(e.right, sf, depth); return a !== null && b !== null ? a + b : null; }
  if (ts.isTemplateExpression(e)) { let o = e.head.text; for (const sp of e.templateSpans) { const v = fold(sp.expression, sf, depth); if (v === null) return null; o += v + sp.literal.text; } return o; }
  if (ts.isIdentifier(e) && depth < 4) { let r: string | null = null; (function v(n: ts.Node) { if (r === null && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === e.getText(sf) && n.initializer && (n.parent.flags & ts.NodeFlags.Const)) r = fold(n.initializer, sf, depth + 1); ts.forEachChild(n, v); })(sf); return r; }
  return null;
}
// element builders: for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v): the name comes from the keys written at the call sites, which are read by the object-literal rule below.
function isBuilderKey(nameArg: ts.Expression, sf: ts.SourceFile): boolean {
  if (!ts.isIdentifier(nameArg)) return false; let ok = false;
  // a helper that takes the name as a parameter is accepted only when its own body refuses on* / srcdoc names first
  for (let p: ts.Node | undefined = nameArg.parent; p && !ok; p = p.parent) if (ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isArrowFunction(p)) { if (p.parameters.some((q) => ts.isIdentifier(q.name) && q.name.text === nameArg.text) && /\/\^\(on\|srcdoc/.test(p.getText(sf))) ok = true; break; }
  if (ok) return true;
  (function v(n: ts.Node) { if (!ok && ts.isForOfStatement(n) && ts.isVariableDeclarationList(n.initializer)) { const d = n.initializer.declarations[0]; if (d && ts.isArrayBindingPattern(d.name) && d.name.elements.some((x) => ts.isBindingElement(x) && ts.isIdentifier(x.name) && x.name.text === nameArg.text) && /Object\.entries\(/.test(n.expression.getText(sf))) ok = true; } ts.forEachChild(n, v); })(sf);
  return ok;
}
const isStyleSafe = (e: ts.Expression): boolean => ts.isIdentifier(e) && e.text === 's';   // the sink's own rebuilt style value (safe_dom.ts, already checked by safeStyle)
let CURRENT: ts.SourceFile;
const propName = (n: ts.Node): string | null => {
  if (ts.isPropertyAccessExpression(n)) return n.name.text;
  if (ts.isElementAccessExpression(n)) return fold(n.argumentExpression, CURRENT);
  return null;
};
export interface Sink { line: number; kind: string; text: string }
export function findHtmlSinks(fileName: string, text: string): Sink[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2020, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS); const out: Sink[] = []; CURRENT = sf;
  const add = (n: ts.Node, kind: string) => out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, kind, text: n.getText(sf).replace(/\s+/g, ' ').slice(0, 100) });
  const isAssign = (k: ts.SyntaxKind): boolean => k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;   // =, +=, ||=, &&=, ??= and the rest
  (function visit(n: ts.Node) {
    if (ts.isBinaryExpression(n) && isAssign(n.operatorToken.kind)) {
      const name = propName(n.left); if (name && SINK_PROPS.has(name) && !(n.operatorToken.kind === ts.SyntaxKind.EqualsToken && isEmptyString(n.right))) add(n, `assignment to ${name}`);
      if (name && ADDRESS_PROPS.has(name) && !isLiteralOrSafe(n.right, sf)) add(n, `address property ${name} set from a value (allowed: literal, URL.createObjectURL result, SUPPORT_URL)`);
      // destructuring assignment: [el.innerHTML] = [v];  ({ x: el.innerHTML } = obj)
      if (n.operatorToken.kind === ts.SyntaxKind.EqualsToken && (ts.isArrayLiteralExpression(n.left) || ts.isObjectLiteralExpression(n.left))) (function target(t: ts.Node) {
        if (ts.isPropertyAccessExpression(t) || ts.isElementAccessExpression(t)) { const nm = propName(t); if (nm && SINK_PROPS.has(nm)) add(t, `destructuring assignment to ${nm}`); return; }
        if (ts.isPropertyAssignment(t)) return target(t.initializer); if (ts.isShorthandPropertyAssignment(t)) return; if (ts.isSpreadElement(t) || ts.isSpreadAssignment(t)) return target((t as ts.SpreadElement).expression); if (ts.isBinaryExpression(t)) return target(t.left);
        ts.forEachChild(t, target);
      })(n.left);
    }
    // for (el.innerHTML of list) / for (el.innerHTML in obj)
    if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && (ts.isPropertyAccessExpression(n.initializer) || ts.isElementAccessExpression(n.initializer))) { const nm = propName(n.initializer); if (nm && SINK_PROPS.has(nm)) add(n, `loop target ${nm}`); }
    // a property that is a sink method, read without calling it (alias): const w = document.write; w(x)
    if ((ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) { const nm = propName(n); if (nm && SINK_CALLS.has(nm) && nm !== 'parseFromString') add(n, `reference to ${nm} (alias of a markup sink)`); }
    // Reflect.set(el, 'innerHTML', v) / Reflect.defineProperty / Object.defineProperty
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && /^(Reflect|Object)$/.test(n.expression.expression.text) && /^(set|defineProperty|assign|defineProperties)$/.test(n.expression.name.text)) {
      for (const a of n.arguments) { const f = ts.isExpression(a) ? fold(a, sf) : null; if (f && (SINK_PROPS.has(f) || ADDRESS_PROPS.has(f))) add(n, `${n.expression.expression.text}.${n.expression.name.text} on ${f}`); }
    }
    // eval, new Function, Function(...), timers given text
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const nm = n.expression.text; const a0 = n.arguments[0];
      if (nm === 'eval' || nm === 'Function') add(n, `call to ${nm}`);
      if ((nm === 'setTimeout' || nm === 'setInterval') && a0 && (ts.isStringLiteralLike(a0) || ts.isTemplateExpression(a0) || (ts.isBinaryExpression(a0) && a0.operatorToken.kind === ts.SyntaxKind.PlusToken))) add(n, `${nm} given text (it is run as code)`);
      if (nm === 'html') add(n, 'html called as a function (it is a tagged template)');
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && (n.expression.text === 'Function' || (n.expression.text === 'SafeHtml' && !/safe_dom\.ts$/.test(fileName)))) add(n, `new ${n.expression.text}`);
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'SafeHtml' && n.name.text === 'prototype' && !/safe_dom\.ts$/.test(fileName)) add(n, 'SafeHtml.prototype');
    // a cast to SafeHtml, written either way (<SafeHtml>x / x as SafeHtml, also as unknown as SafeHtml)
    if ((ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) && n.type.getText(sf) === 'SafeHtml') add(n, 'cast to SafeHtml');
    if (ts.isPropertyAssignment(n) && n.name && (ts.isIdentifier(n.name) || ts.isStringLiteralLike(n.name)) && /^(on(click|dblclick|error|load|mouse[a-z]+|focus[a-z]*|blur|change|submit|input|key[a-z]+|toggle|animation[a-z]+|pointer[a-z]+|touch[a-z]+|wheel|begin|drag[a-z]*|drop|scroll|resize|select|abort|auxclick|contextmenu|beforeunload|message|readystatechange)|srcdoc)$/.test(n.name.text) && !/safe_dom\.ts$/.test(fileName)) add(n, `object key ${n.name.text} (lower-case event attribute name: an element builder would set it as an attribute; camel-case callback names like onRefresh are not matched)`);
    if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) { const nm = n.name && (ts.isIdentifier(n.name) || ts.isStringLiteralLike(n.name)) ? n.name.text : ''; if (SINK_PROPS.has(nm) && !(ts.isPropertyAssignment(n) && isEmptyString(n.initializer))) add(n, `object property ${nm} (Object.assign / setAttribute-like use)`); }
    if (ts.isCallExpression(n)) {
      const c = n.expression; const nm = ts.isPropertyAccessExpression(c) ? c.name.text : ts.isIdentifier(c) ? c.text : ts.isElementAccessExpression(c) ? (fold(c.argumentExpression, sf) ?? '') : '';
      if (SINK_CALLS.has(nm) && !(nm === 'parseFromString' && /safe_dom\.ts$/.test(fileName))) add(n, `call to ${nm}`);
      if (ts.isIdentifier(c) && c.text === 'setHTML' && !/safe_dom\.ts$/.test(fileName)) { /* the page-local setHTML(id, SafeHtml) wrapper is allowed only when it is the typed one; a call is fine, a definition taking a string is not (see below) */ }
      if ((nm === 'setAttribute' || nm === 'setAttributeNS' || nm === 'setAttributeNode') && n.arguments.length) {
        const nameArg = nm === 'setAttributeNS' ? n.arguments[1] : n.arguments[0]; const valArg = nm === 'setAttributeNS' ? n.arguments[2] : n.arguments[1]; const an = nameArg ? fold(nameArg, sf) : null;
        if (an !== null && /^(on|srcdoc$)/i.test(an)) add(n, `${nm}(${an})`);
        else if (an !== null && ADDRESS_ATTRS.has(an.toLowerCase()) && valArg && !isLiteralOrSafe(valArg, sf) && !(an.toLowerCase() === 'style' && isStyleSafe(valArg))) add(n, `${nm}(${an}) set from a value (allowed: literal, URL.createObjectURL result, SUPPORT_URL)`);
        else if (an === null && nameArg && nm !== 'setAttributeNode' && !/safe_dom\.ts$/.test(fileName) && !isBuilderKey(nameArg, sf)) add(n, `${nm} with a name that is not a constant (it could be an on* attribute)`);
      }
    }
    if (ts.isFunctionDeclaration(n) && n.name?.text === 'setHTML') { const p = n.parameters[1]; if (!p || !p.type || p.type.getText(sf) !== 'SafeHtml') add(n, 'a function named setHTML whose value parameter is not typed SafeHtml'); }
    if (ts.isJsxAttribute(n) && n.name.getText(sf) === 'dangerouslySetInnerHTML') add(n, 'dangerouslySetInnerHTML');
    ts.forEachChild(n, visit);
  })(sf);
  return out;
}
