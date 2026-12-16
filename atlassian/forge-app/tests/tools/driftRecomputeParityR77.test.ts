/**
 * R77 D05: the dependency-free drift recomputation in the offline verifier (tools/verify_evidence_pack.mjs `recomputeDrift`) must equal the application engine (`computeDrift`) on every generated pair,
 * agree with it on which descriptors are invalid (the verifier returns null = no claim), and the pack-level status must be MATCH only for the exact result. Deterministic pseudo-random inputs.
 */
import { describe, it, expect } from 'vitest';
import { computeDrift } from '../../src/domain/enterprise/drift/driftEngine';
import { buildDescriptor, comparableSubsetHash, validateDescriptor } from '../../src/domain/enterprise/drift/comparableSubset';
import { canonicalJson } from '../../src/domain/enterprise/canonical';
// @ts-expect-error plain ESM tool without types
import * as V from '../../tools/verify_evidence_pack.mjs';

const DS = ['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes'] as const;
let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const sub = <T extends string>(a: readonly T[]): T[] => a.filter(() => rnd() < 0.4).sort();
const ROLES = ['Administrators', 'Developers', 'Users'], GROUPS = ['jira-admins', 'jira-users', 'devs', 'ops'], APPR = ['jira-software', 'jira-servicedesk'], DYN = ['reporter', 'assignee', 'lead'];
const perm = () => ({ anyone: rnd() < 0.1, anyLoggedIn: rnd() < 0.15, customerPortalOnly: rnd() < 0.1, applicationRoles: sub(APPR), roles: sub(ROLES), dynamicHolders: sub(DYN), groups: sub(GROUPS).map((g) => ({ name: g, via: pick(['DIRECT', 'ROLE']) })).sort((a, b) => (`${a.name}\u0000${a.via}` < `${b.name}\u0000${b.via}` ? -1 : 1)), directUserGrants: Math.floor(rnd() * 4), roleUserActors: Math.floor(rnd() * 4) });
const base = (n: number) => Array.from({ length: n }, (_, i) => String(10000 + i));
function subset(ids: string[], read: Set<string>) {
  return { schemaVersion: 1 as const, projects: ids.map((id) => ({ projectId: id, keyLabel: rnd() < 0.9 ? `K${id}` : null, name: rnd() < 0.9 ? `Project ${id}` : null, style: pick(['classic', 'next-gen', null]), isPrivate: pick([true, false, null]), schemeId: pick(['1', '2', null]) })), projectAccess: ids.filter((i) => read.has(i)).map((id) => ({ projectId: id, browse: perm(), administer: perm() })), adminGroups: sub(GROUPS), totals: { accounts: pick([null, 10, 11, 12]), globalAdmins: pick([null, 1, 2]), accountsByType: Object.fromEntries(sub(['atlassian', 'app', 'customer']).map((t) => [t, Math.floor(rnd() * 5)])) } };
}
function desc(over: { ids?: string[]; snap?: string; at?: string; ctx?: string; hashKind?: string; datasets?: Partial<Record<(typeof DS)[number], string>>; fresh?: string; legacy?: boolean; trunc?: boolean; ident?: boolean; schema?: string } = {}) {
  const ids = over.ids ?? base(1 + Math.floor(rnd() * 6)); const read = new Set(ids.filter(() => rnd() < 0.85));
  const s = subset(ids, read); const sh = comparableSubsetHash(s as never);
  const st = Object.fromEntries(DS.map((d) => [d, over.datasets?.[d] ?? 'COMPLETE'])); const rank: Record<string, number> = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
  const overall = DS.map((d) => st[d]).reduce((w, x) => (rank[x] > rank[w] ? x : w), 'COMPLETE');
  return { ref: { snapshotId: over.snap ?? `snap-${Math.floor(rnd() * 1e6)}`, contentHash: over.hashKind === 'CANONICAL_HASH' ? 'a'.repeat(64) : sh, hashKind: over.hashKind ?? 'CONTENT_HASH', evidenceSchemaVersion: over.schema ?? 'ft.evidence@1', collectionContext: over.ctx ?? 'ADMIN_INITIATED', collectedAtUtc: over.at ?? '2026-01-01T00:00:00Z', coverage: { legacy: over.legacy ?? false, overall, datasets: st, projectsBasis: 'FIRSTTRY_COVERAGE_V1', historyTruncated: over.trunc ?? false, projectIdentityPresent: over.ident ?? true } }, commitState: 'COMMITTED' as const, datasets: Object.fromEntries(DS.map((d) => [d, { state: 'COMPLETE', freshness: over.fresh ?? 'FRESH', readAtUtc: '2026-01-01T00:00:00Z' }])), subset: s, subsetHash: sh };
}
const canon = (v: unknown) => canonicalJson(JSON.parse(JSON.stringify(v)));
const same = (a: any, b: any) => { const e = computeDrift(a, b), v = V.recomputeDrift(a, b); expect(v, 'verifier gave no claim for a valid pair').not.toBeNull(); expect(canon(v)).toBe(canon(e)); return e; };

