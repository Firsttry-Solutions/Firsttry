/**
 * Runtime builder F / integrated security suite: the groups below are the evidence set for the enterprise security rows of the assurance matrix. Run the whole
 * group with `npx vitest run tests/domain/enterprise/runtimeF`. The accessibility checklist test stays where it is (assuranceDocs.test.ts) and is part of the group.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP = join(__dirname, '..', '..', '..', '..');
const GROUPS: Record<string, string[]> = {
  'authorisation runtime (identity, tenant, administrator, licence, separation, persistence gate)': ['tests/domain/enterprise/runtimeF/adapters.test.ts', 'tests/domain/enterprise/runtimeF/authRuntime.test.ts'],
  'free versus paid enforcement and nothing activated': ['tests/domain/enterprise/runtimeF/freePaidEnforcement.test.ts'],
  'registration and classification gate': ['tests/domain/enterprise/runtimeF/registrationGate.test.ts', 'tests/domain/enterprise/assurance/resolverEnumeration.test.ts'],
  'dependency audit and secret scan tooling': ['tests/domain/enterprise/runtimeF/assuranceTooling.test.ts'],
  'log protection': ['tests/domain/enterprise/runtimeF/logProtection.test.ts'],
  'tenant isolation over the registered surface': ['tests/domain/enterprise/runtimeF/tenantSurface.test.ts', 'tests/domain/enterprise/assurance/tenantIsolation.test.ts'],
  'accessibility checklist structure (checklist only: NOT_MET, no review performed)': ['tests/domain/enterprise/assurance/assuranceDocs.test.ts'],
};
describe('integrated security suite membership', () => {
  for (const [group, files] of Object.entries(GROUPS)) it(`${group}: every member file exists and contains tests`, () => {
    for (const f of files) { expect(existsSync(join(APP, f)), f).toBe(true); expect(readFileSync(join(APP, f), 'utf8')).toMatch(/\bit\(/); }
  });
  it('the accessibility checklist still says no review has been performed', () => {
    expect(readFileSync(join(APP, 'docs/enterprise/ACCESSIBILITY_CHECKLIST.md'), 'utf8')).toMatch(/Not built/);
  });
});
