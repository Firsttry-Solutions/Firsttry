#!/usr/bin/env node
/**
 * scan_egress_calls.mjs
 *
 * Offline, best-effort source scanner for network-capable call sites.
 *
 * WHAT THIS IS: a review aid that classifies every call to a network primitive
 * (fetch, axios, request, XMLHttpRequest.open, WebSocket, EventSource,
 * sendBeacon, http(s).request/get) found in runtime sources.
 *
 * WHAT THIS IS NOT: proof of zero egress. It is a lexical scan. It cannot see
 * through code that is generated at runtime, loaded dynamically, or hidden behind
 * a wrapper whose callers pass a literal to a differently named function. The
 * primary egress control is the Forge manifest: an app that declares no
 * permissions.external cannot make requests to non-Atlassian hosts through the
 * Forge platform. This scanner is a complementary, non-exhaustive control.
 *
 * Classes reported (all deterministic: C-locale sorted files, stable ordering):
 *   absolute_literal_calls         call whose first URL argument is an absolute
 *                                  (http, https, ws, wss or protocol-relative)
 *                                  literal, on one line or across lines.
 *                                  These ARE egress and fail the claims check.
 *   unverified_destination_calls   call whose destination is not an inline
 *                                  literal (variable, template with a leading
 *                                  expression, config-derived, wrapper
 *                                  parameter, new URL(), new Request()). A
 *                                  human must review each one; it is not proven
 *                                  safe or unsafe. Entries matching the reviewed
 *                                  allowlist are reported separately.
 *   reviewed_destination_calls     unverified calls that match an entry in the
 *                                  reviewed allowlist (path | needle | reason).
 *   network_primitive_references   imports/requires of network modules, an
 *                                  import of fetch from @forge/api, and aliasing
 *                                  of fetch (const f = fetch) that a call-site
 *                                  scan would otherwise miss.
 *
 * Usage: node scan_egress_calls.mjs <root-dir> [--allowlist <file>] [--tsv]
 *   Scans <root-dir>/src. Prints one JSON document to stdout. Exit 0 always on
 *   a successful scan; exit 2 on usage or I/O error.
 */

import fs from 'node:fs';
import path from 'node:path';

export const SCANNER_VERSION = 'egress-call-scan/1';

const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'build', '__tests__', '.git']);

// Modules whose import implies a network client.
const NETWORK_MODULES = new Set([
  'axios', 'node-fetch', 'cross-fetch', 'isomorphic-fetch', 'got', 'undici', 'superagent',
  'request', 'needle', 'ky', 'ws', 'http', 'https', 'http2', 'net', 'tls', 'dgram',
  'node:http', 'node:https', 'node:http2', 'node:net', 'node:tls', 'node:dgram',
]);

// Primitive call patterns. urlArg is the zero-based argument holding the destination.
const CALL_PATTERNS = [
  { name: 'fetch', re: /(?<![\w$])fetch\s*\(/g, urlArg: 0 },
  { name: 'axios', re: /(?<![\w$])axios(?:\s*\.\s*[a-z]+)?\s*\(/g, urlArg: 0 },
  { name: 'request', re: /(?<![\w$])request\s*\(/g, urlArg: 0 },
  { name: 'http-client', re: /(?<![\w$])(?:https?|http2|net|tls)\s*\.\s*(?:request|get|connect|createConnection)\s*\(/g, urlArg: 0 },
  { name: 'WebSocket', re: /new\s+WebSocket\s*\(/g, urlArg: 0 },
  { name: 'EventSource', re: /new\s+EventSource\s*\(/g, urlArg: 0 },
  { name: 'sendBeacon', re: /(?<![\w$])sendBeacon\s*\(/g, urlArg: 0 },
];

/**
 * Replace comment bodies with spaces (newlines preserved) so line numbers stay
 * valid. String, template and regex-free code is left intact: a URL inside a
 * string must not be mistaken for a comment start (https://).
 */
export function maskComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  let state = 'code'; // code | sq | dq | tpl | line | block
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && d === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      out += c; i += 1; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c; } else { out += ' '; }
      i += 1; continue;
    }
    if (state === 'block') {
      if (c === '*' && d === '/') { state = 'code'; out += '  '; i += 2; continue; }
      out += c === '\n' ? '\n' : ' '; i += 1; continue;
    }
    // inside a string-like state
    if (c === '\\') { out += c + (d ?? ''); i += 2; continue; }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) {
      state = 'code';
    } else if ((state === 'sq' || state === 'dq') && c === '\n') {
      state = 'code'; // unterminated single-line string: recover
    }
    out += c; i += 1;
  }
  return out;
}

/** Return the text of argument `index` of a call whose '(' is at `open`, or null. */
export function extractArgument(text, open, index) {
  let depth = 0;
  let argIdx = 0;
  let start = open + 1;
  let quote = null;
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '(' || c === '[' || c === '{') { depth += 1; continue; }
    if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) {
        return argIdx === index ? text.slice(start, i) : null;
      }
      depth -= 1; continue;
    }
    if (c === ',' && depth === 0) {
      if (argIdx === index) return text.slice(start, i);
      argIdx += 1; start = i + 1;
    }
  }
  return null;
}

