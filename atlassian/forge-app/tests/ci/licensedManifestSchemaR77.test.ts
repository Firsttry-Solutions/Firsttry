/**
 * T4 (R77): the licensed non-production manifest variant (manifest.nonprod-licence.yml) is itself validated against the Forge manifest schema, offline, with no credentials (@forge/manifest `validate(basic)` in a throw-away
 * directory, in a child process because it reads ./manifest.yml from the working directory). `forge lint` (needs login) is run by coordinator and is NOT claimed here. Parity with the free manifest (scopes, modules, entities, only the
 * licensing flag differs) is already pinned by tests/licensing/paidLicensingReadinessR77.test.ts section E and manifest_fingerprint.test.ts; key limits come from the same modules (manifest_key_limits.test.ts), so they are not repeated.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP = join(__dirname, '../..');
const SCRIPT = `const m=require(process.argv[1]+'/node_modules/@forge/manifest');m.validate(true).then(r=>{console.log(JSON.stringify({success:r.success,errors:(r.errors||[]).map(e=>e.reference+': '+String(e.message).slice(0,120)).slice(0,5)}));}).catch(e=>{console.log(JSON.stringify({success:false,errors:['THREW '+String(e&&e.message).slice(0,120)]}));});`;
const validate = (text: string): { success: boolean; errors: string[] } => {
  const d = mkdtempSync(join(tmpdir(), 'ft-mv-')); writeFileSync(join(d, 'manifest.yml'), text);
  return JSON.parse(execFileSync(process.execPath, ['-e', SCRIPT, APP], { cwd: d, encoding: 'utf8' }).trim().split('\n').pop()!);
};

describe('manifest schema, offline', () => {
  it.each(['manifest.yml', 'manifest.nonprod-licence.yml'])('%s passes the Forge manifest schema', (f) => { const r = validate(readFileSync(join(APP, f), 'utf8')); expect(r.errors, JSON.stringify(r)).toEqual([]); expect(r.success).toBe(true); });
  it('the licensed variant really carries licensing.enabled true and the free one does not (the two files are the two builds)', () => {
    expect(readFileSync(join(APP, 'manifest.nonprod-licence.yml'), 'utf8')).toMatch(/^\s{2}licensing:\n\s{4}enabled: true$/m); expect(readFileSync(join(APP, 'manifest.yml'), 'utf8')).not.toMatch(/licensing:/);
  });
  it('negative control: a licensing block of the wrong type is rejected by the same check', () => {
    const bad = readFileSync(join(APP, 'manifest.nonprod-licence.yml'), 'utf8').replace('enabled: true', 'enabled: "yes-please"'); const r = validate(bad); expect(r.success).toBe(false); expect(r.errors.length).toBeGreaterThan(0);
  });
});
