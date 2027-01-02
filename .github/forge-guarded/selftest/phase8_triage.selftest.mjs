// Self-tests of the Phase 8 warning triage (tools/audit/v3_1/triage/phase8_triage.mjs): the TypeScript reader, the automatic classes, and every way the committed register can disagree with the scan.
// Run: node --test --test-force-exit .github/forge-guarded/selftest/phase8_triage.selftest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const APP = join(root, 'atlassian/forge-app'); const TOOL = join(APP, 'tools/audit/v3_1/triage/phase8_triage.mjs');
const { runTriage, writeRegister, compare } = await import(TOOL);

const FILES = {
  'manifest.yml': 'modules:\n  function:\n    - key: a\n      handler: index.handler\n',
  'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2020', module: 'commonjs', strict: false, noEmit: true, types: [], skipLibCheck: true }, include: ['src/**/*'] }),
  'src/gadget-ui/index.html': '<html><script src="main.js"></script></html>',
  'src/gadget-ui/main.ts': 'export const ui = 1;\n',
  'src/index.ts': [
    "import { helper } from './helper'; import { tenantRef, safeToken } from './shared/safeLog';",
    'declare const storage: any; declare const userText: string; declare const count: number; declare const mode: "a" | "b";',
    'export function handler() {',
    "  console.log('constant');",
    '  console.log("n", count, mode, count > 2);',
    '  console.log(userText);',
    "  console.log(JSON.stringify({ marker: 'X', note: userText }));",
    "  console.log(tenantRef(userText), safeToken(userText));",
    "  storage.get('ft:fixed:key');",
    '  storage.get(`tenant:${userText}`);',
    '  helper();',
    '}',
  ].join('\n') + '\n',
  'src/shared/safeLog.ts': 'export function safeToken(x: unknown, f = "none"): string { return String(x ?? f); }\nexport function tenantRef(x: unknown): string { return String(x); }\nexport function errorFields(x: unknown): { errorClass: string; errorCode: string } { return { errorClass: String(x), errorCode: "E" }; }\n',
  'src/helper.ts': 'declare const hv: string; export function helper() { console.warn("from helper", hv); }\n',
  'src/orphan.ts': 'declare const siteId: string;\nexport function o() { console.log(siteId); }\n',
};
const mkApp = (over = {}) => { const d = mkdtempSync(join(tmpdir(), 'ft-tri-')); for (const [k, v] of Object.entries({ ...FILES, ...over })) { mkdirSync(dirname(join(d, k)), { recursive: true }); writeFileSync(join(d, k), v); } return d; };
// a scanner result with a finding at the first occurrence of `needle` in `path` (end = the matching close parenthesis)
const finding = (app, path, needle, rule = 'ft-console-log-in-production', nth = 0) => {
  const text = readFileSync(join(app, path), 'utf8'); let i = -1; for (let n = 0; n <= nth; n++) i = text.indexOf(needle, i + 1); assert.ok(i >= 0, needle);
  let d = 0, k = text.indexOf('(', i); const s0 = k; for (; k < text.length; k++) { if (text[k] === '(') d++; else if (text[k] === ')' && --d === 0) break; } void s0;
  const lineStart = text.lastIndexOf('\n', i - 1) + 1; const line = text.slice(0, i).split('\n').length;
  const b = (n) => Buffer.byteLength(text.slice(0, n));
  return { check_id: 'x.' + rule, path, start: { line, col: i - lineStart + 1, offset: b(i) }, end: { line, col: 1, offset: b(k + 1) }, extra: { severity: 'WARNING' } };
};
const scan = (app, results, extra = {}) => { const f = join(app, 'scan.json'); writeFileSync(f, JSON.stringify({ results, errors: [], paths: { scanned: [] }, ...extra })); return f; };
const ALL = (app, n3 = 'console.log(userText)', nh = 'console.warn("from helper", hv)') => [
  finding(app, 'src/index.ts', "console.log('constant')"), finding(app, 'src/index.ts', 'console.log("n"'), finding(app, 'src/index.ts', n3),
  finding(app, 'src/index.ts', 'console.log(JSON.stringify'), finding(app, 'src/index.ts', 'console.log(tenantRef'), finding(app, 'src/index.ts', "storage.get('ft:fixed:key')", 'forge-storage-static-key-no-tenant'),
  finding(app, 'src/index.ts', 'storage.get(`tenant', 'forge-storage-static-key-no-tenant'), finding(app, 'src/helper.ts', nh), finding(app, 'src/orphan.ts', 'console.log(siteId)'),
];
const dec = (r) => Object.fromEntries(r.computed.map((x) => [`${x.path}:${x.line}`, x.decision]));

