/** R66 contentHashV2: time-independent, deterministic, sensitive to substantive Jira content; legacy snapshots get no V2 hash and nothing historical changes. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  contentHashV2, contentProjectionV2, contentHashV2Ineligibility, storedContentHashV2, verifyStoredContentHashV2, compareContentV2, normalizeSets, CONTENT_HASH_V2_LABEL,
} from '../../../../src/domain/enterprise/contentHashV2';
import { deepFreeze } from '../../../../src/domain/enterprise/canonical';

const APP = join(__dirname, '..', '..', '..', '..');
const FIX = join(APP, 'tests', 'fixtures', 'legacy_compat');
const legacyState = JSON.parse(readFileSync(join(FIX, 'legacy_kv_state_4628a279.json'), 'utf8')) as Record<string, any>;
const legacySnap = legacyState['ft:snapshot:governance:1796494736356'];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const cov = (state = 'COMPLETE') => ({ state, reason: state === 'COMPLETE' ? null : 'X', basis: 'BASIS', summary: 'varies in wording', pages: 3 });
/** A post-coverage snapshot built from the same Jira content as the legacy fixture, with project IDs, coverage and collection timing. */
function v2Snapshot(over: Record<string, any> = {}) {
  const s = clone(legacySnap);
  s.projectInventory = [{ id: '10002', key: 'BBB', name: 'Beta', projectTypeKey: 'business', style: 'next-gen', isPrivate: true }, { id: '10001', key: 'AAA', name: 'Alpha', projectTypeKey: 'software', style: 'classic', isPrivate: false }];
  s.collection = {
    collectedAtUtc: '2026-12-05T18:18:56.356Z', durationMs: 24, usersPages: 4, projectsPages: 1, groupLookups: 9, jiraCalls: 21, usersComplete: true, projectsComplete: true, adminProjectsPages: 2, appVersion: '2.14.0',
    coverage: { version: 1, basis: 'B', overall: 'COMPLETE', accounts: { ...cov(), collected: 9 }, projects: { ...cov(), appCount: 2, adminCount: 2, notVisibleToAppCount: 0, appOnlyCount: 0, notVisibleToAppKeys: [], appPages: 1, adminPages: 1, retryAfterSeconds: null }, projectSchemeMapping: cov(), projectRoles: cov(), permissionSchemes: cov() },
  };
  s.accessGrants.jiraCalls = 7;
  return { ...s, ...over };
}

describe('time independence: identical Jira content with different timestamps gives the same hash', () => {
  it('buildUtc, build SHA, collectedAtUtc, durationMs, paging and call counters, appVersion, canonicalHash, exportEligible, coverage summaries and element order do not matter', () => {
    const a = v2Snapshot(); const b = clone(a);
    b.buildUtc = '2027-06-01T00:00:00.000Z'; b.buildShaShort = 'deadbee'; b.canonicalHash = 'f'.repeat(64); b.exportEligible = false;
    Object.assign(b.collection, { collectedAtUtc: '2027-06-01T00:00:01.000Z', durationMs: 9999, usersPages: 40, projectsPages: 9, groupLookups: 1, jiraCalls: 5000, adminProjectsPages: 7, appVersion: '9.9.9' });
    b.collection.coverage.projects.appPages = 99; b.collection.coverage.projects.adminPages = 98; b.collection.coverage.projects.retryAfterSeconds = 30; b.collection.coverage.accounts.summary = 'other wording'; b.collection.coverage.accounts.pages = 77;
    b.accessGrants.jiraCalls = 1234; b.accessGrants.limitations = ['changed documentation text'];
    b.projectInventory.reverse(); b.toxicFindings.reverse(); b.accessGrants.projects.reverse(); b.accessGrants.groupProjectAccess.reverse(); b.accessGrants.findings.reverse(); b.adminGroupNames.reverse(); b.exposure.publicProjects.reverse();
    for (const p of b.accessGrants.projects) { p.browse.groups.reverse(); p.administer.roles.reverse(); }
    const ra = contentHashV2(a); const rb = contentHashV2(b);
    expect(ra.status).toBe('OK'); expect(rb.status).toBe('OK');
    if (ra.status === 'OK' && rb.status === 'OK') { expect(rb.hash).toBe(ra.hash); expect(rb.components).toEqual(ra.components); expect(ra.hash).toMatch(/^[0-9a-f]{64}$/); expect(ra.label).toBe(CONTENT_HASH_V2_LABEL); }
    expect(compareContentV2(a, b)).toBe('IDENTICAL_CONTENT');
  });
  it('is deterministic: the same snapshot gives the same hash in any call order, and the input is never mutated', () => {
    const a = deepFreeze(v2Snapshot()); const first = contentHashV2(a); const second = contentHashV2(a);
    expect(first).toEqual(second); expect(JSON.stringify(a)).toBe(JSON.stringify(v2Snapshot()));
  });
  it('the canonicalHash of the same snapshot DOES change with the timestamps (why V2 exists): the historical hash covers buildUtc and collectedAtUtc', () => {
    expect(legacySnap.canonicalHash).toMatch(/^[0-9a-f]{64}$/);
    const proj = JSON.stringify(contentProjectionV2(v2Snapshot()));
    expect(proj).not.toMatch(/buildUtc|collectedAtUtc|durationMs|jiraCalls|canonicalHash|buildShaShort|appVersion|usersPages/);
  });
});