const ABSOLUTE_LITERAL = /^(['"`])(?:(?:https?|wss?):\/\/|\/\/[^/\s])/i;
const RELATIVE_LITERAL = /^(['"`])(?!(?:https?|wss?):\/\/|\/\/[^/\s]|\$\{)/i;
const LOCATION_DERIVED = /^(?:window\.|document\.|self\.|globalThis\.)?location\b/;

function lineOf(text, offset) {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (EXCLUDED_DIRS.has(e.name)) continue;
      walk(p, out);
    } else if (e.isFile()) {
      if (!SOURCE_EXT.test(e.name)) continue;
      if (/\.d\.ts$/.test(e.name)) continue;
      if (/\.(?:test|spec)\.[a-z]+$/.test(e.name)) continue;
      out.push(p);
    }
  }
}

export function parseAllowlist(text) {
  const entries = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [file, needle, ...reason] = line.split('|').map((s) => s.trim());
    if (!file || !needle) continue;
    entries.push({ file, needle, reason: reason.join('|') });
  }
  return entries;
}

export function scanSource(relPath, raw) {
  const text = maskComments(raw);
  const absolute = [];
  const unverified = [];
  const references = [];
  const seen = new Set();

  for (const pat of CALL_PATTERNS) {
    pat.re.lastIndex = 0;
    let m;
    while ((m = pat.re.exec(text)) !== null) {
      const open = m.index + m[0].length - 1;
      const before = text.slice(Math.max(0, m.index - 12), m.index);
      if (/function\s*\*?\s*$/.test(before)) continue; // declaration, not a call
      const key = `${pat.name}@${m.index}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const argRaw = extractArgument(text, open, pat.urlArg);
      const line = lineOf(text, m.index);
      if (argRaw === null || argRaw.trim() === '') {
        unverified.push({ file: relPath, line, primitive: pat.name, reason: 'no-literal-first-argument', multiline: false, argument: '' });
        continue;
      }
      const arg = argRaw.trim();
      const multiline = /\n/.test(text.slice(m.index, open + 1 + argRaw.length));
      if (ABSOLUTE_LITERAL.test(arg)) {
        const url = (arg.match(/^['"`]([^'"`\s)]+)/) || [])[1] || '';
        absolute.push({ file: relPath, line, primitive: pat.name, url, multiline });
      } else if (RELATIVE_LITERAL.test(arg) && !/[+]/.test(arg.replace(/^(['"`])[^'"`]*\1/, ''))) {
        // Plain relative literal: same-origin, not egress, not flagged.
      } else {
        const reason = LOCATION_DERIVED.test(arg)
          ? 'location-derived-first-argument'
          : 'non-literal-first-argument';
        unverified.push({ file: relPath, line, primitive: pat.name, reason, multiline, argument: arg.replace(/\s+/g, ' ').slice(0, 80) });
      }
    }
  }

  // XMLHttpRequest: .open(method, url): the destination is argument 1.
  if (/XMLHttpRequest/.test(text)) {
    const xhrLine = lineOf(text, text.indexOf('XMLHttpRequest'));
    references.push({ file: relPath, line: xhrLine, kind: 'xmlhttprequest-usage' });
    const re = /\.open\s*\(/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const open = m.index + m[0].length - 1;
      const argRaw = extractArgument(text, open, 1);
      if (argRaw === null) continue; // not a 2+ argument open(): not an XHR open
      const arg = argRaw.trim();
      const line = lineOf(text, m.index);
      const multiline = /\n/.test(text.slice(m.index, open + 1 + argRaw.length));
      if (ABSOLUTE_LITERAL.test(arg)) {
        absolute.push({ file: relPath, line, primitive: 'XMLHttpRequest.open', url: (arg.match(/^['"`]([^'"`\s)]+)/) || [])[1] || '', multiline });
      } else if (!RELATIVE_LITERAL.test(arg)) {
        unverified.push({ file: relPath, line, primitive: 'XMLHttpRequest.open', reason: 'non-literal-first-argument', multiline, argument: arg.replace(/\s+/g, ' ').slice(0, 80) });
      }
    }
  }

  // Imports/requires of network modules, and fetch imported from @forge/api.
  const importRe = /(?:\bimport\s+(?:[^'"`;]*?\s+from\s+)?|\brequire\s*\(\s*|\bimport\s*\(\s*)(['"])([^'"]+)\1/g;
  let im;
  while ((im = importRe.exec(text)) !== null) {
    const spec = im[2];
    const line = lineOf(text, im.index);
    if (NETWORK_MODULES.has(spec)) {
      references.push({ file: relPath, line, kind: 'network-module-import', module: spec });
    } else if (spec === '@forge/api') {
      const stmt = text.slice(im.index, im.index + im[0].length);
      if (/\{[^}]*\bfetch\b[^}]*\}/.test(stmt)) {
        references.push({ file: relPath, line, kind: 'forge-api-fetch-import', module: spec });
      }
    }
  }

  // Aliasing of fetch that a call-site scan would not see: const f = fetch;
  // globalThis.fetch.bind(...); x['fetch'].
  const aliasRe = /(?:[=,:(?]|\|\||&&|\breturn)\s*(?:(?:globalThis|window|self)\s*\.\s*)?fetch\s*(?=[;,)\]}]|\.\s*(?:bind|call|apply)\b|\s*$)/gm;
  let am;
  while ((am = aliasRe.exec(text)) !== null) {
    references.push({ file: relPath, line: lineOf(text, am.index), kind: 'fetch-alias' });
  }
  const bracketRe = /\[\s*['"`]fetch['"`]\s*\]/g;
  let bm;
  while ((bm = bracketRe.exec(text)) !== null) {
    references.push({ file: relPath, line: lineOf(text, bm.index), kind: 'fetch-computed-member' });
  }

  return { absolute, unverified, references };
}

export function scanTree(root, allowlistEntries = []) {
  const srcDir = path.join(root, 'src');
  const files = [];
  walk(srcDir, files);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const absolute = [];
  const unverified = [];
  const reviewed = [];
  const references = [];

  for (const f of files) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    const raw = fs.readFileSync(f, 'utf8');
    const lines = raw.split(/\r?\n/);
    const r = scanSource(rel, raw);
    absolute.push(...r.absolute);
    references.push(...r.references);
    for (const u of r.unverified) {
      const lineText = lines[u.line - 1] || '';
      const hit = allowlistEntries.find((a) => a.file === u.file && lineText.includes(a.needle));
      if (hit) reviewed.push({ ...u, review: hit.reason || 'reviewed' });
      else unverified.push(u);
    }
  }

  const by = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
  absolute.sort(by); unverified.sort(by); reviewed.sort(by); references.sort(by);
  return {
    scanner: SCANNER_VERSION,
    scope_note: 'Lexical scan of runtime sources under src/. Not proof of zero egress; the Forge manifest external-permission declaration is the primary control.',
    files_scanned: files.length,
    absolute_literal_calls: absolute,
    unverified_destination_calls: unverified,
    reviewed_destination_calls: reviewed,
    network_primitive_references: references,
  };
}

function main(argv) {
  const args = argv.slice(2);
  let root = null;
  let allowlistFile = null;
  let tsv = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allowlist') { allowlistFile = args[++i]; }
    else if (args[i] === '--tsv') { tsv = true; }
    else if (!root) root = args[i];
  }
  if (!root) {
    process.stderr.write('usage: scan_egress_calls.mjs <root-dir> [--allowlist <file>]\n');
    return 2;
  }
  let entries = [];
  if (allowlistFile) {
    try { entries = parseAllowlist(fs.readFileSync(allowlistFile, 'utf8')); }
    catch (e) { process.stderr.write(`cannot read allowlist: ${e.message}\n`); return 2; }
  }
  if (!fs.existsSync(path.join(root, 'src'))) {
    process.stderr.write(`no src/ under ${root}\n`);
    return 2;
  }
  const result = scanTree(path.resolve(root), entries);
  if (tsv) {
    // Line-oriented form for shell consumers: KIND<TAB>detail
    const out = [];
    for (const a of result.absolute_literal_calls) out.push(`ABS\t${a.file}:${a.line}:${a.primitive}\t${a.url}`);
    for (const u of result.unverified_destination_calls) out.push(`UNV\t${u.file}:${u.line}:${u.primitive}:${u.reason}${u.multiline ? ':multiline' : ''}`);
    for (const r of result.reviewed_destination_calls) out.push(`REV\t${r.file}:${r.line}:${r.primitive}:${r.reason}`);
    for (const r of result.network_primitive_references) out.push(`REF\t${r.file}:${r.line}:${r.kind}${r.module ? ':' + r.module : ''}`);
    process.stdout.write(out.join('\n') + (out.length ? '\n' : ''));
    return 0;
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) process.exit(main(process.argv));
