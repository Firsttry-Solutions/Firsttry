/** Phase 9 runner: red on a missing, extra, skipped, todo or failed case, on a missing memory sample, and when the phase installs or downloads anything. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain module
import { evaluate, TEST_FILE, APP_RSS_MB, limitFor, WORK_SAMPLE_CASES } from '../../tools/audit/v3_1/phase9/run_phase9.mjs';

const APP = join(__dirname, '..', '..');
const cases: string[] = JSON.parse(readFileSync(join(APP, 'tools/audit/v3_1/phase9/cases.json'), 'utf8')).cases;
const mem = (over: string[] = []) => [...cases.flatMap((c) => [{ case: c, point: 'start', rssMb: 150 }, { case: c, point: 'end', rssMb: 160 }]), { case: 'P9-14-memory-does-not-grow', point: 'growth-0.2MB', rssMb: 170 }, { case: 'P9-16-medium-site-memory', point: 'growth-medium-0.7MB', rssMb: 170 }, ...WORK_SAMPLE_CASES.map((c: string) => ({ case: c, point: 'work', rssMb: 165 }))].filter((m) => !over.includes(`${m.case}/${m.point}`));
const report = (mut: (r: any) => void = () => {}) => {
  const r: any = { numTotalTests: cases.length, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, numPassedTests: cases.length, testResults: [{ name: `/x/${TEST_FILE}`, status: 'passed', assertionResults: cases.map((c) => ({ title: c, status: 'passed' })) }] };
  mut(r); return r;
};
describe('phase 9 runner', () => {
  it('green: every case passed, a memory sample for each', () => { expect(evaluate(report(), cases, mem())).toEqual([]); });
  it('the exact number of cases is pinned, and every case id is numbered once', () => { expect(cases.length).toBe(41); expect(new Set(cases).size).toBe(41); expect(new Set(cases.map((c) => c.slice(0, 5))).size).toBe(41); });
  it('a requirement that is not met is listed as open, is not counted, and is not also a counted case', () => {
    const spec = JSON.parse(readFileSync(join(APP, 'tools/audit/v3_1/phase9/cases.json'), 'utf8')); expect(spec.open_cases.length).toBeGreaterThanOrEqual(1);
    for (const o of spec.open_cases) { expect(cases).not.toContain(o.id); expect(o.tracked, 'no finding numbers in the public list').toBeUndefined(); expect(JSON.stringify(o)).not.toMatch(/\b(RISK|REL|DEF|INS)-\d+/); expect(String(o.why).length).toBeGreaterThan(20); }
    expect(readFileSync(join(APP, 'tests/phase9/registered_handlers.test.ts'), 'utf8')).not.toContain("phase9('P9-05");
  });
  it('a missing case is red', () => { const r = report((x) => { x.testResults[0].assertionResults.pop(); x.numTotalTests--; x.numPassedTests--; }); expect(evaluate(r, cases, mem()).join('\n')).toContain('missing case'); });
  it('an extra case is red', () => { const r = report((x) => { x.testResults[0].assertionResults.push({ title: 'P9-99-new', status: 'passed' }); x.numTotalTests++; }); expect(evaluate(r, cases, mem()).join('\n')).toContain('extra case'); });
  it('a skipped, todo or failed case is red', () => {
    for (const st of ['skipped', 'todo', 'pending', 'failed']) { const r = report((x) => { x.testResults[0].assertionResults[2].status = st; }); expect(evaluate(r, cases, mem()).join('\n'), st).toContain(`is ${st}`); }
  });
  it('a failed file or counts above zero are red', () => { expect(evaluate(report((x) => { x.numFailedTests = 1; }), cases, mem()).join('\n')).toContain('numFailedTests'); expect(evaluate(report((x) => { x.testResults[0].status = 'failed'; }), cases, mem()).join('\n')).toContain('file status'); });
  it('another test file is red', () => { expect(evaluate(report((x) => { x.testResults[0].name = '/x/tests/other.test.ts'; }), cases, mem()).join('\n')).toContain('did not execute exactly'); });
  it('a case without a memory sample is red; so is a missing growth measurement and a memory peak above the limit', () => {
    expect(evaluate(report(), cases, mem([`${cases[3]}/end`])).join('\n')).toContain('no memory sample'); expect(evaluate(report(), cases, mem(['P9-14-memory-does-not-grow/growth-0.2MB'])).join('\n')).toContain('growth measurement');
    expect(evaluate(report(), cases, [...mem(), { case: cases[0], point: 'x', rssMb: limitFor(mem()) + 1 }]).join('\n')).toContain('peak resident memory');
  });
  it('the memory limit is 380 MB for the app plus the rig share measured in the run, never the old 1,536 MB, and below the platform ceiling plus the rig', () => {
    expect(APP_RSS_MB).toBe(380); expect(limitFor(mem())).toBe(380 + 150); expect(limitFor(mem())).toBeLessThan(1536);
    expect(evaluate(report(), cases, [...mem(), { case: cases[0], point: 'x', rssMb: 600 }]).join('\n')).toContain('peak resident memory');   // 600 MB was green under the old 1,536 MB limit
  });
  it('no memory sample while the app works (large and medium case), or no growth measurement at medium size, is red', () => {
    for (const c of WORK_SAMPLE_CASES) expect(evaluate(report(), cases, mem().filter((m: any) => !(m.case === c && m.point === 'work'))).join('\n'), c).toContain('while the app works');
    expect(evaluate(report(), cases, mem().filter((m: any) => !/growth-medium/.test(m.point))).join('\n')).toContain('medium size');
  });
  it('the phase installs and downloads nothing, and does not run a copy of an export function', () => {
    const q = readFileSync(join(APP, 'tools/audit/v3_1/lib/quota.sh'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    expect(q).not.toMatch(/npm\s+(--prefix\s+\S+\s+)?(install|i|ci)\b|nock|sinon|curl|wget|simulateExport/); expect(q).toContain('run_phase9.mjs');
    const r = readFileSync(join(APP, 'tools/audit/v3_1/phase9/run_phase9.mjs'), 'utf8'); expect(r).not.toMatch(/npm (install|i|ci)|npx |curl|wget/);
  });
  it('the test file enters through the registered entry points and states its own case list', () => {
    const t = readFileSync(join(APP, 'tests/phase9/registered_handlers.test.ts'), 'utf8');
    expect(t).toContain('makeAcceptance'); expect(t).toContain('ft_startCollectionJob_v1'); expect(t).toContain('ft_exportOpen_v1'); expect(t).toContain('ft_exportPage_v1'); expect(t).toContain('cases.json');
    expect(t).not.toMatch(/\bit\.(skip|todo|only)\b|\bdescribe\.(skip|todo|only)\b|skipIf/);
  });
  it('the verdict is OPEN, never PASS, while a requirement is open; the text says Jira and Forge are simulated and that this is not hosted proof', () => {
    const run = readFileSync(join(APP, 'tools/audit/v3_1/phase9/run_phase9.mjs'), 'utf8'); const quota = readFileSync(join(APP, 'tools/audit/v3_1/lib/quota.sh'), 'utf8');
    expect(run).toMatch(/open \? 'OPEN' : 'PASS \(simulated\)'/); expect(run).toMatch(/SIMULATED/); expect(run).toMatch(/not hosted proof/);
    const flag = quota.indexOf('phase_open "09"'), pass = quota.indexOf('phase_pass "09"');
    expect(flag).toBeGreaterThan(-1); expect(pass).toBeGreaterThan(flag);                        // the OPEN branch returns before any pass
    expect(quota.slice(flag, pass)).toContain('"HOSTED"'); expect(quota.slice(flag, pass)).toContain('"SIMULATED"');   // the phase records the simulated world and hosted 0 as open parts: phase_pass then writes OPEN
     expect(quota.slice(pass)).toMatch(/SIMULATED Jira and Forge \(not hosted proof\)/);
    const spec = JSON.parse(readFileSync(join(APP, 'tools/audit/v3_1/phase9/cases.json'), 'utf8')); expect(spec.open_cases.length).toBeGreaterThanOrEqual(1);   // so today the phase is OPEN
  });
});
