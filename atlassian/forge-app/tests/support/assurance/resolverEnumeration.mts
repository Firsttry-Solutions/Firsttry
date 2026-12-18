/**
 * Test utility (Lane 5): enumerates every `<receiver>.define('<key>', <handler>)` registration in TypeScript source text and checks the result against the
 * explicit classification table. Pure text analysis, no dependency, no execution of the source. `.mts` so the repository's vitest include (`tests/**\/*.ts`)
 * never collects it as a test file.
 *
 * The scanner understands line and block comments, single, double and template string literals (so `define(` inside a comment or a string is ignored),
 * balanced parentheses, brackets and braces, and wrapper chains (`safeResolver('k', adminOnly('k', handler))`). It reports what it cannot classify
 * (dynamic key, unknown receiver, unwrapped handler, unparsable call) as a violation instead of guessing.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { acceptedWrappers, RESOLVER_CLASSIFICATION, RESOLVER_WRAPPERS, type ResolverClassification, type ResolverWrapper } from '../../../src/domain/enterprise/assurance/resolverClassification';

export interface ResolverDefinition {
  file: string;
  receiver: string;
  /** null when the first argument is not a plain string literal. */
  key: string | null;
  /** Wrapper names from the outermost call inwards ([] when the handler is passed unwrapped). */
  wrappers: string[];
  line: number;
}

/** Replaces comment text with spaces (keeping newlines and offsets) and leaves string contents intact. */
export function blankComments(src: string): string { return blank(src, false); }
/** Like blankComments, and string contents are blanked too (quotes kept): used to LOCATE code without matching text inside strings. */
export function blankCommentsAndStrings(src: string): string { return blank(src, true); }

function blank(src: string, maskStrings: boolean): string {
  const out: string[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') { out.push(' '); i++; } continue; }
    if (c === '/' && d === '*') {
      out.push(' ', ' '); i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out.push(src[i] === '\n' ? '\n' : ' '); i++; }
      if (i < n) { out.push(' ', ' '); i += 2; }
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      const q = c; out.push(c); i++;
      while (i < n) {
        const e = src[i];
        const shown = (ch: string): string => (maskStrings && ch !== q && ch !== '\n' ? ' ' : ch);
        out.push(shown(e)); i++;
        if (e === '\\' && i < n) { out.push(shown(src[i])); i++; continue; }
        if (e === q) break;
      }
      continue;
    }
    out.push(c); i++;
  }
  return out.join('');
}

const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length;

/** Index just after the string literal that starts at `i` (which must be a quote), or -1. */
function skipString(t: string, i: number): number {
  const q = t[i];
  let j = i + 1;
  while (j < t.length) {
    if (t[j] === '\\') { j += 2; continue; }
    if (t[j] === q) return j + 1;
    j++;
  }
  return -1;
}

/** Splits the argument list of the call whose `(` is at `open`; returns [args as [start,end) ranges, index of the closing paren] or null. */
function splitArgs(t: string, open: number): { args: Array<[number, number]>; close: number } | null {
  const args: Array<[number, number]> = [];
  let depth = 0;
  let start = open + 1;
  let i = open;
  while (i < t.length) {
    const c = t[i];
    if (c === '\'' || c === '"' || c === '`') { const e = skipString(t, i); if (e < 0) return null; i = e; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) { if (t.slice(start, i).trim() !== '') args.push([start, i]); return { args, close: i }; }
    } else if (c === ',' && depth === 1) { args.push([start, i]); start = i + 1; }
    i++;
  }
  return null;
}

const HEAD_CALL = /^\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/;

/** Wrapper chain of a handler expression: the callee names of the leading call and, recursively, of that call's last argument. */
function wrapperChain(t: string, start: number, end: number): string[] {
  const text = t.slice(start, end);
  const m = HEAD_CALL.exec(text);
  if (!m) return [];
  const callee = m[1];
  if (callee === 'async' || callee === 'function') return [];
  const open = start + m[0].length - 1;
  const sp = splitArgs(t, open);
  if (!sp || sp.args.length === 0) return [callee];
  const last = sp.args[sp.args.length - 1];
  return [callee, ...wrapperChain(t, last[0], last[1])];
}

const DEFINE_CALL = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*define\s*\(/g;

export function extractResolverDefinitions(source: string, file = '<memory>'): ResolverDefinition[] {
  const t = blankComments(source);
  const masked = blankCommentsAndStrings(source);
  const defs: ResolverDefinition[] = [];
  DEFINE_CALL.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DEFINE_CALL.exec(masked)) !== null) {
    const open = m.index + m[0].length - 1;
    const line = lineOf(t, m.index);
    const sp = splitArgs(t, open);
    if (!sp || sp.args.length < 1) { defs.push({ file, receiver: m[1], key: null, wrappers: [], line }); continue; }
    const [ks, ke] = sp.args[0];
    const keyText = t.slice(ks, ke).trim();
    const lit = /^(['"])([^'"\\\n]*)\1$/.exec(keyText);
    const key = lit ? lit[2] : null;
    const wrappers = sp.args.length >= 2 ? wrapperChain(t, sp.args[1][0], sp.args[1][1]) : [];
    defs.push({ file, receiver: m[1], key, wrappers, line });
  }
  return defs;
}

const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'gadget-ui', '__mocks__']);
/** Production TypeScript sources under `root` (tests, declaration files, build output and the gadget UI excluded). */
export function listSourceFiles(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { if (!SKIP_DIRS.has(name)) out.push(...listSourceFiles(root, p)); continue; }
    if (/\.(ts|tsx|mts)$/.test(name) && !/\.d\.ts$/.test(name) && !/\.(test|spec)\./.test(name)) out.push(p);
  }
  return out.sort();
}

