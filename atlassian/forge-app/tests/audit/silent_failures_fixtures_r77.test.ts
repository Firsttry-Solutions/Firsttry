/**
 * Fixture suite for audit phase 10 (tools/audit/v3_1/lib/silent_failures.sh) and its semantic AST companion (silent_failure_ast.mjs).
 * It proves, with real fixtures run through the real scripts, that
 *  - every UNSAFE way to discard a failure is detected (empty catch, optional-binding catch, log-only catch, `return undefined|null|[]`, `.catch(()=>{})`, `.then(ok, ()=>undefined)`),
 *  - the ACCEPTED structured forms pass (rethrow, counted failure, `{ ok:false, code }` result, structured `attempt` outcome that the caller checks, named handler),
 *  - the pre-existing text heuristic is unchanged and keeps flagging what it flagged, and its known limitations are characterised, not hidden.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scanSilentFailures } from '../../tools/audit/v3_1/lib/silent_failure_ast.mjs';

const APP = path.resolve(__dirname, '../..');
const DRIVER = path.join(APP, 'tests/support/run_silent_failures_phase.sh');

function phase10(files: Record<string, string>, scope: string[] | null): { rc: number; out: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-sf-fx-'));
  fs.mkdirSync(path.join(dir, 'src/resolvers'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tools/audit/v3_1/allowlists'), { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'src/resolvers', name), text);
  if (scope) fs.writeFileSync(path.join(dir, 'tools/audit/v3_1/allowlists/silent_failure_ast_scope.txt'), scope.map((n) => `src/resolvers/${n}`).join('\n') + '\n');
  const r = spawnSync('bash', [DRIVER, dir, APP], { encoding: 'utf8', timeout: 120_000 });
  return { rc: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
}
const ast = (src: string) => scanSilentFailures(src, 'fx.ts').map((x: any) => x.kind);

const UNSAFE: Record<string, string> = {
  'empty catch with binding': 'async function f(){ try { await kvs.delete(k); } catch (e) { } }',
  'empty catch, optional binding': 'async function f(){ try { await kvs.delete(k); } catch { } }',
  'comment-only catch': 'async function f(){ try { await kvs.delete(k); } catch { /* handled elsewhere */ } }',
  'catch that only logs': 'async function f(){ try { await kvs.delete(k); } catch (e) { console.error("delete failed", e); } }',
  'catch that only logs, optional binding': 'async function f(){ try { await kvs.delete(k); } catch { console.log("failed"); } }',
  'catch returning undefined': 'async function f(){ try { return await kvs.get(k); } catch { return undefined; } }',
  'catch returning null': 'async function f(){ try { return await kvs.get(k); } catch (e) { return null; } }',
  'catch returning empty array': 'async function f(){ try { return await kvs.get(k); } catch (e) { return []; } }',
  'bare return in catch': 'async function f(){ try { await kvs.delete(k); } catch { return; } }',
  'promise .catch(() => {})': 'async function f(){ await kvs.delete(k).catch(() => {}); }',
  'promise .catch(() => undefined)': 'async function f(){ await kvs.delete(k).catch(() => undefined); }',
  'promise .catch(() => null)': 'async function f(){ return kvs.get(k).catch(() => null); }',
  'promise .catch that only logs': 'async function f(){ await kvs.delete(k).catch((e) => { console.error(e); }); }',
  'promise .then(ok, () => undefined)': 'async function f(){ await kvs.delete(k).then((v) => v, () => undefined); }',
  'promise .then(ok, () => {})': 'async function f(){ await kvs.delete(k).then(() => 1, () => {}); }',
};
const ACCEPTED: Record<string, string> = {
  'rethrow': 'async function f(){ try { await kvs.delete(k); } catch (e) { throw e; } }',
  'counted failure (optional binding)': 'async function f(){ let failed = 0; try { await kvs.delete(k); } catch { failed++; } return failed; }',
  'recorded in a ledger': 'async function f(l:any){ try { await kvs.delete(k); } catch (e) { l.record("DELETE"); } }',
  'result object': 'async function f(){ try { await kvs.delete(k); return { ok: true }; } catch (e) { return { ok: false, code: "DELETE" }; } }',
  'boolean result the caller checks': 'async function f(){ try { await kvs.delete(k); return true; } catch { return false; } }',
  'structured attempt outcome, checked': 'async function f(failed:any){ const r = await attempt("DELETE", () => kvs.delete(k)); if (r.ok === false) { failed.record(r.code); } }',
  'promise handler that records': 'async function f(l:any){ await kvs.delete(k).catch((e) => { l.record("DELETE"); }); }',
  'named handler': 'async function f(){ await kvs.delete(k).then(onOk, onFail); }',
};

