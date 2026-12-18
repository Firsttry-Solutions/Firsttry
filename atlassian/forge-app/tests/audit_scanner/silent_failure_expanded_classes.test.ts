/** R76b: expanded structural controls of the Phase 10 scanner. Each new class has positive controls (flagged), negative controls (propagating / handled forms are not flagged),
 * real-tree mutation tests (every real handler class is mutated into a swallow and the scanner must fail), a real-tree zero-finding gate and the reviewed AUDIT-ALLOW list. */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
// @ts-expect-error plain ESM tool
import { scanSource } from '../../tools/audit/v3_1/lib/catch_scan.mjs';

const APP = path.join(__dirname, '..', '..');
type Hit = [number, string, string];
const scan = (src: string): Hit[] => scanSource('x.ts', src);
const classes = (src: string): string[] => scan(src).map((h) => h[2]);

describe('catch_empty: empty, comment-only and optional-binding catch', () => {
  it.each([
    ['empty catch', 'try { a(); } catch (e) {}'],
    ['empty optional-binding catch', 'try { a(); } catch {}'],
    ['comment-only catch', 'try { a(); } catch (e) { // we do not care\n }'],
    ['block-comment-only optional catch', 'try { a(); } catch { /* skip */ }'],
    ['unused underscore binding', 'try { a(); } catch (_) { }'],
  ])('%s is flagged', (_n, src) => { expect(classes(src)).toEqual(['catch_empty']); });
  it('a strict AUDIT-ALLOW with a specific reason excuses it; a vague or reasonless one does not', () => {
    expect(scan('try { a(); } catch { // AUDIT-ALLOW: cache write is an optimisation, next run recomputes\n }')).toEqual([]);
    expect(scan('try { a(); } catch { /* AUDIT-ALLOW: cache write is an optimisation, next run recomputes */ }')).toEqual([]);
    expect(classes('try { a(); } catch { // AUDIT-ALLOW:\n }')).toEqual(['catch_empty']);
    expect(classes('try { a(); } catch { // AUDIT-ALLOW: x\n }')).toEqual(['catch_empty']);
    expect(classes('try { a(); } catch { // ignore\n }')).toEqual(['catch_empty']);
  });
  it('optional-binding catch with real handling is not flagged', () => {
    expect(scan('try { a(); } catch { throw new Error("x"); }')).toEqual([]);
    expect(scan('function f(){ try { return a(); } catch { return { ok: false, error: "X" }; } }')).toEqual([]);
  });
  it('optional-binding catch that logs or returns null is the legacy class', () => {
    expect(classes('function f(){ try { return a(); } catch { return null; } }')).toEqual(['catch_silent_failure']);
    expect(classes('try { a(); } catch { console.error("x"); }')).toEqual(['catch_silent_failure']);
  });
});

describe('catch_inert: the handler only discards the error', () => {
  it.each([
    ['void e', 'try { a(); } catch (e) { void e; }'],
    ['bare e', 'try { a(); } catch (e) { e; }'],
    ['const _ = e', 'function f(){ try { a(); } catch (e) { const _unused = e; } }'],
    ['assign to a never-read variable', 'function f(){ let last; try { a(); } catch (e) { last = e; } }'],
    ['assign to a never-read error-named variable', 'function f(){ let lastError; try { a(); } catch (e) { lastError = e; } }'],
  ])('%s is flagged', (_n, src) => { expect(classes(src)).toEqual(['catch_inert']); });
  it('assigning to a variable that IS later read, or recording then throwing, is not flagged', () => {
    expect(scan('function f(){ let last; try { a(); } catch (e) { last = e; } if (last) report(last); }')).toEqual([]);
    expect(scan('try { a(); } catch (e) { void e; throw new Error("x"); }')).toEqual([]);
  });
});

