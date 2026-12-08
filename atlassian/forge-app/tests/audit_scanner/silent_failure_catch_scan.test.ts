/** R76: Phase 10 catch scanner (syntax-tree edition). Positive controls: genuinely swallowed failures stay detectable. Negative controls: the two false positives of the old 25-line window
 * heuristic (a read-through cache that preserves the rejection for the caller; a fail-closed permission check) and unrelated `return null` / `return {}` after a propagating handler. */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain ESM tool
import { scanSource } from '../../tools/audit/v3_1/lib/catch_scan.mjs';

const hits = (src: string): number => scanSource('x.ts', src).length;
const APP = path.join(__dirname, '..', '..');

describe('genuine swallowed failures stay detectable (positive controls)', () => {
  it.each([
    ['console-only catch', 'try { a(); } catch (e) { console.error(e); }'],
    ['return null', 'function f(){ try { return a(); } catch (e) { return null; } }'],
    ['return empty array', 'function f(){ try { return a(); } catch (e) { return []; } }'],
    ['return empty object', 'function f(){ try { return a(); } catch (e) { return {}; } }'],
    ['return undefined', 'function f(){ try { return a(); } catch (e) { return undefined; } }'],
    ['.catch block with console only', 'p.catch((e) => { console.log(e); });'],
    ['.catch(() => null)', 'const q = p.catch(() => null);'],
    ['.catch(() => undefined)', 'const q = p.catch(() => undefined);'],
    ['.catch(() => [])', 'const q = p.catch(() => []);'],
    ['swallow followed by innocuous code', 'try { a(); } catch (e) { console.warn("x"); }\nconst z = 1;\n'],
  ])('%s is flagged', (_n, src) => { expect(hits(src)).toBe(1); });
});

describe('propagating or error-carrying handlers are not flagged (negative controls)', () => {
  it.each([
    ['rethrow', 'try { a(); } catch (e) { cleanup(); throw e; }'],
    ['.catch rethrow', 'p.catch((e) => { seen.delete(k); throw e; });'],
    ['error-carrying return', 'function f(){ try { return a(); } catch (e) { return { ok: false, code: "X" }; } }'],
    ['structured error helper', 'try { a(); } catch (e) { emitResolverErrorLog(e); }'],
    ['records the failure into an error variable that is later read (R76b: a never-read variable is catch_inert)', 'let readError; try { a(); } catch (e) { readError = String(e); console.error(e); }\nreport(readError);'],
    ['explicit AUDIT-ALLOW comment with reason', 'try { a(); } catch (e) { // AUDIT-ALLOW: best effort, logged by code\n console.error("x"); }'],
    ['.catch cleanup on a derived promise (rejection still reaches the caller)', 'p.catch(() => seen.delete(key));'],
  ])('%s is not flagged', (_n, src) => { expect(hits(src)).toBe(0); });

  it('window leakage is gone: an unrelated return null / return {} AFTER a propagating or cleanup handler is not attributed to it', () => {
    const readThrough = 'function rt(r){ const seen = new Map();\n  return { get: (key) => { let p = seen.get(key); if (!p) { p = r.get(key); seen.set(key, p); p.catch(() => seen.delete(key)); } return p; } }; }\n'
      + 'async function other(id){\n  const rec = await load(id); if (!rec) return null;\n  const h = pick(); if (h === null) return {};\n  return rec;\n}\n';
    expect(hits(readThrough)).toBe(0);
    const failClosed = 'async function gate(fn, request){ let d; try { d = await fn("X", request); } catch (e) { d = { allow: false, capability: "EXPORT_EVIDENCE", reason: "PERMISSION_CHECK_FAILED" }; }\n  return d; }\n'
      + 'function later(h){ if (h === null) return {};\n  return h; }\n';
    expect(hits(failClosed)).toBe(0);
  });

  it('a genuine swallow is STILL flagged even when unrelated allowed-looking text follows it within 25 lines', () => {
    const src = 'try { a(); } catch (e) { console.error(e); }\n' + 'function g(){ throw new Error("unrelated"); }\n'.repeat(3) + 'const errorCode = 1;\n';
    expect(hits(src)).toBe(1);
  });
});

describe('real tree', () => {
  it('the two previously flagged sites (remediation read-through cache, reporting permission gate) are not findings', () => {
    for (const f of ['src/resolvers/enterprise/modules/remediation.ts', 'src/resolvers/enterprise/modules/reporting.ts']) expect(scanSource(f, fs.readFileSync(path.join(APP, f), 'utf8'))).toEqual([]);
  });
  it('the actor-link write failure is structured and refuses the mutation (R76b: link-first, never a success with a missing link)', () => {
    const f = 'src/resolvers/enterprise/modules/decisions.ts';
    const src = fs.readFileSync(path.join(APP, f), 'utf8');
    expect(scanSource(f, src)).toEqual([]);
    expect(src).toContain('ACTOR_LINK_WRITE_FAILED'); expect(src).not.toContain('attributionLinked');
  });
  it('phase 10 calls the syntax-tree scanner (the text-window heuristic is gone)', () => {
    const sh = fs.readFileSync(path.join(APP, 'tools/audit/v3_1/lib/silent_failures.sh'), 'utf8');
    expect(sh).toContain('catch_scan.mjs'); expect(sh).not.toContain('sed -n "${ln},$((ln+25))p"');
  });
});
