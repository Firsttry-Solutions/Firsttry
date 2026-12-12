/**
 * SYNTH-OPS (R77): the SYNTHETIC evaluation dataset generator specified in the 30-minute evaluation pack (section 4). Test support only: nothing under `src/`, no network, no customer data,
 * no wall-clock, no Math.random. Everything is derived from one seed string through the existing seeded streams (`prng.mts`) and the existing synthetic-tenant generator (`tenant.mts`).
 *
 * WHAT IT PRODUCES (two captures of ONE synthetic site, T0 and T0 + 7 days):
 *  - users, projects, groups, permission schemes (one carries an `anyone` browse grant), role actors (a roster that includes stale ones): the existing tenant generator, configured below;
 *  - 400 custom fields with unused fields and duplicate-name pairs: this file; and the drift between the two captures (removed fields, changed attributes, one project whose access was widened).
 *
 * THE NUMBERS ARE TARGETS, NOT CLAIMS. `SYNTH_OPS_TARGETS` are the pack's specification values. Every count shown to a person comes from `readBack()`, which re-derives each count from the generated
 * data structures (it does not reuse the planning variables), and the tests assert read-back == target and read-back == what the shipped collector reports. Every rendering must say SYNTHETIC.
 */
import { customSpec, generateTenant, mutateTenant, seedFor, sha256Hex, type SyntheticTenant } from '../scale/index.mts';
import { JourneyJira } from '../r77/journeyJira.mts';

export const SYNTH_OPS_SEED = 'ft-synth-ops-v1';
export const SYNTHETIC_LABEL = 'SYNTHETIC';
/** The evaluation pack's specification values (file 14, section 4). */
export const SYNTH_OPS_TARGETS = Object.freeze({ users: 300, projects: 40, customFields: 400, unusedFields: 60, duplicateNamePairs: 12, permissionSchemes: 8, schemesWithAnyoneGrant: 1, widenedBetweenCaptures: 1, captures: 2, removedObjects: 3, changedAttributes: 2, roleActors: 20, staleRoleActors: 2 });

/** The captures are one synthetic week apart. Fixed instants: nothing reads the real clock. */
export const CAPTURE_T0 = '2026-12-01T09:00:00.000Z';
export const CAPTURE_T1 = '2026-12-08T09:00:00.000Z';

export interface SynthField { id: string; name: string; type: string; screens: number; contexts: number; projects: number }
export interface SynthRoleActor { projectKey: string; roleId: string; accountId: string }
export interface Capture { at: string; tenant: SyntheticTenant; fields: SynthField[]; trashed: Array<{ id: string; name: string }>; roleActors: SynthRoleActor[] }
export interface SynthOps { seed: string; label: 'SYNTHETIC'; t0: Capture; t1: Capture; digest: string }

const ADJ = ['Budget', 'Region', 'Owner', 'Severity', 'Impact', 'Release', 'Vendor', 'Customer', 'Contract', 'Cost', 'Risk', 'Target', 'Review', 'Sprint', 'Squad', 'Ledger'];
const NOUN = ['code', 'tier', 'status', 'date', 'lead', 'estimate', 'score', 'group', 'channel', 'link', 'note', 'class'];
const TYPES = ['select', 'text', 'number', 'date', 'url'] as const;

/** Indices 0..n-1 in a deterministic pseudo-random order (sorted by a per-index SHA-256-derived key). */
function order(label: string, n: number): number[] {
  const key = Array.from({ length: n }, (_, i) => seedFor(SYNTH_OPS_SEED, label, i));
  return Array.from({ length: n }, (_, i) => i).sort((a, b) => key[a] - key[b] || a - b);
}

/** The site: 300 users, 40 projects, 7 base schemes plus the one planted `anyone` scheme (8 in total), one project on it at T1 (none at T0). */
export function synthOpsSpec() {
  return customSpec('small', { name: 'synth-ops', users: 300, projects: 40, groups: 24, schemes: 7, customerAccounts: 12, appAccounts: 3, inactiveAccounts: 20, globalAdmins: 4, teamManaged: 6, hiddenFromApp: 0, shortPageRate: 0, planted: { publicProjects: 1, anyLoggedIn: 0, directUser: 0, combined: 0 } });
}