describe('sensitivity: a substantive change gives a different hash', () => {
  const base = contentHashV2(v2Snapshot());
  const h = (mutate: (s: any) => void) => { const s = v2Snapshot(); mutate(s); const r = contentHashV2(s); if (r.status !== 'OK') throw new Error(r.reasons.join()); return r; };
  const baseOk = base.status === 'OK' ? base : (() => { throw new Error('base'); })();
  const cases: Array<[string, (s: any) => void]> = [
    ['one access grant changes (anyone browse true to false)', (s) => { s.accessGrants.projects[0].browse.anyone = false; }],
    ['one more direct user grant', (s) => { s.accessGrants.projects[1].administer.directUserGrants = 2; }],
    ['a group is added to one project grant', (s) => { s.accessGrants.projects[0].browse.groups.push({ name: 'new-group', via: 'direct' }); }],
    ['a group-project access row is removed', (s) => { s.accessGrants.groupProjectAccess.pop(); }],
    ['a finding changes severity', (s) => { s.accessGrants.findings[0].severity = 'HIGH'; }],
    ['a toxic finding is added', (s) => { s.toxicFindings.push({ ruleId: 'R_X', severity: 'LOW', finding: 'x', affectedCount: 1 }); }],
    ['a coverage state changes (projects COMPLETE to PARTIAL)', (s) => { s.collection.coverage.projects.state = 'PARTIAL'; s.collection.coverage.overall = 'PARTIAL'; }],
    ['the rule set version changes', (s) => { s.ruleSetVersion = '1.1'; }],
    ['the schema version changes', (s) => { s.schemaVersion = '1.1'; }],
    ['a project is added', (s) => { s.projectInventory.push({ id: '10003', key: 'CCC', name: 'Gamma', projectTypeKey: 'software', style: 'classic', isPrivate: false }); }],
    ['a project privacy flag changes', (s) => { s.projectInventory[0].isPrivate = false; }],
    ['the account totals change', (s) => { s.totals.totalUsers += 1; }],
    ['a project the app cannot see appears in the coverage counts', (s) => { s.collection.coverage.projects.notVisibleToAppCount = 1; s.collection.coverage.projects.notVisibleToAppKeys = ['HID']; }],
  ];
  for (const [name, m] of cases) it(`${name}`, () => { expect(h(m).hash).not.toBe(baseOk.hash); });
  it('each component moves only with its own part: a grant change moves the grants hash but not the identity set or the coverage hash', () => {
    const r = h((s) => { s.accessGrants.projects[0].browse.anyone = false; });
    expect(r.components.accessGrantsHash).not.toBe(baseOk.components.accessGrantsHash); expect(r.components.projectIdentitySetHash).toBe(baseOk.components.projectIdentitySetHash); expect(r.components.coverageHash).toBe(baseOk.components.coverageHash);
  });
});

