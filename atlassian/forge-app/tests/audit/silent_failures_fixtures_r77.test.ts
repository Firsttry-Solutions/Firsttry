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
  it('characterisation of the text heuristic (why a text match alone is not evidence): the word "catch (" in a COMMENT followed by a return of an empty value is flagged', () => {
    const r = phase10({ 'comment.ts': '// each historical key is deleted with a structured outcome, no catch (nothing is swallowed)\nexport async function f(){ let failed = 0; const r = await attempt("X", () => g()); if (r.ok === false) { failed++; } console.log("done", failed); return {}; }\n' }, null);
    expect(r.rc).toBe(1);                       // a false positive of the TEXT scan: it matched comment text, not code
    expect(ast(fs.readFileSync(path.join(APP, 'src/resolvers/ft_deleteSnapshots_v1.ts'), 'utf8'))).toEqual([]);   // the AST sees the real code: no discarded failure
  }, 120_000);
  it('the text heuristic is blind to optional-binding catch and to promise handlers (the gap the AST scan closes): same unsafe code passes the text scan alone, fails with the AST scope', () => {
    const unsafe = 'export async function f(){ try { await g(); } catch { } await h().catch(() => undefined); }\n';
    expect(phase10({ 'blind.ts': unsafe }, null).rc).toBe(0);               // blind spot, characterised
    expect(phase10({ 'blind.ts': unsafe }, ['blind.ts']).rc).toBe(1);       // closed by the AST scan
  }, 120_000);
  it('the real storage-critical chain (the scope file of this repository) is clean', () => {
    const scope = fs.readFileSync(path.join(APP, 'tools/audit/v3_1/allowlists/silent_failure_ast_scope.txt'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    expect(scope).toEqual(expect.arrayContaining(['src/resolvers/ft_deleteSnapshots_v1.ts', 'src/resolvers/refreshNow.ts', 'src/status/collectSnapshotCore.ts', 'src/infra/kvlock.ts']));
    for (const f of scope) expect(ast(fs.readFileSync(path.join(APP, f), 'utf8')), f).toEqual([]);
  });
});
