/**
 * Governed WRITE capability C9 "Backup / restore of configuration" (R77). Domain/planning layer ONLY: status BLOCKED_BY_PERMISSION_DECISION (the union of the component scopes is not in manifest.yml; no variant manifest).
 * Definition (design doc section 1, row C9): "Backup / restore of configuration (XP15) | Composition of C2, C5-C8 from a stored snapshot | union of the above for the chosen object kinds | CRITICAL | A restore is a re-creation, not a rollback; see section 3 rule 9".
 * Section 3 rule 9: "Rollback honesty: restore means re-creation from what was recorded; FirstTry states that it is not a backup and never claims a faithful restore."
 *
 * This slice COMPOSES (reuses, does not copy) the component specs: a restore item wraps one RE-CREATING item of C2 (restore a trashed field), C5 (ADD_GRANT) or C6 (ADD_GROUP_ACTOR), validated and executed by that component's own
 * normaliser, read, precondition, apply and inverse. C7 (not reversible by design) and C8 (reduce-only, no re-creating operation) are excluded. Every plan names the snapshot it claims to restore from (id + digest).
 * VERIFIED SNAPSHOT PROVENANCE (owner directive A): a plan is refused unless its named snapshot is loaded from the snapshot store port and passes snapshotProvenance.ts (missing, digest mismatch, other installation, a restore
 * dataset not COMPLETE, older than the configured maximum age, person data, an object or descriptor the snapshot did not record). The check runs before any Jira read at proposal and AGAIN at execution (engine hook `verifyContext`).
 * NOT implemented: snapshot COLLECTION and the storage adapter (the port and the verifier are the domain contract; no store exists), so no restore can be proposed outside tests: the capability fails closed.
 */
import { createGovernedEngine, hasOnlyKeys, isPlainObject, BLOCKED_BY_PERMISSION_DECISION, type CapabilitySpec, type Effect, type Json, type Normalised, type TargetImage, type TargetItem } from './governedWriteEngine';
import { permissionSchemeSpec, normalisePermissionItem, type PermissionSchemeWritePort } from './permissionScheme';
import { projectRoleSpec, normaliseRoleItem, type ProjectRoleWritePort } from './projectRoleActors';
import type { FieldRestoreWritePort, PortOutcome } from './writePort';
import { descriptorDigestOf, loadAndVerifySnapshot, type SnapshotRef, type SnapshotPolicy, type SnapshotRequirement, type SnapshotStorePort } from './snapshotProvenance';
import { scopeDigestOf } from '../auditEvent';
import { assessRestoreAccess, type AccessItem, type RestoreAccessPort } from './restoreAccessSafety';
import { platformWrites } from '../../../shared/writeAdapter';

export const WRITE_CAPABILITY_CONFIG_RESTORE = 'CONFIG_RESTORE' as const;
export const WRITE_FLAG_CONFIG_RESTORE = 'ENTERPRISE_WRITE_CONFIG_RESTORE' as const;
export const RESTORE_MAX_ITEMS_PER_EXECUTION = 3;
export const RESTORE_MAX_ITEMS_PER_DAY = 10;
export const RESTORE_COMPONENTS = Object.freeze(['C2_FIELD', 'C5_PERMISSION', 'C6_ROLE_ACTOR'] as const);
export type RestoreComponent = typeof RESTORE_COMPONENTS[number];
/** One sub-port per component; the write methods are exactly those the components already expose (the field port's `restoreField`, C5 `addGrant`, C6 `addGroupActor` plus the components' removals used only by inverse descriptions). */
export interface ConfigRestoreWritePort {
  readonly fields: FieldRestoreWritePort; readonly permissions: PermissionSchemeWritePort; readonly roles: ProjectRoleWritePort;
  /** Read-only snapshot store port and the installation's snapshot policy (maximum age, trusted fingerprints, key history, environment; a valid trusted signature is always required). A missing or invalid policy refuses every plan (SNAPSHOT_POLICY_INVALID). */
  readonly snapshots: SnapshotStorePort; readonly snapshotPolicy: SnapshotPolicy;
  /** Current-authorisation port (restoreAccessSafety.ts). Required, fail closed, whenever the plan re-creates a permission grant or a role actor: a historical snapshot never proves present authorisation. */
  readonly access?: RestoreAccessPort;
}
/** The snapshot dataset each re-creating component depends on. A restore of an object needs its dataset COMPLETE: absence from a partial dataset proves nothing. */
export const RESTORE_DATASET_OF: Readonly<Record<RestoreComponent, string>> = Object.freeze({ C2_FIELD: 'fields', C5_PERMISSION: 'permissionSchemes', C6_ROLE_ACTOR: 'projectRoleActors' });
interface RestoreChange { readonly component: RestoreComponent; readonly inner: Json }
export const asChange = (i: TargetItem): RestoreChange => i.change as unknown as RestoreChange;
const innerItem = (i: TargetItem): TargetItem => ({ ref: i.ref.slice(i.ref.indexOf(':') + 1), change: asChange(i).inner, label: i.label });
const FIELD_ID = /^customfield_[0-9]{1,10}$/; const SNAP_ID = /^snap_[0-9a-f]{8,64}$/; const HEX64 = /^[0-9a-f]{64}$/;