test('automatic classes come from the TypeScript reader: constants, bounded types and product sanitisers are decided; free text, JSON of free text and tenant-named keys stay OPEN; unreachable files are NOT_SHIPPED', () => {
  const app = mkApp(); const r = runTriage(scan(app, ALL(app)), app, join(app, 'reg.json')); const d = dec(r);
  assert.equal(d['src/index.ts:4'], 'NO_DATA_CONSTANT'); assert.equal(d['src/index.ts:5'], 'BOUNDED_BY_TYPE'); assert.equal(d['src/index.ts:6'], 'OPEN'); assert.equal(d['src/index.ts:7'], 'OPEN');
  assert.equal(d['src/index.ts:8'], 'BOUNDED_BY_TYPE'); assert.equal(d['src/index.ts:9'], 'OPEN'); assert.equal(d['src/index.ts:10'], 'OPEN');
  assert.equal(d['src/helper.ts:1'], 'OPEN'); assert.equal(d['src/orphan.ts:2'], 'NOT_SHIPPED');
  const key = r.computed.find((x) => x.line === 10); assert.equal(key.class, 'STORAGE_KEY_NAMES_A_TENANT'); assert.match(key.key, /tenant:/);
  assert.equal(r.computed.find((x) => x.line === 9).key, 'ft:fixed:key');
});
test('a FIELD of a sanitiser call (errorFields(e).errorClass) and a spread of one are decided; a field of a variable holding one, or of any other function, stays OPEN (MUTANT: widening this to any property access makes the last two rows wrong)', () => {
  const app = mkApp({ 'src/index.ts': [
    "import { helper } from './helper'; import { errorFields } from './shared/safeLog';",
    'declare const e: unknown; declare function other(x: unknown): { errorClass: string };',
    'export function handler() {',
    '  console.log("a", errorFields(e).errorClass);',
    '  console.log({ ...errorFields(e), n: 1 });',
    '  const f = errorFields(e); console.log(f.errorClass);',
    '  console.log(other(e).errorClass);',
    '  helper();',
    '}',
  ].join('\n') + '\n' });
  const r = runTriage(scan(app, [finding(app, 'src/index.ts', 'console.log("a"'), finding(app, 'src/index.ts', 'console.log({ ...errorFields'), finding(app, 'src/index.ts', 'console.log(f.errorClass'), finding(app, 'src/index.ts', 'console.log(other(e)')]), app, join(app, 'reg.json'));
  const d = dec(r); assert.equal(d['src/index.ts:4'], 'BOUNDED_BY_TYPE'); assert.equal(d['src/index.ts:5'], 'BOUNDED_BY_TYPE'); assert.equal(d['src/index.ts:6'], 'OPEN'); assert.equal(d['src/index.ts:7'], 'OPEN');
});
// ---- holes in the reader that the independent review found; each test is red on the reader as it was before the repair ----
const holeApp = (body, extra = {}) => mkApp({ 'src/index.ts': [
  "import { helper } from './helper';", "import { safeToken, errorFields } from './shared/safeLog';",
  'declare const req: { payload: any }; declare const u: unknown; declare function useIt(x: unknown): void;', 'export function handler() {', ...body, '  helper();', '}'].join('\n') + '\n', ...extra });