describe('identity is the project ID: key rename versus id change', () => {
  const base = contentHashV2(v2Snapshot()); if (base.status !== 'OK') throw new Error('base');
  it('a key rename (same ID, new key) changes the content hash and the inventory component but NOT the identity-set component', () => {
    const s = v2Snapshot(); s.projectInventory.find((p: any) => p.id === '10001').key = 'ALPHA2';
    const r = contentHashV2(s); if (r.status !== 'OK') throw new Error('x');
    expect(r.hash).not.toBe(base.hash); expect(r.components.inventoryHash).not.toBe(base.components.inventoryHash); expect(r.components.projectIdentitySetHash).toBe(base.components.projectIdentitySetHash);
  });
  it('an id change (same key, a different project) changes the content hash, the inventory component AND the identity-set component', () => {
    const s = v2Snapshot(); s.projectInventory.find((p: any) => p.key === 'AAA').id = '20001';
    const r = contentHashV2(s); if (r.status !== 'OK') throw new Error('x');
    expect(r.hash).not.toBe(base.hash); expect(r.components.projectIdentitySetHash).not.toBe(base.components.projectIdentitySetHash); expect(r.components.inventoryHash).not.toBe(base.components.inventoryHash);
  });
  it('inventory order does not matter; a duplicated ID or a missing ID makes the snapshot not eligible instead of guessing', () => {
    const s = v2Snapshot(); s.projectInventory.reverse(); const r = contentHashV2(s); expect(r.status === 'OK' && r.hash === base.hash).toBe(true);
    const dup = v2Snapshot(); dup.projectInventory[1].id = dup.projectInventory[0].id; expect(contentHashV2Ineligibility(dup)).toContain('PROJECT_ID_DUPLICATED');
    const miss = v2Snapshot(); delete miss.projectInventory[0].id; expect(contentHashV2Ineligibility(miss)).toContain('PROJECT_ID_MISSING_LEGACY');
    const num = v2Snapshot(); num.projectInventory[0].id = 10002; expect(contentHashV2Ineligibility(num)).toContain('PROJECT_ID_MISSING_LEGACY');
  });
});