export const RESTORE_EFFECTS: readonly Effect[] = Object.freeze([
  { code: 'RE_CREATION_NOT_ROLLBACK', status: 'VERIFIED', source: 'DESIGN_R77_S3_RULE9', text: 'A restore re-creates only what the plan lists, from what was recorded. It is not a rollback of everything that changed since, and FirstTry never claims a faithful restore.' },
  { code: 'SNAPSHOT_PROVENANCE_VERIFIED', status: 'VERIFIED', source: 'CODE', text: 'The named snapshot was loaded from the snapshot store and verified before this plan was made and again before execution: it belongs to this installation, application and environment, carries a valid signature of a trusted key that was in good standing when it was collected, hashes to the digest named here, is not older than the configured maximum age (default 24 hours; older ones need the separate historical-recovery workflow), holds no person data, every dataset this restore depends on is COMPLETE, and every object to re-create, its recorded dependencies and its stored descriptor payload (re-hashed against the sealed digest) were present.' },
  { code: 'SNAPSHOT_ORIGIN', status: 'UNKNOWN', source: null, text: platformWrites.configRestore.effects.snapshotOrigin },
  { code: 'COMPONENT_EFFECTS_APPLY', status: 'VERIFIED', source: 'CODE', text: 'Every effect of the component capabilities (field restore, permission grant, project role actor) applies to its items; those lists are part of this acknowledgement.' },
  { code: 'INTERLEAVING_CHANGES', status: 'UNKNOWN', source: null, text: platformWrites.configRestore.effects.interleavingChanges },
  { code: 'HISTORICAL_SNAPSHOT_NOT_AUTHORISATION', status: 'VERIFIED', source: 'CODE', text: 'The snapshot proves what the configuration WAS, not that this access is acceptable NOW. Before a grant or role actor is re-created the installation\'s current restore-access policy, the current existence of the holder and the acting administrator\'s current right are read and recorded in the plan; if any of them changes before execution the run is refused.' },
  { code: 'EFFECTIVE_ACCESS_NOT_FULLY_KNOWN', status: 'UNKNOWN', source: null, text: 'Current group membership is not read, so who would gain access is not established. The projects that use the scheme ARE read live and recorded in the plan (a changed or incomplete answer refuses the run). Treat the blast radius of a grant as every one of those projects and every current member of its holder.' },
  { code: 'NOT_A_BACKUP', status: 'VERIFIED', source: null, text: 'FirstTry is not a backup product and holds no copy of the configuration beyond the descriptors in this plan.' },
  ...permissionSchemeSpec.effects.filter((e) => e.code !== 'NOT_A_BACKUP').map((e) => ({ ...e, code: `C5_${e.code}` })),
  ...projectRoleSpec.effects.filter((e) => e.code !== 'NOT_A_BACKUP').map((e) => ({ ...e, code: `C6_${e.code}` })),
] as const);