describe('offline verifier drift recomputation equals the application engine', () => {
  it('gives identical results on 300 generated comparable pairs (items, directions, notices, summary, visibility, hash); most pairs have real changes', () => {
    let compared = 0, withItems = 0, lost = 0;
    for (let i = 0; i < 300; i++) {
      const ids = base(1 + Math.floor(rnd() * 6)); const idsB = ids.filter(() => rnd() < 0.8).concat(rnd() < 0.5 ? [String(20000 + i)] : []).sort();
      const a = desc({ ids, at: '2026-01-01T00:00:00Z' }), b = desc({ ids: idsB, at: '2026-02-01T00:00:00Z' });
      const r = same(a, b); if (r.status === 'COMPARED') { compared++; if (r.items.length > 0) withItems++; }
      if (r.notices.some((n) => n.category === 'INCOMPLETE_EVIDENCE')) lost++;
    }
    expect(compared).toBe(300); expect(withItems).toBeGreaterThan(250); expect(lost).toBeGreaterThan(0);
  });
  it('gives identical NOT_COMPARABLE results (every gate reason, lost visibility, incomplete or stale datasets, a pair given in the wrong order)', () => {
    const cases: Array<[any, any]> = [];
    const ids = base(4), fewer = ids.slice(0, 2);
    cases.push([desc({ ids }), desc({ ids, ctx: 'SCHEDULED_APP', at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids }), desc({ ids, schema: 'ft.evidence@2', at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, hashKind: 'CANONICAL_HASH' }), desc({ ids, at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, hashKind: 'CANONICAL_HASH' }), desc({ ids, hashKind: 'CANONICAL_HASH', at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, snap: 'same' }), desc({ ids, snap: 'same', at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, at: '2026-03-01T00:00:00Z' }), desc({ ids, at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, legacy: true, datasets: { accounts: 'UNKNOWN', projects: 'UNKNOWN', projectSchemeMapping: 'UNKNOWN', projectRoles: 'UNKNOWN', permissionSchemes: 'UNKNOWN' } }), desc({ ids, at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, trunc: true }), desc({ ids, ident: false, at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids }), desc({ ids: fewer, datasets: { projects: 'PARTIAL' }, at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, fresh: 'STALE' }), desc({ ids: fewer, at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, fresh: 'CARRIED_FORWARD' }), desc({ ids: fewer, fresh: 'CARRIED_FORWARD', at: '2026-02-01T00:00:00Z' })]);
    cases.push([desc({ ids, datasets: { permissionSchemes: 'FAILED' } }), desc({ ids: fewer, datasets: { projectRoles: 'PARTIAL' }, at: '2026-02-01T00:00:00Z' })]);
    for (const [a, b] of cases) { const r = same(a, b); expect(r.status).toBe('NOT_COMPARABLE'); expect(r.items).toEqual([]); }
  });
  it('agrees with the engine on which descriptors are invalid: any single mutation either keeps both valid and equal, or the verifier makes no claim', () => {
    const muts: Array<(d: any) => void> = [
      (d) => { d.commitState = 'DRAFT'; }, (d) => { d.subsetHash = 'b'.repeat(64); }, (d) => { d.extra = 1; }, (d) => { d.ref.coverage.overall = 'COMPLETE'; d.ref.coverage.datasets.accounts = 'PARTIAL'; },
      (d) => { d.subset.projects.reverse(); d.subset.projectAccess.reverse(); }, (d) => { d.subset.projects.push({ ...d.subset.projects[0] }); }, (d) => { d.subset.adminGroups = ['b', 'a']; },
      (d) => { d.subset.projects[0].name = 'user@example.com'; }, (d) => { d.subset.projects[0].keyLabel = '5b10ac8d82e05b22cc7d4ef5'; }, (d) => { d.datasets.accounts.freshness = 'NEW'; },
      (d) => { d.datasets.accounts.readAtUtc = '2026-02-31T00:00:00Z'; }, (d) => { d.ref.collectedAtUtc = '2026-01-01T00:00:00+01:00'; }, (d) => { d.ref.snapshotId = 'bad id'; },
      (d) => { d.subset.totals.accounts = -1; }, (d) => { d.subset.totals.accountsByType = { a: 1.5 }; }, (d) => { delete d.subset.totals; }, (d) => { d.ref.coverage.projectsBasis = 'lower'; },
      (d) => { d.ref.coverage.legacy = true; }, (d) => { d.ref.coverage.projectsBasis = 'APP_LISTING_ONLY'; },
    ];
    let invalid = 0;
    for (const m of muts) for (let k = 0; k < 4; k++) {
      const a = desc({ ids: base(3) }), b: any = JSON.parse(JSON.stringify(desc({ ids: base(3), at: '2026-02-01T00:00:00Z' }))); m(b);
      const ok = validateDescriptor(b).ok, v = V.recomputeDrift(a, b);
      if (!ok) { invalid++; expect(v, String(m)).toBeNull(); } else { expect(v, String(m)).not.toBeNull(); expect(canon(v)).toBe(canon(computeDrift(a, b))); }
    }
    expect(invalid).toBeGreaterThan(40);
  });
  it('driftStatus: the exact result is RECOMPUTED_MATCH (never "bound to stored runs"); any altered result field is MISMATCH with a failure; invalid descriptors are NOT_RECOMPUTABLE', () => {
    const a = desc({ ids: base(3) }), b = desc({ ids: base(4), at: '2026-02-01T00:00:00Z' }); const result = JSON.parse(JSON.stringify(computeDrift(a, b)));
    const run = (de: unknown) => { const failures: string[] = []; const st = V.driftStatus({ driftEvidence: de }, { evidenceCanonicalSha256: 'x' }, (c: string) => failures.push(c)); return { st, failures }; };
    const ok = run({ older: a, newer: b, result }); expect(ok.st).toMatchObject({ status: 'RECOMPUTED_MATCH', comparison: 'COMPARED', boundToStoredRuns: false }); expect(ok.failures).toEqual([]);
    for (const alter of [(r: any) => { r.summary.added += 1; }, (r: any) => { r.items = []; }, (r: any) => { r.status = 'NOT_COMPARABLE'; }, (r: any) => { r.driftHash = 'c'.repeat(64); }, (r: any) => { r.items[0] && (r.items[0].direction = 'NARROWED'); r.omittedItems = 1; }]) {
      const bad = JSON.parse(JSON.stringify(result)); alter(bad); const x = run({ older: a, newer: b, result: bad }); expect(x.st.status).toBe('MISMATCH'); expect(x.failures).toContain('DRIFT_RESULT_MISMATCH');
    }
    const inv = JSON.parse(JSON.stringify(b)); inv.subsetHash = 'd'.repeat(64); expect(run({ older: a, newer: inv, result }).st).toEqual({ status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_DESCRIPTOR_INVALID' });
    expect(run({ older: a, newer: b }).st).toEqual({ status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_EVIDENCE_MALFORMED' });
    const nc = JSON.parse(JSON.stringify(computeDrift(b, a))); expect(run({ older: b, newer: a, result: nc }).st).toMatchObject({ status: 'RECOMPUTED_MATCH', comparison: 'NOT_COMPARABLE' });
  });
});
