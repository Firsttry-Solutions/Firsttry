/**
 * Lane 1 / ProjectIdentity: the Jira project ID is the identity, the key is a label (renameable, reusable).
 * The matching rules come from findingLifecycle.ts / coverage.ts; these helpers must agree with them (no second definition).
 */
import { describe, it, expect } from 'vitest';
import {
  projectIdentityOf, sameProject, relateProjects, parseFindingIdentity, findingIdentityOf, indexInventory, diffInventories,
} from '../../../src/domain/enterprise/projectIdentity';
import { classifyFindings, findingIdentityOf as lifecycleFindingIdentityOf, type NewerEvidence } from '../../../src/resolvers/findingLifecycle';
import { projectIdOf } from '../../../src/resolvers/coverage';

describe('projectIdentityOf', () => {
  it('uses the project id and keeps the key only as a label', () => {
    expect(projectIdentityOf({ id: 10001, key: 'ABC', name: 'x' })).toEqual({ projectId: '10001', keyLabel: 'ABC' });
    expect(projectIdentityOf({ id: '10001' })).toEqual({ projectId: '10001', keyLabel: null });
  });
  it('returns null when no identity exists: a key is never promoted to an identity', () => {
    for (const p of [{ key: 'ABC' }, { id: '', key: 'ABC' }, { id: null, key: 'ABC' }, {}, null, undefined, 'ABC', 5]) {
      expect(projectIdentityOf(p as any)).toBeNull();
    }
  });
  it('agrees with coverage.projectIdOf for every input (single definition of identity)', () => {
    for (const p of [{ id: 1 }, { id: '2' }, { id: '' }, { id: null }, { key: 'K' }, null]) {
      expect(projectIdentityOf(p as any)?.projectId ?? null).toBe(projectIdOf(p));
    }
  });
});

describe('relateProjects', () => {
  const a = { projectId: '1', keyLabel: 'OLD' };
  it('same id same key', () => expect(relateProjects(a, { projectId: '1', keyLabel: 'OLD' })).toBe('SAME_PROJECT_SAME_KEY'));
  it('same id renamed key is the SAME project', () => {
    expect(relateProjects(a, { projectId: '1', keyLabel: 'NEW' })).toBe('SAME_PROJECT_RENAMED');
    expect(sameProject(a, { projectId: '1', keyLabel: 'NEW' })).toBe(true);
  });
  it('same key different id is a DIFFERENT project (key reuse)', () => {
    expect(relateProjects(a, { projectId: '2', keyLabel: 'OLD' })).toBe('DIFFERENT_PROJECT_SAME_KEY');
    expect(sameProject(a, { projectId: '2', keyLabel: 'OLD' })).toBe(false);
  });
  it('different id different key', () => expect(relateProjects(a, { projectId: '2', keyLabel: 'X' })).toBe('DIFFERENT_PROJECT'));
  it('missing identity on either side matches nothing', () => {
    expect(relateProjects(null, a)).toBe('IDENTITY_MISSING');
    expect(relateProjects(a, null)).toBe('IDENTITY_MISSING');
    expect(sameProject(null, null)).toBe(false);
  });
});

describe('finding identity is "<finding id>:<project id>" exactly as findingLifecycle uses it', () => {
  it('shares the single builder with findingLifecycle', () => {
    expect(findingIdentityOf).toBe(lifecycleFindingIdentityOf);
    expect(findingIdentityOf('ANYONE_BROWSE', '10001')).toBe('ANYONE_BROWSE:10001');
  });
  it('parseFindingIdentity round-trips and refuses malformed text', () => {
    expect(parseFindingIdentity('F1:10001')).toEqual({ findingId: 'F1', projectId: '10001' });
    for (const bad of ['', 'F1', ':10001', 'F1:', 'F1:   ', 5 as any, null as any]) expect(parseFindingIdentity(bad)).toBeNull();
  });
  it('a renamed key keeps the finding when classified by the real lifecycle code', () => {
    const newer: NewerEvidence = {
      grantsStatus: 'OK', hasCoverage: true, permissionSchemesState: 'COMPLETE', identityComplete: true,
      inventoryIds: new Set(['10001']), evaluatedIds: new Set(['10001']), findingIdentities: new Set([findingIdentityOf('F1', '10001')]),
    };
    const out = classifyFindings(['F1:OLDKEY'], { OLDKEY: '10001' }, newer);
    expect(out.riskRemains).toEqual(['F1:OLDKEY']);
    expect(out.resolved).toEqual([]);
  });
  it('a key reused by another project never carries the finding (lifecycle reports NOT_VISIBLE, not RESOLVED)', () => {
    const newer: NewerEvidence = {
      grantsStatus: 'OK', hasCoverage: true, permissionSchemesState: 'COMPLETE', identityComplete: true,
      inventoryIds: new Set(['20002']), evaluatedIds: new Set(['20002']), findingIdentities: new Set(),
    };
    const out = classifyFindings(['F1:ABC'], { ABC: '10001' }, newer);
    expect(out.notVisible).toEqual(['F1:ABC']);
    expect(out.resolved).toEqual([]);
  });
});

describe('indexInventory / diffInventories', () => {
  it('flags missing identities and duplicate ids instead of indexing them', () => {
    const ix = indexInventory([{ id: '1', key: 'A' }, { id: '1', key: 'A2' }, { key: 'NOID' }, { id: '3', key: 'C' }]);
    expect(ix.identityComplete).toBe(false);
    expect(ix.duplicateIds).toEqual(['1']);
    expect(ix.unidentifiedCount).toBe(1);
    expect(ix.byId.has('3')).toBe(true);
  });
  it('reports renames, key reuse, disappeared and new projects by id', () => {
    const older = [{ id: '1', key: 'AAA' }, { id: '2', key: 'BBB' }, { id: '3', key: 'CCC' }];
    const newer = [{ id: '1', key: 'AAX' }, { id: '2', key: 'BBB' }, { id: '9', key: 'CCC' }];
    const d = diffInventories(older, newer);
    expect(d.renamed).toEqual([{ projectId: '1', fromKey: 'AAA', toKey: 'AAX' }]);
    expect(d.keyReused).toEqual([{ key: 'CCC', olderProjectId: '3', newerProjectId: '9' }]);
    expect(d.missingFromNewer).toEqual(['3']);
    expect(d.newInNewer).toEqual(['9']);
    expect(d.identityComplete).toBe(true);
  });
  it('an identity-less inventory is never reported as a clean comparison', () => {
    const d = diffInventories([{ key: 'A' }], [{ id: '1', key: 'A' }]);
    expect(d.identityComplete).toBe(false);
    expect(d.unidentified).toEqual({ older: 1, newer: 0 });
    expect(d.renamed).toEqual([]);
  });
  it('is deterministic regardless of input order', () => {
    const o = [{ id: '1', key: 'A' }, { id: '2', key: 'B' }]; const n = [{ id: '2', key: 'B2' }, { id: '1', key: 'A2' }];
    expect(diffInventories(o, n)).toEqual(diffInventories([...o].reverse(), [...n].reverse()));
  });
  it('rejects non-array input', () => {
    expect(() => diffInventories(null as any, [])).toThrow();
  });
});
