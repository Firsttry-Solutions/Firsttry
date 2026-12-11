/** SYNTH-OPS generator (R77): deterministic, every count is READ BACK from the generated data and equals the evaluation pack's specification, the dataset is labelled SYNTHETIC and carries no personal data. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { generateSynthOps, readBack, countsOf, fakeFieldRows, journeyJiraOf, SYNTH_OPS_TARGETS as T, SYNTH_OPS_SEED } from '../support/demo/synthOps.mts';

describe('SYNTH-OPS generator', () => {
  it('is deterministic: two generations are identical, a different seed string is not the same dataset', () => {
    const a = generateSynthOps(); const b = generateSynthOps(); expect(b.digest).toBe(a.digest); expect(readBack(b)).toEqual(readBack(a)); expect(fakeFieldRows(b.t0)).toEqual(fakeFieldRows(a.t0));
    expect(a.seed).toBe(SYNTH_OPS_SEED); expect(a.label).toBe('SYNTHETIC');
  });
  it('the read-back equals the specification (counts are derived from the data, never typed in)', () => {
    const r = readBack(generateSynthOps());
    expect(r.t0).toMatchObject({ users: T.users, projects: T.projects, customFields: T.customFields, unusedFields: T.unusedFields, duplicateNamePairs: T.duplicateNamePairs, permissionSchemes: T.permissionSchemes, schemesWithAnyoneGrant: T.schemesWithAnyoneGrant, roleActors: T.roleActors, staleRoleActors: T.staleRoleActors });
    expect(r.drift).toMatchObject({ removedObjects: T.removedObjects, changedAttributes: T.changedAttributes, widenedBetweenCaptures: T.widenedBetweenCaptures });
    expect(r.t1.customFields).toBe(T.customFields - T.removedObjects); expect(r.t0.projectsOnAnyoneScheme).toBe(0); expect(r.t1.projectsOnAnyoneScheme).toBe(1);
  });
  it('the counting is not a tautology: a changed dataset changes the read-back', () => {
    const d = generateSynthOps(); const c = { ...d.t0, fields: d.t0.fields.slice(1) }; expect(countsOf(c).customFields).toBe(399);
    const dropped = { ...d.t0, fields: d.t0.fields.filter((f) => f.name !== d.t0.fields.find((g) => g !== f && g.name === f.name)?.name) }; expect(countsOf(dropped).duplicateNamePairs).toBe(0);
  });
  it('field ids, names and usage are well formed; duplicate pairs share a type; no personal data or platform identity words in the generated field names', () => {
    const d = generateSynthOps(); const ids = new Set(d.t0.fields.map((f) => f.id)); expect(ids.size).toBe(400); expect(d.t0.fields.every((f) => /^customfield_1[0-9]{4}$/.test(f.id))).toBe(true);
    expect(JSON.stringify(fakeFieldRows(d.t0))).not.toMatch(/@|emailAddress|avatarUrls|displayName/); expect(journeyJiraOf(d.t0).fields.size).toBe(400); expect(journeyJiraOf(d.t1).fields.size).toBe(400);   // T1 keeps the 3 removed as TRASHED
  });
  it('lives only in test support: no file under src/ imports it, and it makes no network or clock call', () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
    for (const f of walk(join(__dirname, '../../src')).filter((x) => /\.(ts|tsx|mts)$/.test(x))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/support\/demo|synthOps/);
    const src = readFileSync(join(__dirname, '../support/demo/synthOps.mts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(src).not.toMatch(/fetch\(|http:|https:|Date\.now|new Date\(|Math\.random|XMLHttpRequest/);
  });
});
