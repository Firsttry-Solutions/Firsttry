/**
 * TARGET-SIDE CHANGE PLAN (R77 operational execution, cross-environment design; capability TARGET_CHANGE, default OFF). Applies configuration that a SOURCE site's signed snapshot RECORDS onto a DIFFERENT target site,
 * but only as a separately authorised, individually executed list of changes on the target. Governed by the same engine as every other write (propose -> independent approval -> dry run -> confirmed execute -> read-back verify -> audit).
 *   SOURCE EVIDENCE IS PROVENANCE, NEVER AUTHORITY. The source snapshot is verified with the SOURCE site's own store and policy (signature of a trusted in-standing key, tenant/application/environment binding, digest, age, COMPLETE
 *   datasets, stored descriptors re-hashed; a cross-tenant or cross-environment snapshot is still refused by those checks). That proves what the source configuration WAS. It authorises nothing on the target: authority is (1) the
 *   installation's TARGET-side restore-access policy (current), (2) the TARGET holder still existing now, (3) the acting administrator's CURRENT right on the target, (4) an INDEPENDENT approval by a different administrator of THIS
 *   target installation, bound to the plan hash, which covers the explicit mapping, the source digest and the target scope, (5) the target's own live state, read at proposal and again at execution (drift refuses), (6) the kill switch.
 * EXPLICIT OBJECT MAPPING. Every item names the source object (as recorded) AND the target object (as it must exist on the target). Nothing is matched by name, id or "looks the same". A mapping may change object identifiers (scheme,
 * project key, role id, group) but never the permission key or the holder kind of a grant (MAPPING_CHANGES_PERMISSION / MAPPING_CHANGES_HOLDER_KIND): a mapping is never an escalation.
 * Supported: re-creating one permission grant (C5) or one group role actor (C6) per item, ADD only. Not supported (refused): fields (a field restore needs the same id on the same site), removals, person grants/actors, any operation
 * with no documented single-object API. Not atomic, no automated rollback, not a claim that the sites are equal; nothing here is a migration or a deployment of a sandbox.
 */
import { createGovernedEngine, hasOnlyKeys, isPlainObject, BLOCKED_BY_PERMISSION_DECISION, type CapabilitySpec, type Json, type Normalised, type TargetImage, type TargetItem } from './governedWriteEngine';
import { permissionSchemeSpec, type PermissionSchemeWritePort } from './permissionScheme';
import { projectRoleSpec, type ProjectRoleWritePort } from './projectRoleActors';
import type { PortOutcome } from './writePort';
import { accessItemOf, asChange, normaliseRestoreItem, verifySnapshotContext, RESTORE_EFFECTS } from './configRestore';
import { assessRestoreAccess, type RestoreAccessPort } from './restoreAccessSafety';
import type { SnapshotPolicy, SnapshotStorePort } from './snapshotProvenance';
import { scopeDigestOf } from '../auditEvent';
import { canonicalJson, sha256Hex } from '../canonical';

export const WRITE_CAPABILITY_TARGET_CHANGE = 'TARGET_CHANGE' as const;
export const WRITE_FLAG_TARGET_CHANGE = 'ENTERPRISE_WRITE_TARGET_CHANGE' as const;
export const TARGET_MAX_ITEMS_PER_EXECUTION = 3;
export const TARGET_MAX_ITEMS_PER_DAY = 10;
export const TARGET_COMPONENTS = Object.freeze(['C5_PERMISSION', 'C6_ROLE_ACTOR'] as const);
type TargetComponent = typeof TARGET_COMPONENTS[number];
/** The SOURCE site as this installation is wired to see it: its tenant, its snapshot store and ITS snapshot policy. Configured by the installation, never by the caller of a proposal. */
export interface TargetChangeSource { readonly tenantId: string; readonly snapshots: SnapshotStorePort; readonly snapshotPolicy: SnapshotPolicy }
export interface TargetChangeWritePort {
  readonly permissions: PermissionSchemeWritePort; readonly roles: ProjectRoleWritePort;
  /** The TARGET installation's current-authorisation port (required; fail closed). */
  readonly access?: RestoreAccessPort;
  /** Read-only view of the source snapshot store (required; fail closed). The engine's own tenant is the TARGET. */
  readonly source?: TargetChangeSource;
}
interface MappedChange { readonly component: TargetComponent; readonly sourceRef: string; readonly source: Json; readonly target: Json }
const SNAP_ID = /^snap_[0-9a-f]{8,64}$/; const HEX64 = /^[0-9a-f]{64}$/;
const mapped = (i: TargetItem): MappedChange => i.change as unknown as MappedChange;

