/**
 * The static scanner has ONE pinned version (tools/audit/v3_1/semgrep/VERSION.txt). Every place that installs or checks it reads that file: no second number, no unpinned install.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP = join(__dirname, '..', '..'); const ROOT = join(APP, '..', '..');
const FILES = ['tools/audit/v3_1/lib/sast.sh', 'tools/audit/v3_1/lib/preflight_contract.sh', 'tools/audit/v3_1/run_f100_hostile_audit_v3_1.sh'].map((f) => join(APP, f)).concat(join(ROOT, '.github/workflows/static-scan-selftests.yml'));
const pin = readFileSync(join(APP, 'tools/audit/v3_1/semgrep/VERSION.txt'), 'utf8').trim();

/** problems in one file's text: a literal semgrep version number, or an install that is not pinned */
export function problems(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/semgrep\s*(?:==|=|@|version[^0-9\n]{0,12})\s*['"]?(\d+\.\d+\.\d+)/gi)) out.push('literal version ' + m[1]);
  for (const m of text.matchAll(/(?:pip3?|python3?\s+-m\s+pip)\s+install[^\n]*/g)) if (/semgrep/.test(m[0]) && !/semgrep==\$\(/.test(m[0]) && !/semgrep==\$\{/.test(m[0])) out.push('install not taken from VERSION.txt: ' + m[0].slice(0, 80));
  if (/test "\$\(semgrep --version\)" = "\d/.test(text)) out.push('literal version in the version check');
  return out;
}
describe('one pinned scanner version', () => {
  it('VERSION.txt holds a plain version number', () => { expect(pin).toMatch(/^\d+\.\d+\.\d+$/); });
  for (const f of FILES) it(`no literal version and no unpinned install in ${f.replace(ROOT + '/', '')}`, () => { expect(problems(readFileSync(f, 'utf8'))).toEqual([]); });
  it('the CI workflow installs and checks the version it reads from VERSION.txt', () => {
    const t = readFileSync(join(ROOT, '.github/workflows/static-scan-selftests.yml'), 'utf8');
    expect(t).toContain('semgrep/VERSION.txt'); expect(t.match(/VERSION\.txt/g)!.length).toBeGreaterThanOrEqual(2);
  });
  it('NEGATIVE: the check names a literal version, an unpinned install and a literal check', () => {
    expect(problems('pip3 install semgrep==1.45.0')).toEqual(expect.arrayContaining([expect.stringContaining('literal version 1.45.0')]));
    expect(problems('python3 -m pip install --user semgrep')).toEqual([expect.stringContaining('install not taken from VERSION.txt')]);
    expect(problems('run: test "$(semgrep --version)" = "1.190.0"')).toEqual(expect.arrayContaining([expect.stringContaining('literal version in the version check')]));
    expect(problems('pip install "semgrep==$(cat tools/audit/v3_1/semgrep/VERSION.txt)"')).toEqual([]);
  });
});