describe('catch_indirect_swallow: the only action is a swallowing helper', () => {
  it.each([
    ['swallow-named helper', 'try { a(); } catch (e) { swallow(e); }'],
    ['ignore-named method', 'try { a(); } catch (e) { this.ignoreError(e); }'],
    ['noop helper awaited', 'async function f(){ try { await a(); } catch (e) { await noop(e); } }'],
    ['same-file helper with empty body', 'function h(e){ }\ntry { a(); } catch (e) { h(e); }'],
    ['same-file helper that only logs', 'function h(e){ console.error(e); }\ntry { a(); } catch (e) { h(e); }'],
    ['same-file arrow helper that only logs', 'const h = (e) => { console.warn(e); };\ntry { a(); } catch (e) { h(e); }'],
    ['transitive: helper calls a swallow helper', 'function s(e){ }\nfunction h(e){ s(e); }\ntry { a(); } catch (e) { h(e); }'],
    ['.catch(noop reference)', 'p.catch(noop);'],
    ['.catch(same-file log-only helper)', 'function h(e){ console.log(e); }\np.catch(h);'],
    ['.catch(() => swallow(e))', 'p.catch((e) => swallow(e));'],
  ])('%s is flagged', (_n, src) => { expect(classes(src)).toEqual(['catch_indirect_swallow']); });
  it.each([
    ['helper that rethrows', 'function h(e){ throw e; }\ntry { a(); } catch (e) { h(e); }'],
    ['helper that records to a store', 'function h(e){ store.record(e); }\ntry { a(); } catch (e) { h(e); }'],
    ['helper with an explicit AUDIT-ALLOW and a reason', 'function h(e){ // AUDIT-ALLOW: documented best-effort sink for X\n}\ntry { a(); } catch (e) { h(e); }'],
    ['unknown imported helper with a neutral name', 'try { a(); } catch (e) { recordFailure(e); }'],
  ])('%s is not flagged', (_n, src) => { expect(scan(src)).toEqual([]); });
});

describe('then_error_swallow and promise_catch_empty: promise error handlers', () => {
  it.each([
    ['.then(ok, err) console only', 'p.then(ok, (e) => { console.error(e); });', 'then_error_swallow'],
    ['.then(ok, () => null)', 'p.then(ok, () => null);', 'then_error_swallow'],
    ['.then(ok, () => {})', 'p.then(ok, () => {});', 'then_error_swallow'],
    ['.then(ok, void e)', 'p.then(ok, (e) => { void e; });', 'then_error_swallow'],
    ['.then(ok, noop)', 'p.then(ok, noop);', 'then_error_swallow'],
    ['.catch(() => {})', 'p.catch(() => {});', 'promise_catch_empty'],
    ['.catch(function(){})', 'p.catch(function () { /* nothing */ });', 'promise_catch_empty'],
    ['.catch((e) => void e)', 'p.catch((e) => void e);', 'catch_inert'],
    ['.catch chain tail with console only', 'a().then(f).catch((e) => { console.error(e); });', 'catch_silent_failure'],
  ])('%s is flagged', (_n, src, cls) => { expect(classes(src)).toEqual([cls]); });
  it.each([
    ['.then(ok, err) rethrow', 'p.then(ok, (e) => { cleanup(); throw e; });'],
    ['.then(ok, err) error-carrying return', 'p.then(ok, (e) => ({ ok: false, error: String(e) }));'],
    ['.then(ok, handler) neutral', 'p.then(ok, recordFailure);'],
    ['.catch with AUDIT-ALLOW reason', 'p.catch(() => { /* AUDIT-ALLOW: telemetry beacon, failure is by-design invisible to users */ });'],
  ])('%s is not flagged', (_n, src) => { expect(scan(src)).toEqual([]); });
});

describe('nested handlers: an inner throw / allow / return cannot excuse the outer handler', () => {
  it('catch inside catch: inner swallow is flagged', () => {
    expect(classes('try { a(); } catch (e) { try { b(); } catch (e2) { } throw e; }')).toEqual(['catch_empty']);
  });
  it('outer swallow is flagged although an inner callback throws (the throw does not propagate the outer error)', () => {
    expect(classes('try { a(); } catch (e) { console.error(e); list.forEach((x) => { if (!x) throw new Error("bad"); }); }')).toEqual(['catch_silent_failure']);
  });
  it('outer swallow is flagged although an inner handler carries AUDIT-ALLOW', () => {
    expect(classes('try { a(); } catch (e) { console.error(e); try { b(); } catch (e2) { // AUDIT-ALLOW: inner cleanup only, outer already reported\n } }')).toEqual(['catch_silent_failure']);
  });
  it('handler inside a callback inside try is analysed', () => {
    expect(classes('try { items.map((i) => { try { g(i); } catch (e) { return null; } }); } catch (e) { throw e; }')).toEqual(['catch_silent_failure']);
  });
  it('a handler with an error-carrying return in its own body is still fine while a nested swallow is separately flagged', () => {
    expect(classes('function f(){ try { a(); } catch (e) { try { b(); } catch { } return { ok: false, error: "X" }; } }')).toEqual(['catch_empty']);
  });
});