/** Shared normaliser of ONE re-creating item (exported: the target-side change plan validates its source and target items with the very same rules). */
export function normaliseRestoreItem(raw: unknown): { ok: true; item: TargetItem } | { ok: false; code: string } {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, ['component', 'item'])) return { ok: false, code: 'ITEM_INVALID' };
  const c = raw.component as RestoreComponent; if (!(RESTORE_COMPONENTS as readonly unknown[]).includes(c)) return { ok: false, code: 'COMPONENT_UNSUPPORTED' };
  if (c === 'C2_FIELD') {
    if (!isPlainObject(raw.item) || !hasOnlyKeys(raw.item, ['fieldId']) || typeof raw.item.fieldId !== 'string' || !FIELD_ID.test(raw.item.fieldId)) return { ok: false, code: 'FIELD_ID_INVALID' };
    return { ok: true, item: { ref: `C2_FIELD:field:${raw.item.fieldId}`, change: { component: c, inner: { fieldId: raw.item.fieldId } }, label: '' } };
  }
  if (c === 'C5_PERMISSION') {
    if (isPlainObject(raw.item) && raw.item.op !== 'ADD_GRANT') return { ok: false, code: 'RESTORE_RECREATES_ONLY' };   // a restore never removes
    const n = normalisePermissionItem(raw.item); if ('code' in n) return n; return { ok: true, item: { ref: `${c}:${n.item.ref}`, change: { component: c, inner: n.item.change }, label: '' } };
  }
  if (isPlainObject(raw.item) && raw.item.op !== 'ADD_GROUP_ACTOR') return { ok: false, code: 'RESTORE_RECREATES_ONLY' };
  const n = normaliseRoleItem(raw.item); if ('code' in n) return n; return { ok: true, item: { ref: `${c}:${n.item.ref}`, change: { component: c, inner: n.item.change }, label: '' } };
}
/** The access-relevant view of an item (grants and role actors only; a field restore grants no access). Exported for the target-side change plan, which applies the same rule. */
export function accessItemOf(i: TargetItem): AccessItem[] {
  const c = asChange(i); if (c.component === 'C2_FIELD') return [];
  if (c.component === 'C5_PERMISSION') { const g = (c.inner as { grant: { permission: string; holder: { type: 'group' | 'projectRole' | 'applicationRole'; parameter: string } } }).grant; return [{ ref: i.ref, component: c.component, permission: g.permission, schemeId: String((c.inner as { schemeId?: unknown }).schemeId ?? ''), holder: { kind: g.holder.type, parameter: g.holder.parameter } }]; }
  return [{ ref: i.ref, component: c.component, permission: null, holder: { kind: 'group', parameter: (c.inner as { groupId: string }).groupId } }];
}
const subSpec = (c: RestoreComponent) => (c === 'C5_PERMISSION' ? permissionSchemeSpec : c === 'C6_ROLE_ACTOR' ? projectRoleSpec : null);

/** Snapshot half of the context check (provenance of the named snapshot, nothing about present authorisation). Also used by the read-only deployment plan, which verifies a SOURCE-site snapshot with the source site's store and policy. */
export async function verifySnapshotContext(port: Pick<ConfigRestoreWritePort, 'snapshots' | 'snapshotPolicy'>, tenantId: string, nowMs: number, context: Json, items: readonly TargetItem[]): Promise<{ readonly ok: true; readonly context: Json } | { readonly ok: false; readonly code: string; readonly detail?: string }> {
    const cx = context as { snapshotId: string; snapshotDigest: string }; const scope = scopeDigestOf(tenantId); const byDataset = new Map<string, SnapshotRef[]>();
    for (const it of items) { const ds = RESTORE_DATASET_OF[asChange(it).component]; const list = byDataset.get(ds) ?? []; list.push({ ref: it.ref, descriptorDigest: descriptorDigestOf(scope, it.ref, asChange(it).inner) }); byDataset.set(ds, list); }
    const requirements: SnapshotRequirement[] = [...byDataset.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([datasetId, objects]) => ({ datasetId, objects }));
    const v = await loadAndVerifySnapshot(port.snapshots, { tenantId, snapshotId: cx.snapshotId, snapshotDigest: cx.snapshotDigest, nowMs, policy: port.snapshotPolicy, requirements });
    if ('code' in v) return v.detail === undefined ? { ok: false, code: v.code } : { ok: false, code: v.code, detail: v.detail };
    const e = v.evidence;
    return { ok: true, context: { snapshotId: cx.snapshotId, snapshotDigest: cx.snapshotDigest, digestVerifiedAgainstStore: true, kind: 'RECREATION_NOT_ROLLBACK',
      snapshot: { collectedAtUtc: e.collectedAtUtc, runId: e.runId, provenance: e.provenance, signature: e.signature, signerKeyId: e.signerKeyId, keyStanding: e.keyStanding, environment: e.environment, application: e.application, objectsMatched: e.objectsMatched, coverage: Object.fromEntries(requirements.map((q) => [q.datasetId, e.coverage[q.datasetId]])) } } };
}