describe('semantic AST detector: unsafe forms are detected, accepted forms pass', () => {
  for (const [name, src] of Object.entries(UNSAFE)) it(`UNSAFE: ${name}`, () => { expect(ast(src).length, name).toBeGreaterThan(0); });
  for (const [name, src] of Object.entries(ACCEPTED)) it(`ACCEPTED: ${name}`, () => { expect(ast(src), name).toEqual([]); });
  it('comments never count as accounting, and the word catch in a comment is not a finding', () => {
    expect(ast('async function f(){ // try/catch (the platform may refuse it)\n  await x(); }')).toEqual([]);
    expect(ast('async function f(){ try { await x(); } catch { /* failed++ */ } }').length).toBe(1);
  });
});

describe('audit phase 10 (real script, fixture repositories)', () => {
  it('FAILS on each unsafe fixture that is in the AST scope', () => {
    for (const [name, src] of Object.entries(UNSAFE)) {
      const r = phase10({ 'fx.ts': src }, ['fx.ts']);
      expect(r.rc, `${name}\n${r.out.slice(-600)}`).toBe(1);
      expect(r.out, name).toMatch(/SILENT_FAIL/);
    }
  }, 600_000);
  it('PASSES every accepted structured form', () => {
    for (const [name, src] of Object.entries(ACCEPTED)) {
      const r = phase10({ 'fx.ts': src }, ['fx.ts']);
      expect(r.rc, `${name}\n${r.out.slice(-600)}`).toBe(0);
    }
  }, 600_000);
  it('the pre-existing text heuristic is unchanged: a `catch (e)` that logs and returns null is still flagged, with no AST scope at all', () => {
    const r = phase10({ 'legacy.ts': 'export async function f(){ try { await g(); } catch (e) { console.log(e); return null; } }\n' }, null);
    expect(r.rc).toBe(1); expect(r.out).toMatch(/catch_silent_failure|return_null_on_error/);
  });
  it('lineage characterisation: the R76b syntax-tree scan (catch_scan.mjs) already reads CODE, not comments: the word "catch (" in a comment is not a finding (the hotfix5 text-only characterisation does not apply here)', () => {
    const r = phase10({ 'comment.ts': '// each historical key is deleted with a structured outcome, no catch (nothing is swallowed)\nexport async function f(){ let failed = 0; const r = await attempt("X", () => g()); if (r.ok === false) { failed++; } console.log("done", failed); return failed; }\n' }, null);
    expect(r.rc).toBe(0);
    expect(ast(fs.readFileSync(path.join(APP, 'src/resolvers/refreshNow.ts'), 'utf8'))).toEqual([]);   // the AST sees the real code: no discarded failure
  }, 120_000);
  it('OVERLAP (no duplicate engine, additive coverage): the empty / optional-binding / `.catch(() => undefined)` forms are ALREADY caught by the R76b scan alone; what only the AST scan catches is a CONCEALED discard', () => {
    const empty = 'export async function f(){ try { await g(); } catch { } await h().catch(() => undefined); }\n';
    expect(phase10({ 'empty.ts': empty }, null).rc).toBe(1);                                  // R76b catch_scan: already blind-spot free for these
    const concealed = 'export async function f(){ try { await g(); } catch { return { ok: true }; } await h().catch(() => ({ ok: true })); }\n';
    expect(phase10({ 'concealed.ts': concealed }, null).rc).toBe(0);                          // the existing scan passes it ...
    expect(phase10({ 'concealed.ts': concealed }, ['concealed.ts']).rc).toBe(1);              // ... the AST scan in scope fails it
  }, 120_000);
  it('the real storage-critical chain (the scope file of this repository) is clean', () => {
    const scope = fs.readFileSync(path.join(APP, 'tools/audit/v3_1/allowlists/silent_failure_ast_scope.txt'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    // Lineage note: the sites that remain in ft_deleteSnapshots_v1.ts / collectSnapshotCore.ts are held by the RATCHETED baseline (silent_failure_ast_ratchet_r77.test.ts) and prioritised in
    // docs/enterprise/DISCARDED_FAILURE_BACKLOG_R77.md; a file is added to this scope list only once it is clean.
    expect(scope).toEqual(expect.arrayContaining(['src/resolvers/refreshNow.ts', 'src/infra/kvlock.ts', 'src/shared/outcome.ts']));
    for (const f of scope) expect(ast(fs.readFileSync(path.join(APP, f), 'utf8')), f).toEqual([]);
  });
});

/**
 * NEGATIVE CONTROLS (R77 silent-failure controls). Each of these CONCEALS a discarded failure behind something that merely LOOKS like handling: an irrelevant declaration, a false-success
 * result, an unchecked handler, a logging helper, an assignment nobody reads. They must FAIL both the detector and the real phase-10 script. The detector accounts for a failure only
 * through a data-flow sink (throw / a failure-signalling or computed return / state that is READ / a call that receives or records the failure); see the header of silent_failure_ast.mjs.
 */
const CONCEALED: Record<string, string> = {
  // irrelevant declarations
  'irrelevant constant declaration': 'async function f(){ try { await kvs.delete(k); } catch { const _x = 1; } }',
  'unrelated call result never read': 'async function f(){ try { await kvs.delete(k); } catch { const r = foo(); } }',
  'declaration then constant return': 'async function f(){ try { await kvs.delete(k); } catch { const _x = 1; return 5; } }',
  'error copied to a local nobody reads': 'async function f(){ try { await kvs.delete(k); } catch (e) { const unused = e; } }',
  'void of the error': 'async function f(){ try { await kvs.delete(k); } catch (e) { void e; } }',
  'error written to a handler-local object': 'async function f(){ try { await kvs.delete(k); } catch (e) { const o: any = {}; o.err = e; } }',
  // false-success results
  'catch returning { ok: true }': 'async function f(){ try { await kvs.delete(k); return { ok: true }; } catch { return { ok: true }; } }',
  "catch returning { status: 'DELETED' }": "async function f(){ try { await kvs.delete(k); return { status: 'DELETED' }; } catch { return { status: 'DELETED' }; } }",
  'catch returning { success: true } with data': 'async function f(){ try { return await kvs.get(k); } catch (e) { return { success: true, deleted: 0 }; } }',
  'catch returning true': 'async function f(){ try { await kvs.delete(k); return true; } catch { return true; } }',
  'catch returning a non-empty constant string': "async function f(){ try { await kvs.delete(k); return 'done'; } catch { return 'done'; } }",
  'catch returning a non-empty constant number': 'async function f(){ try { await kvs.delete(k); return 1; } catch { return 1; } }',
  'catch returning a constant object': "async function f(){ try { await kvs.delete(k); return { n: 1 }; } catch { return { n: 1 }; } }",
  'promise .catch returning { ok: true }': 'async function f(){ return kvs.delete(k).catch(() => ({ ok: true })); }',
  "promise .then(ok, () => 'DELETED')": "async function f(){ return kvs.delete(k).then(() => 'DELETED', () => 'DELETED'); }",
  // unchecked handlers
  'promise .catch(handler) where handler ignores': 'function handler(e: unknown) { }\nasync function f(){ await kvs.delete(k).catch(handler); }',
  'promise .catch(handler) that only assigns to an unused variable': 'function handler(e: unknown) { const unused = e; }\nasync function f(){ await kvs.delete(k).catch(handler); }',
  'promise .catch(handler) that only logs': 'const handler = (e: unknown) => { console.debug(e); };\nasync function f(){ await kvs.delete(k).catch(handler); }',
  'promise .catch(noop-named handler, imported)': "import { noop } from './util';\nasync function f(){ await kvs.delete(k).catch(noop); }",
  'promise .catch(console.error)': 'async function f(){ await kvs.delete(k).catch(console.error); }',
  'promise .then(ok, e => { const unused = e; })': 'async function f(){ await kvs.delete(k).then((v) => v, (e) => { const unused = e; }); }',
  'promise .then(ok, handler) where handler ignores': 'function handler(e: unknown) { }\nasync function f(){ await kvs.delete(k).then((v) => v, handler); }',
  // calls that do not account
  'console.debug only': 'async function f(){ try { await kvs.delete(k); } catch (e) { console.debug(e); } }',
  'logging helper that discards': 'function logIt(m: unknown) { }\nasync function f(){ try { await kvs.delete(k); } catch (e) { logIt(e); } }',
  'log-named helper that receives the error': 'async function f(){ try { await kvs.delete(k); } catch (e) { await logError(e); } }',
  'same-file helper that only logs': 'function note(e: unknown) { console.log(e); }\nasync function f(){ try { await kvs.delete(k); } catch (e) { note(e); } }',
  'cleanup call that neither receives nor records the failure': 'async function f(){ try { await kvs.delete(k); } catch { await cleanup(); } }',
  'throw only inside an unrelated callback': 'async function f(){ try { await kvs.delete(k); } catch (e) { [1].forEach(() => { throw e; }); } }',
  // assignments / counters / collections never consumed
  'assignment to a variable that is never read': 'async function f(){ let last: unknown; try { await kvs.delete(k); } catch (e) { last = e; } }',
  'assignment read only by a logger': 'async function f(){ let last: unknown; try { await kvs.delete(k); } catch (e) { last = e; } console.log(last); }',
  'counter that nobody reads': 'async function f(){ let failed = 0; try { await kvs.delete(k); } catch { failed++; } }',
  'array pushed to that nobody reads': 'async function f(){ const errs: unknown[] = []; try { await kvs.delete(k); } catch (e) { errs.push(e); } }',
  'catch that rethrows nothing but returns a constant after a dead assignment': 'async function f(){ let last: unknown; try { await kvs.delete(k); } catch (e) { last = e; return 7; } }',
};
const ACCEPTED_MORE: Record<string, string> = {
  'wrapped rethrow': "async function f(){ try { await kvs.delete(k); } catch (e) { throw new Error('delete failed', { cause: e }); } }",
  'failure-named helper': "async function f(){ try { await kvs.delete(k); } catch (e) { return failResult('DELETE', e); } }",
  'status failure string': "async function f(){ try { await kvs.delete(k); return { status: 'DELETED' }; } catch { return { status: 'FAILED' }; } }",
  'typed sentinel string': "async function f(){ try { return JSON.parse(t); } catch { return 'UNREADABLE'; } }",
  'typed sentinel object': "async function f(){ try { return JSON.parse(t); } catch { return { status: 'MALFORMED' }; } }",
  'typed note list': "async function f(){ try { await cache.set(x); return []; } catch { return ['CACHE_WRITE_FAILED']; } }",
  'state that is read later (flag)': 'async function f(){ let failed = false; try { await kvs.delete(k); } catch { failed = true; } return failed ? { ok: false, code: "DELETE" } : { ok: true }; }',
  'collection that is read later': 'async function f(){ const errs: unknown[] = []; try { await kvs.delete(k); } catch (e) { errs.push(e); } return errs.length === 0; }',
  'shorthand return of the caught error': 'async function f(){ try { await kvs.delete(k); } catch (error) { return { error }; } }',
  'error passed to a reporter': 'async function f(r: any){ try { await kvs.delete(k); } catch (e) { r.report(e); } }',
  'same-file recording helper with a failure code': "async function f(){ const codes: string[] = []; const stop = (c: string) => { codes.push(c); }; try { await kvs.delete(k); } catch { stop('DELETE_FAILED'); } return codes; }",
  'process.exit(1)': 'async function f(){ try { await kvs.delete(k); } catch (e) { process.exit(1); } }',
  'promise handler returning a failure result': "async function f(){ return kvs.delete(k).catch(() => ({ ok: false, code: 'DELETE' })); }",
  'promise handler resolving a failure value': "function f(){ return new Promise((resolve) => { p.then((o) => resolve(o), () => { resolve('ERROR'); }); }); }",
  'named same-file handler that records': 'const failed: string[] = [];\nfunction h(e: unknown) { failed.push(String(e)); }\nasync function f(){ await kvs.delete(k).catch(h); return failed.length; }',
  'ledger.record on a parameter, optional binding': 'async function f(l: any){ try { await kvs.delete(k); } catch { l.record("DELETE"); } }',
};

describe('negative controls: concealed discarded failures are detected', () => {
  for (const [name, src] of Object.entries(CONCEALED)) it(`CONCEALED: ${name}`, () => { expect(ast(src).length, name).toBeGreaterThan(0); });
  for (const [name, src] of Object.entries(ACCEPTED_MORE)) it(`ACCEPTED: ${name}`, () => { expect(ast(src), name).toEqual([]); });
  it('the 15 original unsafe forms and 8 accepted forms are all still present (nothing was weakened or dropped)', () => { expect(Object.keys(UNSAFE).length).toBe(15); expect(Object.keys(ACCEPTED).length).toBe(8); });
  it('a catch body mixing a concealment with a real sink is accounted (the sink wins; no false positive)', () => {
    expect(ast('async function f(){ try { await x(); } catch (e) { const _x = 1; throw e; } }')).toEqual([]);
    expect(ast('async function f(){ try { await x(); } catch (e) { console.debug(e); return { ok: false, code: "X" }; } }')).toEqual([]);
  });
  it('the detector reports WHY (used by the backlog): false success vs constant vs empty', () => {
    const why = (s: string) => scanSilentFailures(s, 'fx.ts').map((x: any) => x.why);
    expect(why('async function f(){ try { await x(); } catch { return { ok: true }; } }')).toEqual(['FALSE_SUCCESS_RETURN']);
    expect(why('async function f(){ try { await x(); } catch { return 3; } }')).toEqual(['CONSTANT_RETURN']);
    expect(why('async function f(){ try { await x(); } catch { } }')).toEqual(['EMPTY_HANDLER']);
    expect(why('async function f(){ try { await x(); } catch (e) { console.log(e); } }')).toEqual(['LOG_ONLY']);
    expect(why('async function f(){ try { await x(); } catch (e) { const u = e; } }')).toEqual(['UNREAD_VARIABLE']);
  });
});

describe('negative controls through the REAL audit phase 10 script (fixture repositories)', () => {
  it('FAILS on every concealed fixture, and the failure is the AST scan (the text heuristic alone does not catch them)', () => {
    for (const [name, src] of Object.entries(CONCEALED)) {
      const r = phase10({ 'fx.ts': src }, ['fx.ts']);
      expect(r.rc, `${name}\n${r.out.slice(-500)}`).toBe(1);
      expect(r.out, name).toMatch(/\[SILENT_FAIL\] ast_silent_failure/);
    }
  }, 900_000);
  it('PASSES the additional accepted structured forms', () => {
    for (const [name, src] of Object.entries(ACCEPTED_MORE)) {
      const r = phase10({ 'fx.ts': src }, ['fx.ts']);
      expect(r.rc, `${name}\n${r.out.slice(-500)}`).toBe(0);
    }
  }, 900_000);
  it('a concealed fixture that is NOT in the AST scope is not an AST finding (scope is explicit, not global); the same file in scope fails', () => {
    const src = CONCEALED['catch returning { ok: true }'];
    expect(phase10({ 'out.ts': src }, null).out).not.toMatch(/ast_silent_failure/);
    expect(phase10({ 'out.ts': src }, ['out.ts']).rc).toBe(1);
  }, 120_000);
});