describe('allsettled_ignored', () => {
  it.each([
    ['awaited and discarded', 'async function f(){ await Promise.allSettled([a(), b()]); }'],
    ['void', 'function f(){ void Promise.allSettled([a(), b()]); }'],
    ['assigned but never read', 'async function f(){ const r = await Promise.allSettled([a()]); return 1; }'],
    ['assigned, read, never inspected for rejection', 'async function f(){ const r = await Promise.allSettled([a()]); return r.length; }'],
  ])('%s is flagged', (_n, src) => { expect(classes(src).filter((c) => c === 'allsettled_ignored')).toEqual(['allsettled_ignored']); });
  it('inspecting the result for rejected / status is not flagged; AUDIT-ALLOW above excuses', () => {
    expect(scan('async function f(){ const r = await Promise.allSettled([a()]); const bad = r.filter((x) => x.status === "rejected"); if (bad.length) throw new Error("x"); }')).toEqual([]);
    expect(scan('async function f(){\n  // AUDIT-ALLOW: independent best-effort cache warmups, no caller-visible result\n  await Promise.allSettled([a()]);\n}')).toEqual([]);
  });
});

describe('fire_and_forget', () => {
  it.each([
    ['void call', 'function f(){ void doThing(); }'],
    ['void method call', 'function f(){ void svc.send(x); }'],
    ['async IIFE without catch', '(async () => { await a(); })();'],
    ['void async IIFE', 'void (async () => { await a(); })();'],
    ['floating .then(f)', 'function f(){ load().then((r) => use(r)); }'],
    ['floating .finally', 'function f(){ load().finally(() => done()); }'],
    ['bare call to same-file async function', 'async function w(){ await a(); }\nfunction f(){ w(); }'],
  ])('%s is flagged', (_n, src) => { expect(classes(src)).toContain('fire_and_forget'); });
  it.each([
    ['void with .catch that rethrows', 'function f(){ void doThing().catch((e) => { report(e); throw e; }); }'],
    ['.then with error handler that records', 'function f(){ load().then(ok, (e) => { recordFailure(e); throw e; }); }'],
    ['async IIFE whose whole body is try/catch', '(async () => { try { await a(); } catch (e) { recordFailure(e); throw e; } })();'],
    ['awaited same-file async call', 'async function w(){ await a(); }\nasync function f(){ await w(); }'],
    ['void of a same-file synchronous function (mark-unused idiom)', 'function s(){ return 1; }\nfunction f(){ void s(); }'],
    ['void console', 'function f(){ void console.log(1); }'],
    ['AUDIT-ALLOW above with reason', 'function f(){\n  // AUDIT-ALLOW: analytics beacon, dropping it is by design and logged by the callee\n  void beacon();\n}'],
  ])('%s is not flagged', (_n, src) => { expect(classes(src)).not.toContain('fire_and_forget'); });
});

/* ---------- real tree ---------- */
const SCAN_DIRS = ['src/export', 'src/exports', 'src/evidence', 'src/governance', 'src/resolvers', 'src/backbone', 'src/milestone1', 'src/access-review'];   // == silent_failures.sh scan_paths
const EXCLUDED = /htmlReport\.ts|browser\.ts|client\.ts/;
const listTs = (dir: string): string[] => {
  const abs = path.join(APP, dir); if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  (function walk(d: string) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (e.name.endsWith('.ts')) out.push(p); } })(abs);
  return out.sort();
};
const treeFiles = SCAN_DIRS.flatMap(listTs).filter((f) => !EXCLUDED.test(f));

describe('real tree', () => {
  it('Phase 10 scan paths contain zero findings of any class (every optional-binding catch included)', () => {
    const found: string[] = [];
    for (const f of treeFiles) for (const [line, , cls] of scanSource(f, fs.readFileSync(f, 'utf8'))) found.push(`${cls} ${path.relative(APP, f)}:${line}`);
    expect(found).toEqual([]);
  });
  it('the bash pre-filter no longer skips optional-binding catch', () => {
    const sh = fs.readFileSync(path.join(APP, 'tools/audit/v3_1/lib/silent_failures.sh'), 'utf8');
    expect(sh).not.toMatch(/'catch\\s\*\\\('/);
    expect(sh).toContain("'\\bcatch\\b|");
  });
  it('the scan path list in this test equals the one in silent_failures.sh', () => {
    const sh = fs.readFileSync(path.join(APP, 'tools/audit/v3_1/lib/silent_failures.sh'), 'utf8');
    const m = [...sh.matchAll(/"\$\{repo_dir\}\/(src\/[\w-]+)"/g)].map((x) => x[1]);
    expect(m).toEqual(SCAN_DIRS);
  });
});