export const TARGET_EFFECTS = Object.freeze([
  { code: 'SOURCE_EVIDENCE_IS_PROVENANCE_ONLY', status: 'VERIFIED', source: 'CODE', text: 'The source snapshot proves what the SOURCE configuration was. It does not authorise any write on the target: authority here is the target administrator\'s independent approval of this exact plan, the current target policy, the current target holder and the acting administrator\'s current right.' },
  { code: 'EXPLICIT_MAPPING_ONLY', status: 'VERIFIED', source: 'CODE', text: 'Every target object is named in the plan next to the source object it stands for; nothing is matched by name or id. A mapping never changes the permission key or the holder kind of a grant.' },
  { code: 'TARGET_STATE_READ_NOT_ASSUMED', status: 'VERIFIED', source: 'CODE', text: 'The target object is read at proposal and again at execution; a change in the target since the plan was made refuses the run. The result of each item is verified by reading the target again.' },
  { code: 'NOT_A_MIGRATION', status: 'VERIFIED', source: null, text: 'This applies the listed items only. It is not a migration or deployment of a sandbox, it does not make the two sites equal, it is not atomic and it has no automated rollback.' },
  ...RESTORE_EFFECTS.filter((e) => e.code === 'HISTORICAL_SNAPSHOT_NOT_AUTHORISATION' || e.code === 'EFFECTIVE_ACCESS_NOT_FULLY_KNOWN' || e.code === 'INTERLEAVING_CHANGES' || e.code === 'NOT_A_BACKUP' || e.code.startsWith('C5_') || e.code.startsWith('C6_')),
] as const);

function normaliseMapped(raw: unknown): { ok: true; item: TargetItem } | { ok: false; code: string } {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, ['component', 'source', 'target'])) return { ok: false, code: 'MAPPING_INVALID' };
  const c = raw.component as TargetComponent; if (!(TARGET_COMPONENTS as readonly unknown[]).includes(c)) return { ok: false, code: 'COMPONENT_UNSUPPORTED' };
  const s = normaliseRestoreItem({ component: c, item: raw.source }); if ('code' in s) return { ok: false, code: s.code };
  const t = normaliseRestoreItem({ component: c, item: raw.target }); if ('code' in t) return { ok: false, code: t.code };
  const sc = asChange(s.item).inner as Record<string, unknown>, tc = asChange(t.item).inner as Record<string, unknown>;
  if (c === 'C5_PERMISSION') {
    const sg = sc.grant as { permission: string; holder: { type: string } }, tg = tc.grant as { permission: string; holder: { type: string } };
    if (sg.permission !== tg.permission) return { ok: false, code: 'MAPPING_CHANGES_PERMISSION' }; if (sg.holder.type !== tg.holder.type) return { ok: false, code: 'MAPPING_CHANGES_HOLDER_KIND' };
  }
  const targetRef = t.item.ref.slice(t.item.ref.indexOf(':') + 1);
  return { ok: true, item: { ref: `TARGET:${c}:${targetRef}`, change: { component: c, sourceRef: s.item.ref, source: asChange(s.item).inner, target: asChange(t.item).inner } as unknown as Json, label: '' } };
}
/** The items as the SOURCE snapshot knows them (verified against the source store) and as the TARGET plan will execute them. */
const sourceItems = (items: readonly TargetItem[]): TargetItem[] => items.map((i) => ({ ref: mapped(i).sourceRef, change: { component: mapped(i).component, inner: mapped(i).source } as unknown as Json, label: '' }));
const targetItems = (items: readonly TargetItem[]): TargetItem[] => items.map((i) => ({ ref: i.ref.slice('TARGET:'.length), change: { component: mapped(i).component, inner: mapped(i).target } as unknown as Json, label: '' }));
const innerOf = (i: TargetItem): TargetItem => { const m = mapped(i); const ref = i.ref.slice('TARGET:'.length); return { ref: ref.slice(ref.indexOf(':') + 1), change: m.target, label: '' }; };
const subSpec = (c: TargetComponent) => (c === 'C5_PERMISSION' ? permissionSchemeSpec : projectRoleSpec);
const fail = (code: string, detail?: string) => (detail === undefined ? { ok: false as const, code } : { ok: false as const, code, detail });