const spec: CapabilitySpec<ConfigRestoreWritePort> = {
  capability: WRITE_CAPABILITY_CONFIG_RESTORE, keyStem: 'ConfigRestore', flag: WRITE_FLAG_CONFIG_RESTORE, auditPrefix: 'WRITE_CONFIG_RESTORE', nounPlural: 'configuration objects to re-create', risk: 'CRITICAL',
  capPerExecution: RESTORE_MAX_ITEMS_PER_EXECUTION, capPerDay: RESTORE_MAX_ITEMS_PER_DAY, effects: RESTORE_EFFECTS,
  scopes: { status: BLOCKED_BY_PERMISSION_DECISION, write: [platformWrites.trashField.restoreWriteScope, ...permissionSchemeSpec.scopes.write.filter((s) => s.startsWith('write:')), ...projectRoleSpec.scopes.write], read: ['UNVERIFIED_SET: union of the component read scopes'], rejectedClassic: platformWrites.configRestore.rejectedClassic, note: 'Union of the component scopes for the chosen kinds; none is in manifest.yml; no variant manifest exists.' },
  rollbackStatement: 'A restore is a re-creation, not a rollback (design doc section 3 rule 9). The inverse of each re-created object is the component capability\'s own inverse, run as a new governed plan. FirstTry is not a backup and never claims a faithful restore.',
  normalise(raw: unknown): Normalised {
    const o = raw as { items: readonly unknown[]; context?: unknown }; const cx = o.context;
    if (!isPlainObject(cx) || !hasOnlyKeys(cx, ['snapshotId', 'snapshotDigest'])) return { ok: false, code: 'SNAPSHOT_REFERENCE_REQUIRED' };
    if (typeof cx.snapshotId !== 'string' || !SNAP_ID.test(cx.snapshotId) || typeof cx.snapshotDigest !== 'string' || !HEX64.test(cx.snapshotDigest)) return { ok: false, code: 'SNAPSHOT_REFERENCE_INVALID' };
    const items: TargetItem[] = []; for (const r of o.items) { const n = normaliseRestoreItem(r); if ('code' in n) return { ok: false, code: n.code }; items.push(n.item); }
    return { ok: true, items, context: { snapshotId: cx.snapshotId, snapshotDigest: cx.snapshotDigest, digestVerifiedAgainstStore: false, kind: 'RECREATION_NOT_ROLLBACK' } };
  },
  async verifyContext(port, tenantId, nowMs, context, items) {
    const snap = await verifySnapshotContext(port, tenantId, nowMs, context, items); if ('code' in snap) return snap;
    const acc = await assessRestoreAccess(port.access, items.flatMap((it) => accessItemOf(it)));   // a historical snapshot is not present authorisation
    if ('code' in acc) return acc.detail === undefined ? { ok: false, code: acc.code } : { ok: false, code: acc.code, detail: acc.detail };
    return { ok: true, context: { ...(snap.context as Record<string, Json>), access: acc.context } };
  },
  async read(port, item): Promise<PortOutcome<TargetImage>> {
    const c = asChange(item);
    if (c.component === 'C2_FIELD') { const id = (c.inner as { fieldId: string }).fieldId; const r = await port.fields.readField(id); if (r.status !== 'OK') return r; return { status: 'OK', value: { exists: r.value.state !== 'ABSENT', label: r.value.name, image: { state: r.value.state } } }; }
    if (c.component === 'C5_PERMISSION') return permissionSchemeSpec.read(port.permissions, innerItem(item));
    return projectRoleSpec.read(port.roles, innerItem(item));
  },
  precondition(item, live): string | null {
    const c = asChange(item); if (c.component === 'C2_FIELD') return (live.image as { state: string }).state === 'TRASHED' ? null : 'FIELD_NOT_TRASHED';
    return subSpec(c.component)!.precondition(innerItem(item), live);
  },
  isApplied(item, live): boolean { const c = asChange(item); return c.component === 'C2_FIELD' ? (live.image as { state: string }).state === 'ACTIVE' : subSpec(c.component)!.isApplied(innerItem(item), live); },
  apply(port, item, key): Promise<PortOutcome<null>> {
    const c = asChange(item);
    if (c.component === 'C2_FIELD') return port.fields.restoreField((c.inner as { fieldId: string }).fieldId, key);
    return c.component === 'C5_PERMISSION' ? permissionSchemeSpec.apply(port.permissions, innerItem(item), key) : projectRoleSpec.apply(port.roles, innerItem(item), key);
  },
  inverse(item) {
    const c = asChange(item);
    if (c.component === 'C2_FIELD') { const id = (c.inner as { fieldId: string }).fieldId; return platformWrites.trashField.trashInverse(id); }
    return subSpec(c.component)!.inverse(innerItem(item));
  },
};
export const configRestoreEngine = createGovernedEngine(spec);
export { spec as configRestoreSpec };