describe('reviewed AUDIT-ALLOW list', () => {
  const reviewed = JSON.parse(fs.readFileSync(path.join(APP, 'tools/audit/v3_1/allowlists/audit_allow_reviewed.json'), 'utf8')) as { entries: { file: string; reason: string }[] };
  const sites: { file: string; reason: string }[] = [];
  for (const f of listTs('src')) {
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      const m = l.match(/AUDIT-ALLOW:\s*(.+?)\s*$/);
      if (m) sites.push({ file: path.relative(APP, f).split(path.sep).join('/'), reason: m[1].replace(/\s*\*\/.*$/, '') });
    }
  }
  const key = (e: { file: string; reason: string }) => `${e.file} :: ${e.reason}`;
  it('every AUDIT-ALLOW site in src/** is listed with the identical reviewed reason (a new unreviewed allow fails)', () => {
    expect(sites.map(key).sort()).toEqual(reviewed.entries.map(key).sort());
  });
  it('every reviewed reason is specific (>= 20 chars) and not a bare "ignore"', () => {
    for (const e of reviewed.entries) { expect(e.reason.length).toBeGreaterThanOrEqual(20); expect(e.reason).not.toMatch(/^(ignore|skip|todo|n\/a)\b/i); }
  });
});

/* ---------- mutation tests: turn each real handler class into a swallow, the scanner must fail ---------- */
type Site = { file: string; start: number; end: number; kind: 'catch' | 'dotcatch' | 'then' | 'await' };
// mutation corpus = the scan paths plus the enterprise infra/domain trees (which hold the real `.then(ok, err)` handlers)
const MUT_FILES = [...new Set([...treeFiles, ...['src/infra/enterprise', 'src/domain/enterprise'].flatMap(listTs)])].filter((f) => !/\.test\.ts$/.test(f));
function realSites(): Site[] {
  const sites: Site[] = [];
  for (const f of MUT_FILES) {
    const src = fs.readFileSync(f, 'utf8');
    if (!/catch|allSettled|await/.test(src)) continue;
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true);
    (function v(n: ts.Node) {
      if (ts.isCatchClause(n)) sites.push({ file: f, start: n.block.getStart(sf), end: n.block.getEnd(), kind: 'catch' });
      else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const nm = n.expression.name.text;
        if (nm === 'catch' && n.arguments.length === 1 && (ts.isArrowFunction(n.arguments[0]) || ts.isFunctionExpression(n.arguments[0]))) sites.push({ file: f, start: n.arguments[0].getStart(sf), end: n.arguments[0].getEnd(), kind: 'dotcatch' });
        if (nm === 'then' && n.arguments.length === 2 && ts.isArrowFunction(n.arguments[1])) sites.push({ file: f, start: n.arguments[1].getStart(sf), end: n.arguments[1].getEnd(), kind: 'then' });
      }
      // awaited chains that already end in an error handler (.catch(h), .then(ok, err)) are not candidates: `void await x.catch(h)` is handled, not fire-and-forget
      if (ts.isExpressionStatement(n) && ts.isAwaitExpression(n.expression) && ts.isCallExpression(n.expression.expression) && ts.isPropertyAccessExpression(n.expression.expression.expression) && !(n.expression.expression.expression.name.text === 'catch' || (n.expression.expression.expression.name.text === 'then' && n.expression.expression.arguments.length >= 2))) sites.push({ file: f, start: n.getStart(sf), end: n.getStart(sf) + 5, kind: 'await' });
      ts.forEachChild(n, v);
    })(sf);
  }
  return sites;
}
const SITES = realSites();
const pick = (kind: Site['kind'], max: number) => { const s = SITES.filter((x) => x.kind === kind); const step = Math.max(1, Math.floor(s.length / max)); return s.filter((_, i) => i % step === 0).slice(0, max); };
const mutate = (s: Site, repl: string) => { const src = fs.readFileSync(s.file, 'utf8'); return src.slice(0, s.start) + repl + src.slice(s.end); };
const lineOfOffset = (src: string, off: number) => src.slice(0, off).split('\n').length;

