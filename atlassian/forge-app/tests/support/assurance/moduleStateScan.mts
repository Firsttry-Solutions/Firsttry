/**
 * Test utility (Lane 5): static scan for MODULE-LEVEL MUTABLE STATE in TypeScript source text.
 *
 * Why: Forge runs invocations of different installations in the same warm runtime, so a module-level cache, singleton, counter or registry that is
 * written by one invocation can be read by an invocation of another installation (a tenant-isolation hazard; r64 scale architecture 3.3 rejects module
 * memory as a coordination mechanism). New enterprise modules must be pure: state is passed in and returned, never kept at module level.
 *
 * What it flags (top level only, i.e. declarations that start at bracket depth 0):
 *   MODULE_LET_VAR              `let` / `var` declarations
 *   MODULE_MUTABLE_CONTAINER    `const x = new Map()|Set()|WeakMap()|WeakSet()` (empty: it exists to be filled) or `new Array|ArrayBuffer|typed array(...)`; a Map or Set built from constants is a lookup table and is only flagged when it is mutated
 *   MODULE_EMPTY_CONTAINER      `const x = []` / `{}` / `Object.create(...)` (an empty container exists to be filled)
 *   MODULE_STATE_MUTATED        a top-level const that is mutated anywhere in the file (push, set, add, assignment to a member, Object.assign target, ...)
 *   MODULE_CACHE_LIKE_NAME      an unfrozen top-level const named like a cache, memo, registry, pool or singleton
 *   MODULE_TIMER                top-level setInterval / setTimeout
 *   GLOBAL_WRITE                assignment to globalThis, global, window, self or process.env members (anywhere)
 * Frozen tables (`Object.freeze(...)`, `as const`) and non-empty literal constants are allowed. Text inside comments and strings is ignored. `.mts`: never collected as a test.
 */
import { blankCommentsAndStrings } from './resolverEnumeration.mts';

export interface StateFinding { code: string; line: number; detail: string }

const MUTATING_METHODS = '(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear|assign|defineProperty|setPrototypeOf)';

export function scanModuleLevelState(source: string, file = '<memory>'): StateFinding[] {
  const masked = blankCommentsAndStrings(source);
  const maskedLines = masked.split('\n');
  const srcLines = source.split('\n');
  const findings: StateFinding[] = [];
  const topConsts = new Map<string, { line: number; statement: string }>();

  // bracket depth at the start of each line (over the masked text, so brackets in strings and comments do not count)
  const startDepth: number[] = [];
  let depth = 0;
  for (const l of maskedLines) {
    startDepth.push(depth);
    for (const ch of l) { if (ch === '{' || ch === '(' || ch === '[') depth++; else if (ch === '}' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1); }
  }

  const statementAt = (i: number): string => {
    let s = maskedLines[i];
    for (let j = i + 1; j < maskedLines.length && startDepth[j] > 0; j++) s += '\n' + maskedLines[j];
    return s;
  };

  for (let i = 0; i < maskedLines.length; i++) {
    if (startDepth[i] !== 0) continue;
    const line = maskedLines[i];
    const decl = /^\s*(?:export\s+)?(?:declare\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (decl) {
      const [, kind, name] = decl;
      const stmt = statementAt(i);
      if (kind === 'let' || kind === 'var') findings.push({ code: 'MODULE_LET_VAR', line: i + 1, detail: `${file}:${i + 1} top-level ${kind} ${name}` });
      else {
        topConsts.set(name, { line: i + 1, statement: stmt });
        const init = stmt.slice(stmt.indexOf('=') + 1).trim();
        const frozen = /Object\.freeze\s*\(/.test(init) || /\bas\s+const\b/.test(stmt);
        if (/^new\s+(?:Map|Set|WeakMap|WeakSet)\s*(?:<[^()]*>)?\s*\(\s*\)/.test(init) || /^new\s+(?:Array|ArrayBuffer|(?:U?Int|Float|BigU?Int)(?:8|16|32|64)(?:Clamped)?Array)\b/i.test(init)) findings.push({ code: 'MODULE_MUTABLE_CONTAINER', line: i + 1, detail: `${file}:${i + 1} top-level ${name} holds a mutable container` });
        else if (/^(?:\[\s*\]|\{\s*\}|Object\.create\s*\()/.test(init) && !frozen) findings.push({ code: 'MODULE_EMPTY_CONTAINER', line: i + 1, detail: `${file}:${i + 1} top-level ${name} is an empty container` });
        if (/(?:cache|memo|registry|pool|singleton)/i.test(name) && !frozen && /^(?:\[|\{|new\s|Object\.create|Object\.assign)/.test(init)) findings.push({ code: 'MODULE_CACHE_LIKE_NAME', line: i + 1, detail: `${file}:${i + 1} ${name} looks like module-level state and is not frozen` });
      }
    }
    if (/^\s*(?:setInterval|setTimeout)\s*\(/.test(line)) findings.push({ code: 'MODULE_TIMER', line: i + 1, detail: `${file}:${i + 1} top-level timer` });
  }

  for (const [name, info] of topConsts) {
    const n = name.replace(/\$/g, '\\$');
    const patterns = [
      new RegExp(`(?<![\\w$.])${n}\\s*\\.\\s*${MUTATING_METHODS}\\s*\\(`),
      new RegExp(`(?<![\\w$.])${n}\\s*\\[[^\\]\\n]*\\]\\s*(?:=(?!=)|\\+=|-=|\\|\\|=|\\?\\?=)`),
      new RegExp(`(?<![\\w$.])${n}\\s*\\.\\s*[A-Za-z_$][\\w$]*\\s*(?:=(?!=)|\\+=|-=|\\|\\|=|\\?\\?=|\\+\\+|--)`),
      new RegExp(`Object\\s*\\.\\s*(?:assign|defineProperty|setPrototypeOf)\\s*\\(\\s*${n}\\b`),
      new RegExp(`delete\\s+${n}\\s*[.\\[]`),
    ];
    for (let i = 0; i < maskedLines.length; i++) {
      if (patterns.some((p) => p.test(maskedLines[i]))) { findings.push({ code: 'MODULE_STATE_MUTATED', line: i + 1, detail: `${file}:${i + 1} mutates top-level ${name}: ${srcLines[i].trim().slice(0, 80)}` }); break; }
    }
  }

  for (let i = 0; i < maskedLines.length; i++) {
    if (/(?<![\w$.])(?:globalThis|global|window|self)\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]]*\])\s*(?:=(?!=)|\+=|\|\|=|\?\?=)/.test(maskedLines[i]) || /(?<![\w$.])process\s*\.\s*env\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]]*\])\s*(?:=(?!=)|\+=|\|\|=|\?\?=)/.test(maskedLines[i])) {
      findings.push({ code: 'GLOBAL_WRITE', line: i + 1, detail: `${file}:${i + 1} writes to a process-wide object` });
    }
  }
  return findings;
}
