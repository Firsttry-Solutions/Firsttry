#!/usr/bin/env node
// Deterministic, complete egress evidence for the trust-facts gate.
//
// Separates four kinds of evidence (a URL literal is NOT evidence of external communication):
//   1. manifest_egress          declared egress permissions / remotes / web triggers in manifest.yml
//   2. network_call_sites       syntax-tree call sites of network primitives (fetch, requestRemote, XMLHttpRequest, WebSocket,
//                               EventSource, sendBeacon, imports of axios/undici/http/https/net/tls/...) with a target class
//   3. url_literals             every http(s) URL in source with its context (string | comment | json | css | markup)
//   4. errors                   scanner failures; any error makes the scan fail closed (exit 1)
//
// target classes of a call site: "same-origin" (relative, ?query, window.location*), "atlassian-product-api" (route`...` /
// requestJira/requestConfluence), "external-literal" (absolute http(s) URL), "dynamic-unclassified" (cannot be proven local).
// reachable_external_network_calls = external-literal + dynamic-unclassified call sites + manifest egress entries. No allowlist.
//
// Coverage policy (documented, printed in output): scans <app>/src recursively in sorted order; excludes the directories
// node_modules, dist, build, coverage and .git (vendored or generated output), and test files (*.test.*, *.spec.*). Nothing is
// truncated; every finding is computed before any limit is applied. Limits of static analysis are stated in `limitations`.
//
// Usage: node egress_scan.mjs [--app-root DIR] [--json]   exit 0 = scan complete; 1 = scanner error; 2 = input missing.
// FT_EGRESS_SCAN_REVERSE=1 reverses traversal order (determinism tests).

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const argv = process.argv.slice(2);
const argVal = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const APP_ROOT = path.resolve(argVal('--app-root') || path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..'));
const SRC = path.join(APP_ROOT, 'src');
const MANIFEST = path.join(APP_ROOT, 'manifest.yml');

const require = createRequire(import.meta.url); // dependencies resolve from this tool's own app, never from the scanned tree
let ts;
try { ts = require('typescript'); } catch { console.error('egress_scan: typescript is required (devDependency) - run npm ci'); process.exit(2); }
let YAML;
try { YAML = require('yaml'); } catch { console.error('egress_scan: yaml is required (devDependency) - run npm ci'); process.exit(2); }

if (!fs.existsSync(SRC) || !fs.statSync(SRC).isDirectory()) { console.error(`egress_scan: missing source directory ${SRC}`); process.exit(2); }
if (!fs.existsSync(MANIFEST)) { console.error(`egress_scan: missing manifest ${MANIFEST}`); process.exit(2); }

const EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.git']);
const isTest = (f) => /\.(test|spec)\.[cm]?[tj]sx?$/.test(f);
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const OTHER = { '.json': 'json', '.css': 'css', '.html': 'markup', '.md': 'markup' };

const errors = [];
const files = [];
function walk(dir) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { errors.push({ file: path.relative(APP_ROOT, dir), error: `readdir: ${e.message}` }); return; }
  ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!EXCLUDED_DIRS.has(e.name)) walk(p); }
    else if (e.isFile() && !isTest(e.name) && (CODE.test(e.name) || OTHER[path.extname(e.name)])) files.push(p);
  }
}
walk(SRC);
if (process.env.FT_EGRESS_SCAN_REVERSE === '1') files.reverse();

// ---- manifest egress ----
const manifestEgress = [];
try {
  const m = YAML.parse(fs.readFileSync(MANIFEST, 'utf8')) || {};
  const ext = m.permissions && m.permissions.external;
  if (ext && typeof ext === 'object') {
    for (const [kind, v] of Object.entries(ext)) {
      const vals = Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.entries(v).flatMap(([k2, v2]) => (Array.isArray(v2) ? v2.map((x) => `${k2}:${x}`) : [`${k2}:${v2}`])) : [String(v)]);
      for (const x of vals) manifestEgress.push(`permissions.external.${kind}: ${typeof x === 'object' ? JSON.stringify(x) : x}`);
    }
  }
  if (Array.isArray(m.remotes) && m.remotes.length) for (const r of m.remotes) manifestEgress.push(`remotes: ${r && r.key ? r.key : JSON.stringify(r)}`);
  const mods = m.modules || {};
  for (const k of Object.keys(mods).sort()) if (k === 'webtrigger') for (const w of (mods[k] || [])) manifestEgress.push(`modules.webtrigger (externally callable URL): ${w && w.key ? w.key : JSON.stringify(w)}`);
} catch (e) { errors.push({ file: 'manifest.yml', error: `parse: ${e.message}` }); }
manifestEgress.sort();

