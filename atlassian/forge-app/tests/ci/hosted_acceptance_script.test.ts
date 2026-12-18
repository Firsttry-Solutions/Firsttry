/** R68: the owner-side hosted acceptance script (no network, no credentials): template is NOT_RUN, thresholds fail closed, secrets and e-mails are refused, a complete recording verifies. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
// @ts-expect-error plain ESM tool
import { AREAS, template, verifyEvidence, stepsText } from '../../tools/hosted_acceptance.mjs';

const good: Record<string, Record<string, unknown>> = {
  collection_full: { committed: true, calls: 4, longestCallSeconds: 12, jiraPointsUsed: 900, saw429: false, coverageStates: 'projects COMPLETE; roles PARTIAL' }, app_identity: { permissionSchemesAsApp: 'REFUSED', httpStatus: 403 },
  app_identity_deep: { mappingAsApp: 'REFUSED', rolesAsApp: 'REFUSED', roleByIdAsApp: 'REFUSED', httpStatusOnRefusal: 403 },
  inventory_fields: { expansionsReturned: true, pageSizeLimit: 50, pointsPerPage: 1, resumedAfterInterruption: true, complete: true, longestCallSeconds: 9 }, catalogues: { groupBulkPageSize: 50, groupIdPresent: true, issueTypeShapeOk: true, pointsPerCall: 2 },
  queue_scheduler: { pumpSeconds: 20, consumerSeconds: 60, duplicateDeliveries: 0, recoveredAfterInterruption: true, driftRecords: 2 }, export_pack: { fileBytes: 90000, seconds: 8, verifierOk: true, tamperFails: true },
  inventory_file: { fileBytes: 300000, fileUnderLimit: true, verifyOk: true, compareReviewedByPerson: true }, first_run: { steps: 6, secondsToFirstResult: 240, errorsMet: 'none' },
  sharing_inventory: { sharePermissionsReturned: true, pageSizeLimit: 50, countsMatchJira: true, nonAdminSeesFewer: true, longestCallSeconds: 6 }, project_review: { schemeMatchesJira: true, accessMatchesJira: true, keyboardOnlyOk: true },
  role_direct_read: { everyRoleIdReturned: true, missingRoleStatus: 404, pointsPerRoleRead: 7 }, wrap_up_quota: { observedPointsPerHour: 65000, saw429: false, totalHours: 20, partialRunSaved: false, tierKnown: 'default shared pool' }, support_details: { fileBytes: 900, containsPersonalData: false },
  accessibility: { keyboardOnlyOk: true, screenReaderOk: true, defectsFound: 0 }, deletion: { keysLeft: 0, secretLeft: false }, security: { nonAdminRefusedAll: true, crossSiteRefused: true },
};
const header = { sha: 'a'.repeat(40), site: 'staging-synthetic-1', date: '2026-12-08', operator: 'owner' };
describe('hosted acceptance script', () => {
  it('has one area per readiness row with steps and fields, and the template is entirely NOT_RUN', () => {
    expect(AREAS.length).toBe(17); for (const a of AREAS) { expect(a.steps.length).toBeGreaterThan(0); expect(Object.keys(a.fields).length).toBeGreaterThan(0); }
    const r = verifyEvidence(template()); expect(r.summary).toEqual({ VERIFIED: 0, INCOMPLETE: 0, NOT_RUN: 17, FAILED: 0 }); expect(r.ok).toBe(true); expect(stepsText()).toMatch(/1\. Admin FULL collection/);
  });
  it('a complete recording verifies; a value over a threshold, a missing field or a wrong type fails closed; an invalid header fails once anything ran', () => {
    const ok = verifyEvidence({ header, areas: good }); expect(ok.summary.VERIFIED).toBe(17); expect(ok.ok).toBe(true);
    expect(verifyEvidence({ header, areas: { ...good, collection_full: { ...good.collection_full, longestCallSeconds: 40 } } }).areas[0]).toMatchObject({ status: 'FAILED' });
    expect(verifyEvidence({ header, areas: { ...good, export_pack: { ...good.export_pack, tamperFails: false } } }).ok).toBe(false);
    expect(verifyEvidence({ header, areas: { ...good, deletion: { keysLeft: 3, secretLeft: false } } }).areas.find((a: any) => a.id === 'deletion')).toMatchObject({ status: 'FAILED' });
    expect(verifyEvidence({ header, areas: { ...good, security: { nonAdminRefusedAll: true, crossSiteRefused: null } } }).areas.find((a: any) => a.id === 'security')).toMatchObject({ status: 'INCOMPLETE' });
    expect(verifyEvidence({ header, areas: { ...good, security: { nonAdminRefusedAll: 'yes', crossSiteRefused: true } } }).areas.find((a: any) => a.id === 'security')).toMatchObject({ status: 'FAILED' });
    expect(verifyEvidence({ header: { ...header, sha: 'abc' }, areas: good }).ok).toBe(false);
  });
  it('refuses a file that contains a secret-looking value or an e-mail address, and the script has no network or credential access', () => {
    for (const leak of ['Bearer abcdefghijklmnop', 'api_key=xyz', 'me@example.com', 'A'.repeat(48)]) expect(verifyEvidence({ header: { ...header, operator: leak }, areas: good })).toMatchObject({ refused: true });
    const src = readFileSync(join(__dirname, '../../tools/hosted_acceptance.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/\bfetch\(|https?:\/\/|node:https?|node:net|process\.env|child_process/);
  });
  it('the command line works end to end: template then verify exits 0 with everything NOT_RUN; a secret exits 3', () => {
    const run = (...a: string[]) => spawnSync('node', [join(__dirname, '../../tools/hosted_acceptance.mjs'), ...a], { encoding: 'utf8' });
    const t = run('template'); expect(t.status).toBe(0); const f = join(process.env.TMPDIR ?? '/tmp', `ft-ev-${process.pid}.json`); require('node:fs').writeFileSync(f, t.stdout);
    const v = run('verify', f); expect(v.status).toBe(0); expect(v.stdout).toMatch(/NOT_RUN\s+Admin FULL collection/);
    require('node:fs').writeFileSync(f, JSON.stringify({ header: { ...header, operator: 'x@y.com' }, areas: good })); expect(run('verify', f).status).toBe(3);
    expect(run('steps').stdout).toMatch(/write down:/); expect(run('bogus').status).toBe(2);
  });
});