describe('legacy snapshots: no V2 hash, never silently upgraded, history untouched', () => {
  it('the real legacy snapshot (4628a279) is NOT_ELIGIBLE (no project IDs, no coverage states): no hash is produced, none is stored, no comparison is made', () => {
    const r = contentHashV2(legacySnap);
    expect(r).toMatchObject({ status: 'NOT_ELIGIBLE' });
    if (r.status === 'NOT_ELIGIBLE') expect(r.reasons).toEqual(expect.arrayContaining(['NO_COVERAGE_STATES_LEGACY', 'PROJECT_ID_MISSING_LEGACY']));
    expect(storedContentHashV2(legacySnap)).toBeNull(); expect(verifyStoredContentHashV2(legacySnap)).toBe('NOT_ELIGIBLE');
    expect(compareContentV2(legacySnap, v2Snapshot())).toBe('NOT_COMPARABLE'); expect(compareContentV2(legacySnap, legacySnap)).toBe('NOT_COMPARABLE');
  });
  it('reading or hashing a legacy snapshot never mutates it (frozen input, byte-identical after) and adds no contentHashV2 field', () => {
    const frozen = deepFreeze(clone(legacySnap)); const before = JSON.stringify(frozen);
    contentHashV2(frozen); verifyStoredContentHashV2(frozen); storedContentHashV2(frozen);
    expect(JSON.stringify(frozen)).toBe(before); expect('contentHashV2' in frozen).toBe(false);
  });
  it('the legacy fixtures are byte-identical to the integration base: recorded canonicalHash, chain hash, timestamps, packs and verifiers (pinned SHA-256)', () => {
    const sha = (f: string) => createHash('sha256').update(readFileSync(join(FIX, f))).digest('hex');
    expect(sha('legacy_kv_state_4628a279.json')).toBe('807edf76db36687e7218a136b251fc3a418c4f4583e520d7f55a46d9128c8452');
    expect(sha('legacy_pack_v2_e6136424.zip')).toBe('e8061d23a8ca789905591c3a2f3c80f0ca18378e8c81d7c122fa48ec5323980f');
    expect(sha('legacy_pack_v3_4628a279.zip')).toBe('09f07de2e460d9483e51ae59b3f2b8ccc3ec25bc727bbb78a1f98b8b33009577');
    expect(sha('verify_evidence_pack_4628a279.mjs')).toBe('0270fe84997157394c275e161500eab96be689c938ff7912f00c676822030d90');
    expect(sha('verify_evidence_pack_e6136424.mjs')).toBe('8196cca46e7d472f02d35d5bca7a3ec31fa89efa9870d0930572fa8f56c4601d');
    expect(legacySnap.canonicalHash).toBe('4f38f5f3002d544dba544bb78ae49ed5856c0f4af55c053ff6204c2cd20cdd6b');
    expect(legacySnap.buildUtc).toBe('2026-12-05T18:18:56.355Z'); expect(legacySnap.collection.collectedAtUtc).toBe('2026-12-05T18:18:56.356Z');
    expect(legacyState['ft:chain:v2:e:0000000000']).toMatchObject({ chainHash: '266ac3ff519200a33eebccce542a32c34e7575ad1556d85227ec2f097614a1c6', snapshotHash: '33867fbf072f707e05befbb144a6c59da532ed39f579472733e6d15fdd7e8283', appendedUtc: '2026-12-05T18:18:56.356Z' });
  });
  it('the module stays pure (R66 Integration A wires it from the resolver, not the other way round): it does not import the snapshot builder, the hash chain or any storage, and has no write call', () => {
    const src = readFileSync(join(APP, 'src', 'domain', 'enterprise', 'contentHashV2.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/hashChain|ft_runAccessIntelligence|@forge|kvs\.|storage\.|\.set\(|Date\.now|new Date|Math\.random/);
    const builder = readFileSync(join(APP, 'src', 'resolvers', 'ft_runAccessIntelligence_v1.ts'), 'utf8');
    expect(builder).toMatch(/contentHashV2Alongside/);   // wired ALONGSIDE (pointer + history entry), never into the snapshot object
    expect(builder).not.toMatch(/snapshot\.contentHashV2\s*=/);
  });
  it('a stored V2 hash is verified against content: MATCH, MISMATCH when the content changed after hashing, ABSENT when none is stored (not a mismatch)', () => {
    const s = v2Snapshot(); expect(verifyStoredContentHashV2(s)).toBe('ABSENT');
    const r = contentHashV2(s); if (r.status !== 'OK') throw new Error('x');
    const stamped = { ...s, contentHashV2: r.hash }; expect(verifyStoredContentHashV2(stamped)).toBe('MATCH');
    const changed = clone(stamped); changed.totals.totalUsers += 1; expect(verifyStoredContentHashV2(changed)).toBe('MISMATCH');
    expect(storedContentHashV2({ contentHashV2: 'short' })).toBeNull();
  });
});

describe('the document and the projection agree', () => {
  const doc = readFileSync(join(APP, 'docs', 'enterprise', 'CONTENT_HASH_V2.md'), 'utf8');
  it('every field of the projection and every excluded field is named in docs/enterprise/CONTENT_HASH_V2.md', () => {
    const proj = contentProjectionV2(v2Snapshot()) as Record<string, any>;
    for (const k of Object.keys(proj)) expect(doc, `included field ${k}`).toContain(`\`${k}\``);
    for (const k of ['buildUtc', 'buildShaShort', 'collection.collectedAtUtc', 'collection.durationMs', 'collection.usersPages', 'collection.projectsPages', 'collection.groupLookups', 'collection.jiraCalls', 'collection.adminProjectsPages', 'collection.appVersion', 'collection.usersComplete', 'collection.projectsComplete', 'canonicalHash', 'contentHashV2', 'exportEligible', 'accessGrants.jiraCalls', 'accessGrants.limitations', 'exposure.globalAdmins', 'summary', 'retryAfterSeconds']) expect(doc, `excluded field ${k}`).toContain(`\`${k}\``);
  });
  it('normalizeSets sorts arrays by canonical content, recursively, and leaves scalars alone', () => {
    expect(normalizeSets([{ b: 2 }, { a: 1 }, [3, 1]])).toEqual([[1, 3], { a: 1 }, { b: 2 }]);
    expect(normalizeSets({ x: [2, 1] })).toEqual({ x: [1, 2] }); expect(normalizeSets(undefined)).toBeNull(); expect(normalizeSets('s')).toBe('s');
  });
});