function fieldsT0(): SynthField[] {
  const ord = order('field-slot', 400);   // slot -> index; ids are 10000 + index
  const names = new Set<string>(); const nameFor = (slot: number): string => { for (let k = 0; ; k++) { const s = seedFor(SYNTH_OPS_SEED, 'field-name', slot, k); const n = `${ADJ[s % ADJ.length]} ${NOUN[(s >>> 8) % NOUN.length]} ${slot}`; if (!names.has(n.toLowerCase())) { names.add(n.toLowerCase()); return n; } } };
  const out: SynthField[] = []; const typeOf = (slot: number) => TYPES[seedFor(SYNTH_OPS_SEED, 'field-type', slot) % TYPES.length];
  const mk = (slot: number, name: string, type: string, used: boolean): SynthField => ({ id: `customfield_${10000 + ord[slot]}`, name, type, screens: used ? 1 + (slot % 4) : 0, contexts: used ? 1 : 0, projects: used ? 1 + (slot % 5) : 0 });
  // slots 0-23: twelve duplicate-name pairs. Pairs 0-5 have one used and one unused member, pairs 6-11 have both unused.
  for (let p = 0; p < 12; p++) { const a = 2 * p, b = 2 * p + 1; const name = nameFor(a); const type = typeOf(a); out.push(mk(a, name, type, p < 6), mk(b, name, type, false)); }
  for (let s = 24; s < 66; s++) out.push(mk(s, nameFor(s), typeOf(s), false));   // 42 unique unused fields
  for (let s = 66; s < 400; s++) out.push(mk(s, nameFor(s), typeOf(s), true));    // 334 used unique fields
  return out.sort((x, y) => Number(x.id.slice(12)) - Number(y.id.slice(12)));
}

/** Role actors: 20 user-actor records in project order, of which the first 2 that refer to an inactive account are the stale ones (staleness is read back from the account, not planned). */
function rosterOf(t: SyntheticTenant): SynthRoleActor[] {
  const current: SynthRoleActor[] = []; const stale: SynthRoleActor[] = [];
  for (const p of t.projects) for (const r of t.roles) for (const a of t.actorsFor(p, r.id)) {
    if (a.type !== 'atlassian-user-role-actor' || !a.actorUser) continue; const acc = t.accountById(a.actorUser.accountId); if (!acc || acc.accountType !== 'atlassian') continue;
    const rec = { projectKey: p.key, roleId: r.id, accountId: acc.accountId };
    if (!acc.active) { if (stale.length < SYNTH_OPS_TARGETS.staleRoleActors) stale.push(rec); } else if (current.length < SYNTH_OPS_TARGETS.roleActors - SYNTH_OPS_TARGETS.staleRoleActors) current.push(rec);
  }
  return [...current, ...stale].sort((x, y) => x.projectKey.localeCompare(y.projectKey) || x.roleId.localeCompare(y.roleId) || x.accountId.localeCompare(y.accountId));
}

export function generateSynthOps(): SynthOps {
  const t1Tenant = generateTenant(synthOpsSpec(), { seed: SYNTH_OPS_SEED });
  const widenedKey = t1Tenant.projects.filter((p) => t1Tenant.schemes[p.schemeIdx].kind === 'public').map((p) => p.key).sort()[0];
  const t0Tenant = mutateTenant(t1Tenant, [{ kind: 'removeOpenAccess', key: widenedKey }]);   // at T0 that project was still on its ordinary scheme: T1 is the WIDER capture
  const f0 = fieldsT0();
  // drift: 3 unique unused fields are removed (trashed) and 2 used fields get another name, between T0 and T1
  const unusedUnique = f0.filter((f) => f.screens === 0 && f0.filter((g) => g.name === f.name).length === 1).slice(0, SYNTH_OPS_TARGETS.removedObjects);
  const removed = new Set(unusedUnique.map((f) => f.id));
  const renamedIds = f0.filter((f) => f.screens > 0 && f0.filter((g) => g.name === f.name).length === 1).slice(0, SYNTH_OPS_TARGETS.changedAttributes).map((f) => f.id);
  const f1 = f0.filter((f) => !removed.has(f.id)).map((f) => (renamedIds.includes(f.id) ? { ...f, name: `${f.name} (renamed)` } : f));
  const t0: Capture = { at: CAPTURE_T0, tenant: t0Tenant, fields: f0, trashed: [], roleActors: rosterOf(t0Tenant) };
  const t1: Capture = { at: CAPTURE_T1, tenant: t1Tenant, fields: f1, trashed: unusedUnique.map((f) => ({ id: f.id, name: f.name })), roleActors: rosterOf(t1Tenant) };
  const digest = sha256Hex(JSON.stringify({ seed: SYNTH_OPS_SEED, a: [t0Tenant.fixtureDigest(), t1Tenant.fixtureDigest()], f: [f0, f1], r: [t0.roleActors, t1.roleActors] }));
  return { seed: SYNTH_OPS_SEED, label: SYNTHETIC_LABEL, t0, t1, digest };
}