describe('mutation: every real handler class, turned into a swallow, makes the scanner fail', () => {
  it('the real tree contains each handler class that is mutated (guards against a vacuous test)', () => {
    for (const k of ['catch', 'dotcatch', 'then'] as const) expect(SITES.filter((x) => x.kind === k).length, k).toBeGreaterThan(0);
    expect(SITES.filter((x) => x.kind === 'await').length).toBeGreaterThan(10);
  });
  const catchBodies: [string, string, string][] = [
    ['empty', '{ }', 'catch_empty'],
    ['comment only', '{ /* nothing */ }', 'catch_empty'],
    ['console only', '{ console.error("x"); }', 'catch_silent_failure'],
    ['return null', '{ return null; }', 'catch_silent_failure'],
    ['void e', '{ void 0; }', 'catch_inert'],
    ['indirect swallow helper', '{ swallowError(); }', 'catch_indirect_swallow'],
  ];
  for (const [label, body, cls] of catchBodies) {
    it(`real catch clauses mutated to "${label}" are flagged as ${cls}`, () => {
      const picks = pick('catch', 40); expect(picks.length).toBeGreaterThan(5);
      for (const s of picks) {
        const m = mutate(s, body);
        const hits = scanSource(s.file, m).filter((h: Hit) => h[2] === cls);
        const wantLine = lineOfOffset(m, s.start);
        expect(hits.some((h: Hit) => Math.abs(h[0] - wantLine) <= 1), `${path.relative(APP, s.file)}@${wantLine} ${label}`).toBe(true);
      }
    });
  }
  it('real .catch(fn) handlers mutated to () => {} / () => null / noop are flagged', () => {
    const picks = pick('dotcatch', 20);
    for (const [repl, cls] of [['() => {}', 'promise_catch_empty'], ['() => null', 'catch_silent_failure'], ['noop', 'catch_indirect_swallow']] as const) {
      for (const s of picks) {
        const m = mutate(s, repl);
        expect(scanSource(s.file, m).some((h: Hit) => h[2] === cls && Math.abs(h[0] - lineOfOffset(m, s.start)) <= 1), `${path.relative(APP, s.file)} ${repl}`).toBe(true);
      }
    }
  });
  it('real .then(ok, err) handlers mutated to a swallow are flagged', () => {
    for (const s of pick('then', 10)) { const m = mutate(s, '() => {}'); expect(scanSource(s.file, m).some((h: Hit) => h[2] === 'then_error_swallow')).toBe(true); }
  });
  it('a discarded Promise.allSettled inserted at real await sites is flagged (the real tree has no allSettled yet), an inspected one is not', () => {
    for (const s of pick('await', 12)) {
      const src = fs.readFileSync(s.file, 'utf8');
      const bad = src.slice(0, s.start) + 'await Promise.allSettled([Promise.resolve(1)]); ' + src.slice(s.start);
      expect(scanSource(s.file, bad).some((h: Hit) => h[2] === 'allsettled_ignored'), path.relative(APP, s.file)).toBe(true);
      const good = src.slice(0, s.start) + 'const __r = await Promise.allSettled([Promise.resolve(1)]); if (__r.some((x) => x.status === "rejected")) throw new Error("x"); ' + src.slice(s.start);
      expect(scanSource(s.file, good).some((h: Hit) => h[2] === 'allsettled_ignored'), path.relative(APP, s.file)).toBe(false);
    }
  });
  it('real awaited property calls mutated to `void call()` are flagged as fire_and_forget', () => {
    for (const s of pick('await', 30)) {
      const m = mutate(s, 'void  ');
      expect(scanSource(s.file, m).some((h: Hit) => h[2] === 'fire_and_forget' && Math.abs(h[0] - lineOfOffset(m, s.start)) <= 1), `${path.relative(APP, s.file)}@${lineOfOffset(m, s.start)}`).toBe(true);
    }
  });
  it('mutation proves the nested rule: a real propagating catch with an added console-only inner swallow is flagged', () => {
    for (const s of pick('catch', 15)) {
      const m = mutate(s, '{ try { x(); } catch (inner) { console.error(inner); } throw new Error("kept"); }');
      expect(scanSource(s.file, m).some((h: Hit) => h[2] === 'catch_silent_failure')).toBe(true);
    }
  });
});