export interface EnumerationResult { definitions: ResolverDefinition[]; resolverFiles: string[] }
/** Every definition in every source file that contains a `.define(` call or constructs a Resolver. */
export function enumerateResolverRegistrations(appRoot: string): EnumerationResult {
  const definitions: ResolverDefinition[] = [];
  const resolverFiles: string[] = [];
  for (const f of listSourceFiles(join(appRoot, 'src'))) {
    const text = readFileSync(f, 'utf8');
    const rel = relative(appRoot, f).split('\\').join('/');
    const code = blankCommentsAndStrings(text);
    if (/new\s+Resolver\s*\(/.test(code)) resolverFiles.push(rel);
    if (/\.\s*define\s*\(/.test(code) && /@forge\/resolver|new\s+Resolver\s*\(/.test(blankComments(text))) definitions.push(...extractResolverDefinitions(text, rel));
  }
  return { definitions, resolverFiles };
}

export interface Violation { code: string; key: string | null; detail: string }

export interface CheckOptions { table?: readonly ResolverClassification[]; allowedResolverFiles?: readonly string[]; resolverFiles?: readonly string[]; expectedReceiver?: string }

/** Pure comparison of the enumerated registrations with the classification table. An empty list is a pass. */
export function checkRegistrations(defs: readonly ResolverDefinition[], opts: CheckOptions = {}): Violation[] {
  const table = opts.table ?? RESOLVER_CLASSIFICATION;
  const receiver = opts.expectedReceiver ?? 'resolver';
  const v: Violation[] = [];
  const byKey = new Map<string, ResolverClassification>();
  for (const r of table) {
    if (byKey.has(r.key)) v.push({ code: 'TABLE_DUPLICATE_ROW', key: r.key, detail: 'the classification table lists this key twice' });
    byKey.set(r.key, r);
  }
  if (opts.resolverFiles && opts.allowedResolverFiles) {
    for (const f of opts.resolverFiles) if (!opts.allowedResolverFiles.includes(f)) v.push({ code: 'UNREGISTERED_RESOLVER_FILE', key: null, detail: `${f} constructs a Resolver but is not a known registration file` });
  }
  const seen = new Set<string>();
  for (const d of defs) {
    if (d.key === null) { v.push({ code: 'DYNAMIC_OR_UNPARSABLE_KEY', key: null, detail: `${d.file}:${d.line} define() key is not a plain string literal` }); continue; }
    if (d.receiver !== receiver) v.push({ code: 'UNEXPECTED_RECEIVER', key: d.key, detail: `${d.file}:${d.line} registered on '${d.receiver}', expected '${receiver}'` });
    if (seen.has(d.key)) v.push({ code: 'DUPLICATE_DEFINITION', key: d.key, detail: `${d.file}:${d.line} key defined more than once` });
    seen.add(d.key);
    const row = byKey.get(d.key);
    if (!row) { v.push({ code: 'KEY_NOT_CLASSIFIED', key: d.key, detail: `${d.file}:${d.line} key is not in RESOLVER_CLASSIFICATION` }); continue; }
    const w = d.wrappers[0] as ResolverWrapper | undefined;
    if (!w) { v.push({ code: 'UNWRAPPED_HANDLER', key: d.key, detail: `${d.file}:${d.line} handler is not wrapped by ${RESOLVER_WRAPPERS.join(' | ')}` }); continue; }
    if (!RESOLVER_WRAPPERS.includes(w)) { v.push({ code: 'UNKNOWN_WRAPPER', key: d.key, detail: `${d.file}:${d.line} wrapper '${w}' is not a registered wrapper` }); continue; }
    const accepted = acceptedWrappers(row);
    // An inner admin wrapper (safeResolver('k', adminOnly(...))) counts as the strongest wrapper in the chain.
    const effective = d.wrappers.includes('licensedAdminOnly') ? 'licensedAdminOnly' : d.wrappers.includes('adminOnly') ? 'adminOnly' : w;
    if (!accepted.includes(effective as ResolverWrapper)) v.push({ code: 'WRAPPER_CLASSIFICATION_MISMATCH', key: d.key, detail: `${d.file}:${d.line} uses ${effective}; ${row.classification} accepts ${accepted.join(' or ')}` });
  }
  for (const r of table) if (!seen.has(r.key)) v.push({ code: 'TABLE_ROW_WITHOUT_DEFINITION', key: r.key, detail: 'the classification table lists a key that no resolver.define registers' });
  return v;
}

/** Counts by effective wrapper in source, for reports. */
export function summarize(defs: readonly ResolverDefinition[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of defs) {
    const e = d.wrappers.includes('licensedAdminOnly') ? 'licensedAdminOnly' : d.wrappers.includes('adminOnly') ? 'adminOnly' : (d.wrappers[0] ?? 'unwrapped');
    out[e] = (out[e] ?? 0) + 1;
  }
  return out;
}