const spec: CapabilitySpec<TargetChangeWritePort> = {
  capability: WRITE_CAPABILITY_TARGET_CHANGE, keyStem: 'TargetChange', flag: WRITE_FLAG_TARGET_CHANGE, auditPrefix: 'WRITE_TARGET_CHANGE', nounPlural: 'mapped target objects to re-create', risk: 'CRITICAL',
  capPerExecution: TARGET_MAX_ITEMS_PER_EXECUTION, capPerDay: TARGET_MAX_ITEMS_PER_DAY, effects: TARGET_EFFECTS,
  scopes: { status: BLOCKED_BY_PERMISSION_DECISION, write: [...permissionSchemeSpec.scopes.write.filter((s) => s.startsWith('write:')), ...projectRoleSpec.scopes.write], read: ['UNVERIFIED_SET: union of the component read scopes'], rejectedClassic: [], note: 'Same component scopes as the permission and role capabilities; NOT in the shipped manifest; only the non-shipped variant manifest names them.' },
  rollbackStatement: 'Not a rollback, not a migration. The inverse of each applied item is the component capability\'s own inverse, run as a new governed plan on the target. FirstTry never claims the two sites are equal.',
  normalise(raw: unknown): Normalised {
    const o = raw as { items: readonly unknown[]; context?: unknown }; const cx = o.context;
    if (!isPlainObject(cx) || !hasOnlyKeys(cx, ['snapshotId', 'snapshotDigest'])) return { ok: false, code: 'SNAPSHOT_REFERENCE_REQUIRED' };
    if (typeof cx.snapshotId !== 'string' || !SNAP_ID.test(cx.snapshotId) || typeof cx.snapshotDigest !== 'string' || !HEX64.test(cx.snapshotDigest)) return { ok: false, code: 'SNAPSHOT_REFERENCE_INVALID' };
    if (o.items.length === 0) return { ok: false, code: 'MAPPING_REQUIRED' };
    const items: TargetItem[] = []; const seen = new Set<string>();
    for (const r of o.items) { const n = normaliseMapped(r); if ('code' in n) return { ok: false, code: n.code }; if (seen.has(n.item.ref)) return { ok: false, code: 'MAPPING_DUPLICATE_TARGET' }; seen.add(n.item.ref); items.push(n.item); }
    return { ok: true, items, context: { snapshotId: cx.snapshotId, snapshotDigest: cx.snapshotDigest, digestVerifiedAgainstStore: false, kind: 'TARGET_SIDE_CHANGE_NOT_MIGRATION' } };
  },
  async verifyContext(port, tenantId, nowMs, context, items) {
    const src = port.source; if (!src) return fail('SOURCE_VIEW_UNAVAILABLE');
    const sourceScope = scopeDigestOf(src.tenantId), targetScope = scopeDigestOf(tenantId);
    if (sourceScope === targetScope) return fail('SOURCE_IS_TARGET');   // a same-site snapshot is the restore capability's business, not a cross-environment change
    const snap = await verifySnapshotContext({ snapshots: src.snapshots, snapshotPolicy: src.snapshotPolicy }, src.tenantId, nowMs, context, sourceItems(items));
    if ('code' in snap) return snap.detail === undefined ? fail(snap.code) : fail(snap.code, snap.detail);
    const acc = await assessRestoreAccess(port.access, targetItems(items).flatMap((it) => accessItemOf(it)));   // TARGET policy, TARGET holder, TARGET authority, now
    if ('code' in acc) return acc.detail === undefined ? fail(acc.code) : fail(acc.code, acc.detail);
    const mappingDigest = sha256Hex(canonicalJson(items.map((i) => ({ ref: i.ref, change: i.change })) as unknown as Json));
    return { ok: true, context: { ...(snap.context as Record<string, Json>), kind: 'TARGET_SIDE_CHANGE_NOT_MIGRATION', sourceScope, targetScope, mappingDigest, sourceEvidenceRole: 'PROVENANCE_ONLY', authority: 'TARGET_SIDE_INDEPENDENT_APPROVAL_REQUIRED', access: acc.context } };
  },
  async read(port, item): Promise<PortOutcome<TargetImage>> { const c = mapped(item).component; return c === 'C5_PERMISSION' ? permissionSchemeSpec.read(port.permissions, innerOf(item)) : projectRoleSpec.read(port.roles, innerOf(item)); },
  precondition(item, live): string | null { return subSpec(mapped(item).component).precondition(innerOf(item), live); },
  isApplied(item, live): boolean { return subSpec(mapped(item).component).isApplied(innerOf(item), live); },
  apply(port, item, key): Promise<PortOutcome<null>> { const c = mapped(item).component; return c === 'C5_PERMISSION' ? permissionSchemeSpec.apply(port.permissions, innerOf(item), key) : projectRoleSpec.apply(port.roles, innerOf(item), key); },
  inverse(item) { return subSpec(mapped(item).component).inverse(innerOf(item)); },
};
export const targetChangeEngine = createGovernedEngine(spec);
export { spec as targetChangeSpec };