const holeRun = (body, extra) => { const app = holeApp(body, extra); const text = readFileSync(join(app, 'src/index.ts'), 'utf8'); const n = (text.match(/console\.log\(/g) ?? []).length;
  const r = runTriage(scan(app, Array.from({ length: n }, (_, k) => finding(app, 'src/index.ts', 'console.log(', 'ft-console-log-in-production', k))), app, join(app, 'reg.json')); return r.computed.filter((c) => c.path === 'src/index.ts').map((c) => c.decision); };
test('HOLE 1: a variable that is DECLARED with a narrow type but filled from `any` is not bounded (const q: "x" | "y" = req.payload.groupName; const n: number = req.payload.email); filled from a typed source it is', () => {
  const d = holeRun(['  const q: "x" | "y" = req.payload.groupName; console.log(q);', '  const n: number = req.payload.email; console.log(n);', '  const ok: number = 5 + 1; console.log(ok);', '  let late: number; late = req.payload.n; console.log(late);']);
  assert.deepEqual(d, ['OPEN', 'OPEN', 'BOUNDED_BY_TYPE', 'OPEN']);
});
test('HOLE 2: a typed PARAMETER fed with `any` is not bounded; one fed only typed values is; a parameter of a function nobody visibly calls is open', () => {
  const d = holeRun(['  fed(req.payload.count); fedTyped(3);'].concat([]), { 'src/helper.ts': 'declare const hv: any;\nexport function fed(n: number) { console.log(n); }\nexport function fedTyped(n: number) { console.log(n); }\nexport function orphanCall(n: number) { console.log(n); }\nexport function helper() { fed(hv); }\n' });
  void d; // the console.log calls are in helper.ts here
  const app = holeApp(['  fed(req.payload.count); fedTyped(3);'], { 'src/index.ts': ["import { helper, fed, fedTyped } from './helper';", 'declare const req: { payload: any };', 'export function handler() { fed(req.payload.count); fedTyped(3); helper(); }'].join('\n') + '\n', 'src/helper.ts': 'declare const hv: any;\nexport function fed(n: number) { console.log(n); }\nexport function fedTyped(n: number) { console.log(n); }\nexport function orphanCall(n: number) { console.log(n); }\nexport function helper() { fed(hv); }\n' });
  const t = readFileSync(join(app, 'src/helper.ts'), 'utf8'); const r = runTriage(scan(app, [finding(app, 'src/helper.ts', 'console.log(n)', 'ft-console-log-in-production', 0), finding(app, 'src/helper.ts', 'console.log(n)', 'ft-console-log-in-production', 1), finding(app, 'src/helper.ts', 'console.log(n)', 'ft-console-log-in-production', 2)]), app, join(app, 'reg.json')); void t;
  assert.deepEqual(r.computed.map((c) => c.decision), ['OPEN', 'BOUNDED_BY_TYPE', 'OPEN']);
});
test('HOLE 3: a COMPUTED object key is a value ({ [name]: 1 }); a constant key is not', () => {
  const d = holeRun(['  console.log({ [req.payload.name]: 1 });', '  console.log({ ["fixed"]: 1 });']); assert.deepEqual(d, ['OPEN', 'NO_DATA_CONSTANT']);
});
test('HOLE 4: the LEFT side of && can be the logged value (name && 1)', () => {
  const d = holeRun(['  console.log(req.payload.name && 1);', '  console.log(true && 1);']); assert.deepEqual(d, ['OPEN', 'NO_DATA_CONSTANT']);
});
test('HOLE 5: a LOCAL function called safeToken (or one imported from anywhere else) decides nothing; the product module does', () => {
  const d = holeRun(['  console.log(safeToken(req.payload.name));', '  console.log(localOnly(req.payload.name));', '  console.log(errorFields(u).errorClass);'].concat([]), {});
  assert.deepEqual(d, ['BOUNDED_BY_TYPE', 'OPEN', 'BOUNDED_BY_TYPE'].map((x, i) => (i === 1 ? 'OPEN' : x)));
  const local = mkApp({ 'src/index.ts': ["import { helper } from './helper';", 'declare const req: { payload: any };', 'function safeToken(x: unknown): string { return String(x); }', 'export function handler() {', '  console.log(safeToken(req.payload.name));', '  helper();', '}'].join('\n') + '\n' });
  assert.deepEqual(runTriage(scan(local, [finding(local, 'src/index.ts', 'console.log(safeToken')]), local, join(local, 'reg.json')).computed.map((c) => c.decision).slice(0, 1), ['OPEN']);
  const other = mkApp({ 'src/other/safeLog.ts': 'export function safeToken(x: unknown): string { return String(x); }\n', 'src/index.ts': ["import { helper } from './helper';", "import { safeToken } from './other/safeLog';", 'declare const req: { payload: any };', 'export function handler() {', '  console.log(safeToken(req.payload.name));', '  helper();', '}'].join('\n') + '\n' });
  assert.deepEqual(runTriage(scan(other, [finding(other, 'src/index.ts', 'console.log(safeToken')]), other, join(other, 'reg.json')).computed.map((c) => c.decision).slice(0, 1), ['OPEN']);
});
test('HOLE 6: a value of type any or unknown stays OPEN, and only errorClass / errorCode of errorFields count (not other fields, not a stored result)', () => {
  const d = holeRun(['  console.log(req.payload.name);', '  console.log(u);', '  console.log(errorFields(u).errorClass);', '  console.log(errorFields(u).errorCode);', '  console.log(errorFields(u).message);']);
  assert.deepEqual(d, ['OPEN', 'OPEN', 'BOUNDED_BY_TYPE', 'BOUNDED_BY_TYPE', 'OPEN']);
});
test('console.warn / console.error / console.info are findings like console.log (the rule is not about one method) and the row keeps rule, file, line, column and the hash of the whole call', () => {
  const app = mkApp(); const r = runTriage(scan(app, ALL(app)), app, join(app, 'reg.json')); const row = r.computed.find((x) => x.path === 'src/helper.ts');
  assert.equal(row.rule, 'ft-console-log-in-production'); assert.equal(row.line, 1); assert.ok(row.col > 1); assert.match(row.callSha256, /^[0-9a-f]{64}$/);
});
test('with no register every finding is red ("no row"); after --write the register matches (OPEN rows remain, exit code 3), and a reviewed decision with who and what each value can hold turns the shipped OPEN rows green', () => {
  const app = mkApp(); const sj = scan(app, ALL(app)); const reg = join(app, 'reg.json');
  assert.equal(runTriage(sj, app, reg).problems.length, 9);
  const r0 = runTriage(sj, app, reg); writeRegister(r0.computed, { rows: [] }, reg);
  const r1 = runTriage(sj, app, reg); assert.deepEqual(r1.problems, []); assert.ok(r1.open.length >= 4);
  const j = JSON.parse(readFileSync(reg, 'utf8')); const UNIT = 'reviewer named here, read this exact call';
  for (const row of j.rows) if (row.decision === 'OPEN' && row.class !== 'STORAGE_KEY_NAMES_A_TENANT') { row.decision = 'REVIEWED_BY_READING'; row.decidedBy = UNIT; row.evidence = 'the value is a short code from a fixed list of three words; no customer text can reach it (read in source).'; }
  writeFileSync(reg, JSON.stringify(j));
  const r2 = runTriage(sj, app, reg); assert.deepEqual(r2.problems, []); assert.deepEqual(r2.open.map((x) => x.class), ['STORAGE_KEY_NAMES_A_TENANT']);
});
test('a tenant-named storage key can NOT be reviewed away: only a code fix (FIXED_IN_CODE) changes that row', () => {
  const app = mkApp(); const sj = scan(app, ALL(app)); const reg = join(app, 'reg.json'); writeRegister(runTriage(sj, app, reg).computed, { rows: [] }, reg);
  const j = JSON.parse(readFileSync(reg, 'utf8')); const row = j.rows.find((x) => x.class === 'STORAGE_KEY_NAMES_A_TENANT'); row.decision = 'REVIEWED_BY_READING'; row.decidedBy = 'someone reviewed'; row.evidence = 'x'.repeat(60); writeFileSync(reg, JSON.stringify(j));
  assert.match(runTriage(sj, app, reg).problems.join('\n'), /tenant-named key cannot be reviewed away/);
});
test('a reviewed row without who, without evidence, or with a made-up decision word is red', () => {
  const app = mkApp(); const sj = scan(app, ALL(app)); const reg = join(app, 'reg.json'); writeRegister(runTriage(sj, app, reg).computed, { rows: [] }, reg);
  for (const [mut, want] of [[{ decidedBy: '' }, /who read it/], [{ evidence: 'ok' }, /what each value can hold/], [{ decision: 'FINE' }, /REVIEWED_\*/]]) {
    const j = JSON.parse(readFileSync(reg, 'utf8')); const row = j.rows.find((x) => x.class === 'CONSOLE_FREE_VALUES' && x.path === 'src/index.ts'); Object.assign(row, { decision: 'REVIEWED_BY_READING', decidedBy: 'a reviewer', evidence: 'z'.repeat(60) }, mut); writeFileSync(reg, JSON.stringify(j));
    assert.match(runTriage(sj, app, reg).problems.join('\n'), want);
  }
});
test('CHANGED call is red (the row names the hash change); a call that only MOVED (lines added above, same function text) is NOT: the row follows its function', () => {
  const app = mkApp(); const sj = scan(app, ALL(app)); const reg = join(app, 'reg.json'); writeRegister(runTriage(sj, app, reg).computed, { rows: [] }, reg);
  const changed = mkApp({ 'src/index.ts': FILES['src/index.ts'].replace('console.log(userText);', 'console.log(userTxt2);').replace('declare const userText', 'declare const userTxt2: string; declare const userText') });
  const rc = runTriage(scan(changed, ALL(changed, 'console.log(userTxt2)')), changed, reg); assert.match(rc.problems.join('\n'), /src\/index\.ts\|handler\|\d+: the flagged code changed since the row was written/);
  const moved = mkApp({ 'src/index.ts': '// one more line\n// and another\n' + FILES['src/index.ts'] }); const rm = runTriage(scan(moved, ALL(moved)), moved, reg);
  assert.deepEqual(rm.problems, []);
});
test('a REVIEWED row is bound to its function: the call is unchanged but the function around it changed, so the review is dead (an OPEN row and an automatic row are not affected)', () => {
  const app = mkApp(); const sj = scan(app, ALL(app)); const reg = join(app, 'reg.json'); writeRegister(runTriage(sj, app, reg).computed, { rows: [] }, reg);
  const j = JSON.parse(readFileSync(reg, 'utf8')); const row = j.rows.find((x) => x.class === 'CONSOLE_FREE_VALUES' && x.path === 'src/index.ts'); Object.assign(row, { decision: 'REVIEWED_BY_READING', decidedBy: 'a reviewer', evidence: 'r'.repeat(60) }); writeFileSync(reg, JSON.stringify(j));
  assert.deepEqual(runTriage(sj, app, reg).problems, []);
  assert.ok(row.unit === 'handler' && /^[0-9a-f]{64}$/.test(row.unitSha256) && !('line' in row));
  const edited = mkApp({ 'src/index.ts': FILES['src/index.ts'].replace("console.log('constant');", "console.log('constant'); userText = userText + 'x';").replace('declare const userText', 'declare let userText') });
  const re = runTriage(scan(edited, ALL(edited)), edited, reg); assert.match(re.problems.join('\n'), /the function handler changed since this row was reviewed/);
  assert.equal(re.problems.filter((x) => !/handler changed since this row was reviewed/.test(x)).length, 0, re.problems.join('\n'));
});
test('ONE row per call: two rules that flag the same call are one row listing both rules; the command line says how many calls are in the backend, in the page and not shipped', () => {
  const app = mkApp(); const all = ALL(app); const twice = [...all, { ...all[2], check_id: 'x.forge-no-console-log-in-prod' }];
  const sj = scan(app, twice); const reg = join(app, 'reg.json'); const r = runTriage(sj, app, reg);
  assert.equal(r.findings, 10); assert.equal(r.calls, 9); const two = r.computed.find((x) => x.rules.length === 2); assert.deepEqual(two.rules, ['forge-no-console-log-in-prod', 'ft-console-log-in-production']);
  writeRegister(r.computed, { rows: [] }, reg); assert.deepEqual(runTriage(sj, app, reg).problems, []);
  // a register that lists one rule only is red
  const j = JSON.parse(readFileSync(reg, 'utf8')); j.rows.find((x) => x.rules.length === 2).rules = ['ft-console-log-in-production']; writeFileSync(reg, JSON.stringify(j)); assert.match(runTriage(sj, app, reg).problems.join('\n'), /the rules that flag this call changed/);
  writeRegister(r.computed, { rows: [] }, reg); const out = spawnSync('node', [TOOL, sj, app, reg], { encoding: 'utf8' }).stdout; assert.match(out, /triage calls: backend=\d+ page=\d+ not-shipped=1 \(scanner findings=10\)/);
});
test('the unit of a call: named function, method, variable arrow, anonymous callback, top-level statement; calls are numbered inside the unit', () => {
  const src = ["export function a() { console.log(x1); console.log(x2); }", "class K { m() { console.log(x3); } }", "export const f = () => { console.log(x4); };", "[1].forEach(() => { console.log(x5); });", "console.log(x6);", "declare const x1: string, x2: string, x3: string, x4: string, x5: string, x6: string;"].join('\n') + '\n';
  const app = mkApp({ 'src/index.ts': src, 'src/helper.ts': 'export const h = 1;\n' }); const f = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'].map((v) => finding(app, 'src/index.ts', 'console.log(' + v));
  const r = runTriage(scan(app, f), app, join(app, 'reg.json')); const u = r.computed.map((x) => `${x.unit}#${x.ordinal}`);
  assert.deepEqual(u, ['a#0', 'a#1', 'K.m#0', 'f#0', '<anonymous>#0', '<module>#0']);
});
test('BOUNDED rules: only the compile-time type decides, and a type that comes from an assertion proves nothing; method names prove nothing', () => {
  const src = ['declare const userText: string; declare const n: number; declare const when: Date; declare const o: { count(): string; mode: "a" | "b" }; declare const payload: any;',
    'export function h(kind: "a" | "b", p: { k: "x" | "y" }) {',
    '  console.log(kind, p.k, n, n.toFixed(2), when.toISOString(), o.mode);',           // bounded: parameters with literal types, number, Date text, a typed property
    '  console.log(o.count());',                                                         // a method called count that returns text: FREE
    '  const asserted = userText as "a" | "b"; console.log(asserted);',                  // declared by assertion: FREE
    '  console.log(userText as "a" | "b");',                                             // asserted inline: FREE
    '  const { mode } = payload as { mode: "a" | "b" }; console.log(mode);',             // destructured from an assertion: FREE
    '  const fixed = userText as const; console.log(fixed);',                            // not a bounded type: FREE
    '  console.log(userText.length, Math.max(n, 1), [1, 2].includes(n));',               // number, number, boolean: bounded by type
    '  console.log(userText.toFixed(1));',                                               // toFixed on a string is not the number method: FREE (type)
    '}', 'export function caller() { h("a", { k: "x" }); }'].join('\n') + '\n';
  const app = mkApp({ 'src/index.ts': src, 'src/helper.ts': 'export const h2 = 1;\n' });
  const needles = ['console.log(kind', 'console.log(o.count', 'console.log(asserted', 'console.log(userText as', 'console.log(mode', 'console.log(fixed', 'console.log(userText.length', 'console.log(userText.toFixed'];
  const r = runTriage(scan(app, needles.map((n) => finding(app, 'src/index.ts', n))), app, join(app, 'reg.json'));
  assert.deepEqual(r.computed.map((x) => x.decision), ['BOUNDED_BY_TYPE', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'BOUNDED_BY_TYPE', 'OPEN']);
  assert.match(r.computed[2].evidence, /assertion/); assert.match(r.computed[0].evidence, /NOT at run time/);
});
test('a REMOVED finding leaves a dead row, which is red (no stale decisions pile up)', () => {
  const app = mkApp(); const sj = scan(app, ALL(app)); const reg = join(app, 'reg.json'); writeRegister(runTriage(sj, app, reg).computed, { rows: [] }, reg);
  const fewer = ALL(app).slice(1); assert.match(runTriage(scan(app, fewer), app, reg).problems.join('\n'), /a register row with no finding/);
});
test('an AUTOMATIC result that differs from the register is red (the code became constant-only or free-text since the row was written)', () => {
  const app = mkApp(); const sj = scan(app, ALL(app)); const reg = join(app, 'reg.json'); writeRegister(runTriage(sj, app, reg).computed, { rows: [] }, reg);
  const j = JSON.parse(readFileSync(reg, 'utf8')); j.rows.find((x) => x.class === 'CONSOLE_CONSTANT').decision = 'BOUNDED_BY_TYPE'; writeFileSync(reg, JSON.stringify(j));
  assert.match(runTriage(sj, app, reg).problems.join('\n'), /automatic result NO_DATA_CONSTANT differs from the register/);
});
test('scanner errors or skipped rules, an unreadable call, and an unresolved generated import each make the triage red', () => {
  const app = mkApp(); const reg = join(app, 'reg.json'); writeRegister(runTriage(scan(app, ALL(app)), app, reg).computed, { rows: [] }, reg);
  assert.match(runTriage(scan(app, ALL(app), { errors: [{ level: 'warn' }] }), app, reg).problems.join('\n'), /scanner reported 1 error/);
  assert.match(runTriage(scan(app, ALL(app), { skipped_rules: ['x'] }), app, reg).problems.join('\n'), /skipped 1 rule/);
  const bad = ALL(app); bad[2] = { ...bad[2], start: { ...bad[2].start, offset: 3 } }; assert.match(runTriage(scan(app, bad), app, reg).problems.join('\n'), /could not be (read|found)|changed since|unreadable/i);
  const gen = mkApp({ 'src/helper.ts': "import { SHA } from './build/gen';\nexport function helper() { console.warn('from helper', SHA); }\n" });
  const g = runTriage(scan(gen, ALL(gen, undefined, "console.warn('from helper', SHA)")), gen, join(gen, 'reg.json')); assert.match(g.problems.join('\n'), /type information differs from the register.*src\/helper\.ts imports \.\/build\/gen/);
});
test('exit codes of the command line: 1 for a mismatch, 3 when shipped rows are OPEN, 0 when every row is decided; the output is one JSON line per finding', () => {
  const app = mkApp(); const sj = scan(app, ALL(app)); const reg = join(app, 'reg.json'); const out = join(app, 'rows.jsonl');
  const run = (...a) => spawnSync('node', [TOOL, sj, app, reg, ...a], { encoding: 'utf8' });
  assert.equal(run(out).status, 1); assert.equal(run('--write').status, 0);
  const r = run(out); assert.equal(r.status, 3, r.stdout + r.stderr); assert.equal(readFileSync(out, 'utf8').trim().split('\n').length, 9);
  const j = JSON.parse(readFileSync(reg, 'utf8')); for (const row of j.rows) if (row.decision === 'OPEN') { row.decision = row.class === 'STORAGE_KEY_NAMES_A_TENANT' ? 'FIXED_IN_CODE' : 'REVIEWED_BY_READING'; row.decidedBy = 'reviewer named here'; row.evidence = 'e'.repeat(60); } writeFileSync(reg, JSON.stringify(j));
  const z = run(out); assert.equal(z.status, 0, z.stdout + z.stderr);
});
test('MUTANTS of the comparison: ignoring the hash, ignoring dead rows, or accepting a decision with no author each makes a test above red', () => {
  // the comparison is a pure function, so each mutant is applied to a copy of its result logic through the real function with altered input
  const a = { rules: ['r'], path: 'p', unit: 'f', ordinal: 0, unitSha256: 'U', callSha256: 'A', class: 'CONSOLE_FREE_VALUES', decision: 'OPEN' };
  assert.equal(compare([a], { rows: [{ ...a, decision: 'REVIEWED_BY_READING', decidedBy: 'a reviewer', evidence: 'q'.repeat(40) }] }).problems.length, 0);
  assert.equal(compare([a], { rows: [{ ...a, callSha256: 'B', decision: 'REVIEWED_BY_READING', decidedBy: 'a reviewer', evidence: 'q'.repeat(40) }] }).problems.length, 1);
  assert.equal(compare([], { rows: [a] }).problems.length, 1);
  assert.equal(compare([a], { rows: [{ ...a, decision: 'REVIEWED_BY_READING', evidence: 'q'.repeat(40) }] }).problems.length, 1);
});
test('REAL register: every shipped finding has a row; the committed register matches the committed rule files (checked with the real scanner in the phase test)', () => {
  assert.ok(existsSync(join(APP, 'src')), 'the application tree must be present');
  const j = JSON.parse(readFileSync(join(APP, 'tools/audit/v3_1/triage/phase8_register.json'), 'utf8')); assert.ok(j.rows.length > 500);
  for (const r of j.rows) { assert.match(r.callSha256, /^[0-9a-f]{64}$/); assert.ok(r.rules?.length >= 1 && r.path && r.unit && Number.isInteger(r.ordinal) && /^[0-9a-f]{64}$/.test(r.unitSha256) && !('line' in r), JSON.stringify(r)); if (r.decision.startsWith('REVIEWED_')) { assert.ok(r.decidedBy && r.evidence.length >= 30, `${r.path}|${r.unit}|${r.ordinal}`); } }
  assert.equal(new Set(j.rows.map((r) => `${r.path}|${r.unit}|${r.ordinal}`)).size, j.rows.length, 'one row per call: no key twice');
  assert.ok(!j.rows.some((r) => r.decision === 'REVIEWED_BY_NAME_ONLY'));
});