const nameKey = (f: { name: string; type: string }) => `${f.name.trim().toLowerCase()}|${f.type}`;
const anyoneSchemes = (t: SyntheticTenant) => t.schemes.filter((s) => s.permissions.some((p: any) => p.holder?.type === 'anyone'));
const projectsOnAnyone = (t: SyntheticTenant) => { const ids = new Set(anyoneSchemes(t).map((s) => s.id)); return t.projects.filter((p) => ids.has(t.schemes[p.schemeIdx].id)).map((p) => p.key).sort(); };
export interface CaptureCounts { users: number; projects: number; groups: number; customFields: number; unusedFields: number; duplicateNamePairs: number; permissionSchemes: number; schemesWithAnyoneGrant: number; projectsOnAnyoneScheme: number; roleActors: number; staleRoleActors: number }
export interface ReadBack { label: 'SYNTHETIC'; seed: string; digest: string; t0: CaptureCounts; t1: CaptureCounts; drift: { removedObjects: number; changedAttributes: number; widenedBetweenCaptures: number; widenedProjects: string[] } }

/** Counts re-derived from the generated structures (names, usage numbers, scheme grants, account state). Nothing here is typed in. */
export function countsOf(c: Capture): CaptureCounts {
  const t = c.tenant; const byName = new Map<string, number>(); for (const f of c.fields) byName.set(nameKey(f), (byName.get(nameKey(f)) ?? 0) + 1);
  return {
    users: t.accounts.length, projects: t.projects.length, groups: t.groups.length, customFields: c.fields.length,
    unusedFields: c.fields.filter((f) => f.screens === 0 && f.contexts === 0 && f.projects === 0).length,
    duplicateNamePairs: [...byName.values()].filter((n) => n === 2).length,
    permissionSchemes: t.schemes.length, schemesWithAnyoneGrant: anyoneSchemes(t).length, projectsOnAnyoneScheme: projectsOnAnyone(t).length,
    roleActors: c.roleActors.length, staleRoleActors: c.roleActors.filter((r) => t.accountById(r.accountId)?.active === false).length,
  };
}
export function readBack(d: SynthOps): ReadBack {
  const ids0 = new Map(d.t0.fields.map((f) => [f.id, f] as const)); const ids1 = new Map(d.t1.fields.map((f) => [f.id, f] as const));
  const removed = [...ids0.keys()].filter((id) => !ids1.has(id)).length; const changed = [...ids1.entries()].filter(([id, f]) => ids0.has(id) && ids0.get(id)!.name !== f.name).length;
  const a = new Set(projectsOnAnyone(d.t0.tenant)); const widenedProjects = projectsOnAnyone(d.t1.tenant).filter((k) => !a.has(k));
  return { label: d.label, seed: d.seed, digest: d.digest, t0: countsOf(d.t0), t1: countsOf(d.t1), drift: { removedObjects: removed, changedAttributes: changed, widenedBetweenCaptures: widenedProjects.length, widenedProjects } };
}

/** The platform-shaped field list the FakeJira field endpoints serve (`fieldData.fields`/`trashed`). */
export const fakeFieldRows = (c: Capture) => c.fields.map((f) => ({ id: f.id, name: f.name, schema: { type: f.type, custom: f.type }, isLocked: false, screensCount: f.screens, contextsCount: f.contexts, lastUsed: { type: 'NO_INFORMATION' } }));
export const fakeTrashedRows = (c: Capture) => c.trashed.map((f) => ({ id: f.id, name: f.name, trashedDate: '2026-12-05T00:00:00.000Z' }));
/** The same capture as a JourneyJira (the world of the governed clean-up journey). */
export function journeyJiraOf(c: Capture): JourneyJira {
  const j = new JourneyJira();
  for (const f of c.fields) j.add(Number(f.id.slice(12)), f.name, f.type, { contexts: Array.from({ length: f.contexts }, (_, i) => String(i + 1)), projects: Array.from({ length: f.projects }, (_, i) => String(10000 + i)), screens: Array.from({ length: f.screens }, (_, i) => String(5 + i)) });
  for (const f of c.trashed) j.add(Number(f.id.slice(12)), f.name, 'text', {}, 'TRASHED');
  return j;
}