// ---- source scan ----
const NET_CALLEES = new Set(['fetch', 'requestRemote', 'invokeRemote', 'sendBeacon']);
const NET_NEW = new Set(['XMLHttpRequest', 'WebSocket', 'EventSource']);
const NET_MODULES = new Set(['axios', 'node-fetch', 'undici', 'got', 'superagent', 'request', 'http', 'https', 'http2', 'net', 'tls', 'dgram', 'node:http', 'node:https', 'node:http2', 'node:net', 'node:tls', 'node:dgram']);
const URL_RE = /https?:\/\/[^\s"'`<>)\\]+/g;
const PRODUCT_API = new Set(['requestJira', 'requestConfluence', 'requestBitbucket']);

const callSites = [];
const literals = [];
const rel = (f) => path.relative(APP_ROOT, f).split(path.sep).join('/');
const lineOf = (sf, pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;

function classifyArg(sf, arg) {
  if (!arg) return 'dynamic-unclassified';
  const t = arg.getText(sf);
  if (ts.isTaggedTemplateExpression(arg) && arg.tag.getText(sf) === 'route') return 'atlassian-product-api';
  if (ts.isStringLiteralLike(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
    const v = arg.text;
    if (/^([a-z][a-z0-9+.-]*:)?\/\//i.test(v)) return 'external-literal';
    return 'same-origin';
  }
  if (ts.isTemplateExpression(arg)) {
    const head = arg.head.text;
    if (/^([a-z][a-z0-9+.-]*:)?\/\//i.test(head)) return 'external-literal';
    if (head === '' && ts.isTemplateSpan(arg.templateSpans[0]) && /^(window\.)?location/.test(arg.templateSpans[0].expression.getText(sf))) return 'same-origin';
    if (head.startsWith('/') || head.startsWith('?')) return 'same-origin';
    return 'dynamic-unclassified';
  }
  if (/^(window\.)?location(\.|\b)/.test(t)) return 'same-origin';
  if (ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = arg.left.getText(sf);
    if (/^(window\.)?location(\.|\b)/.test(left)) return 'same-origin';
    if (ts.isStringLiteralLike(arg.left)) return /^https?:\/\//i.test(arg.left.text) ? 'external-literal' : (arg.left.text.startsWith('/') || arg.left.text.startsWith('?') ? 'same-origin' : 'dynamic-unclassified');
  }
  return 'dynamic-unclassified';
}

// Text inside string/template literals can itself contain client-side code (embedded admin pages): scan it for fetch( with a
// textual argument classification.
function classifyTextArg(s) {
  const a = s.trim();
  if (/^["'`]([a-z][a-z0-9+.-]*:)?\/\//i.test(a)) return 'external-literal';
  if (/^(window\.)?location\b/.test(a) || /^["'`][/?]/.test(a)) return 'same-origin';
  return 'dynamic-unclassified';
}

for (const f of files) {
  let text;
  try { text = fs.readFileSync(f, 'utf8'); } catch (e) { errors.push({ file: rel(f), error: `read: ${e.message}` }); continue; }
  const ext = path.extname(f);
  if (!CODE.test(f)) {
    const ctx = OTHER[ext];
    for (const m of text.matchAll(URL_RE)) {
      let c = ctx;
      if (ctx === 'css' || ctx === 'markup') c = ctx;
      literals.push({ file: rel(f), line: text.slice(0, m.index).split('\n').length, url: m[0], context: c });
    }
    continue;
  }
  const kind = ext === '.tsx' ? ts.ScriptKind.TSX : ext === '.jsx' ? ts.ScriptKind.JSX : /\.[cm]?js$/.test(ext) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, kind);
  const diag = sf.parseDiagnostics || [];
  if (diag.length) { errors.push({ file: rel(f), error: `syntax: ${ts.flattenDiagnosticMessageText(diag[0].messageText, '\n')} (line ${lineOf(sf, diag[0].start || 0)})` }); continue; }

  const litRanges = [];
  const visit = (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && NET_MODULES.has(n.moduleSpecifier.text)) {
      callSites.push({ file: rel(f), line: lineOf(sf, n.getStart(sf)), callee: `import ${n.moduleSpecifier.text}`, target: 'dynamic-unclassified' });
    }
    if (ts.isCallExpression(n)) {
      const ce = n.expression;
      const name = ts.isIdentifier(ce) ? ce.text : ts.isPropertyAccessExpression(ce) ? ce.name.text : undefined;
      if (ts.isIdentifier(ce) && ce.text === 'require' && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && NET_MODULES.has(n.arguments[0].text)) {
        callSites.push({ file: rel(f), line: lineOf(sf, n.getStart(sf)), callee: `require ${n.arguments[0].text}`, target: 'dynamic-unclassified' });
      } else if (name && NET_CALLEES.has(name)) {
        callSites.push({ file: rel(f), line: lineOf(sf, n.getStart(sf)), callee: name, target: classifyArg(sf, n.arguments[0]) });
      } else if (name && PRODUCT_API.has(name)) {
        callSites.push({ file: rel(f), line: lineOf(sf, n.getStart(sf)), callee: name, target: 'atlassian-product-api' });
      }
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && NET_NEW.has(n.expression.text)) {
      callSites.push({ file: rel(f), line: lineOf(sf, n.getStart(sf)), callee: `new ${n.expression.text}`, target: classifyArg(sf, n.arguments && n.arguments[0]) });
    }
    if (ts.isStringLiteralLike(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)) {
      const s = n.getStart(sf), e = n.getEnd();
      litRanges.push([s, e]);
      const val = ts.isJsxText(n) ? n.getText(sf) : (n.text !== undefined ? n.text : n.getText(sf));
      for (const m of val.matchAll(URL_RE)) literals.push({ file: rel(f), line: lineOf(sf, s), url: m[0], context: ts.isJsxText(n) ? 'markup' : 'string' });
      for (const m of val.matchAll(/\bfetch\s*\(\s*([^),]*)/g)) callSites.push({ file: rel(f), line: lineOf(sf, s), callee: 'fetch (in embedded script text)', target: classifyTextArg(m[1]) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  // URLs outside any literal are comments or other trivia
  for (const m of text.matchAll(URL_RE)) {
    const p = m.index;
    if (!litRanges.some(([s, e]) => p >= s && p < e)) literals.push({ file: rel(f), line: text.slice(0, p).split('\n').length, url: m[0], context: 'comment' });
  }
}

const cmp = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.callee || a.url || '').localeCompare(b.callee || b.url || ''));
callSites.sort(cmp); literals.sort(cmp);
const byTarget = {};
for (const c of callSites) byTarget[c.target] = (byTarget[c.target] || 0) + 1;
const externalCalls = callSites.filter((c) => c.target === 'external-literal' || c.target === 'dynamic-unclassified');
const out = {
  policy: 'sorted traversal of src/; excludes node_modules, dist, build, coverage, .git and *.test/*.spec files; no truncation; no allowlist',
  files_scanned: files.length,
  manifest_egress: manifestEgress,
  network_call_sites: callSites,
  network_call_site_counts: byTarget,
  url_literals: literals,
  url_literal_count: literals.length,
  reachable_external_network_calls: externalCalls.length + manifestEgress.length,
  errors,
  limitations: [
    'static syntax-tree analysis: calls through aliases, dynamic property access or eval are not resolved',
    'call sites are not proven reachable from a handler; any external-literal/dynamic-unclassified site or manifest egress is counted conservatively',
    'embedded script text inside string literals is scanned for fetch( textually',
  ],
};
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
process.exit(errors.length ? 1 : 0);
