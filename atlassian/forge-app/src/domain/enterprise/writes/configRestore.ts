/**
 * Governed WRITE capability C9 "Backup / restore of configuration" (R77). Domain/planning layer ONLY: status BLOCKED_BY_PERMISSION_DECISION (the union of the component scopes is not in manifest.yml; no variant manifest).
 * Definition (design doc section 1, row C9): "Backup / restore of configuration (XP15) | Composition of C2, C5-C8 from a stored snapshot | union of the above for the chosen object kinds | CRITICAL | A restore is a re-creation, not a rollback; see section 3 rule 9".
 * Section 3 rule 9: "Rollback honesty: restore means re-creation from what was recorded; FirstTry states that it is not a backup and never claims a faithful restore."
 *
 * This slice COMPOSES (reuses, does not copy) the component specs: a restore item wraps one RE-CREATING item of C2 (restore a trashed field), C5 (ADD_GRANT) or C6 (ADD_GROUP_ACTOR), validated and executed by that component's own
 * normaliser, read, precondition, apply and inverse. C7 (not reversible by design) and C8 (reduce-only, no re-creating operation) are excluded. Every plan names the snapshot it claims to restore from (id + digest).
 * NOT implemented: snapshot capture and storage (needs the privacy-reviewed pre-image store, the same owner decision that holds C4) and verification of the digest against any store: the digest is recorded and hash-bound, never checked, and the plan says so.
 */
import { createGovernedEngine, hasOnlyKeys, isPlainObject, BLOCKED_BY_PERMISSION_DECISION, type CapabilitySpec, type Effect, type Json, type Normalised, type TargetImage, type TargetItem } from './governedWriteEngine';
import { permissionSchemeSpec, normalisePermissionItem, type PermissionSchemeWritePort } from './permissionScheme';
import { projectRoleSpec, normaliseRoleItem, type ProjectRoleWritePort } from './projectRoleActors';
import type { FieldRestoreWritePort, PortOutcome } from './writePort';

export const WRITE_CAPABILITY_CONFIG_RESTORE = 'CONFIG_RESTORE' as const;
export const WRITE_FLAG_CONFIG_RESTORE = 'ENTERPRISE_WRITE_CONFIG_RESTORE' as const;
export const RESTORE_MAX_ITEMS_PER_EXECUTION = 3;
export const RESTORE_MAX_ITEMS_PER_DAY = 10;
export const RESTORE_COMPONENTS = Object.freeze(['C2_FIELD', 'C5_PERMISSION', 'C6_ROLE_ACTOR'] as const);
export type RestoreComponent = typeof RESTORE_COMPONENTS[number];
/** One sub-port per component; the write methods are exactly those the components already expose (the field port's `restoreField`, C5 `addGrant`, C6 `addGroupActor` plus the components' removals used only by inverse descriptions). */
export interface ConfigRestoreWritePort { readonly fields: FieldRestoreWritePort; readonly permissions: PermissionSchemeWritePort; readonly roles: ProjectRoleWritePort }
interface RestoreChange { readonly component: RestoreComponent; readonly inner: Json }
const asChange = (i: TargetItem): RestoreChange => i.change as unknown as RestoreChange;
const innerItem = (i: TargetItem): TargetItem => ({ ref: i.ref.slice(i.ref.indexOf(':') + 1), change: asChange(i).inner, label: i.label });
const FIELD_ID = /^customfield_[0-9]{1,10}$/; const SNAP_ID = /^snap_[0-9a-f]{8,64}$/; const HEX64 = /^[0-9a-f]{64}$/;

export const RESTORE_EFFECTS: readonly Effect[] = Object.freeze([
  { code: 'RE_CREATION_NOT_ROLLBACK', status: 'VERIFIED', source: 'DESIGN_R77_S3_RULE9', text: 'A restore re-creates only what the plan lists, from what was recorded. It is not a rollback of everything that changed since, and FirstTry never claims a faithful restore.' },
  { code: 'SNAPSHOT_NOT_VERIFIED', status: 'VERIFIED', source: 'CODE', text: 'The snapshot id and digest in the plan are recorded and hash-bound but NOT checked against any stored snapshot: no snapshot store exists in this slice.' },
  { code: 'COMPONENT_EFFECTS_APPLY', status: 'VERIFIED', source: 'CODE', text: 'Every effect of the component capabilities (field restore, permission grant, project role actor) applies to its items; those lists are part of this acknowledgement.' },
  { code: 'INTERLEAVING_CHANGES', status: 'UNKNOWN', source: null, text: 'Changes made in Jira after the snapshot are not reconciled; a restored object may conflict with later configuration.' },
  { code: 'NOT_A_BACKUP', status: 'VERIFIED', source: null, text: 'FirstTry is not a backup product and holds no copy of the configuration beyond the descriptors in this plan.' },
  ...permissionSchemeSpec.effects.filter((e) => e.code !== 'NOT_A_BACKUP').map((e) => ({ ...e, code: `C5_${e.code}` })),
  ...projectRoleSpec.effects.filter((e) => e.code !== 'NOT_A_BACKUP').map((e) => ({ ...e, code: `C6_${e.code}` })),
] as const);

function normaliseRestoreItem(raw: unknown): { ok: true; item: TargetItem } | { ok: false; code: string } {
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
const subSpec = (c: RestoreComponent) => (c === 'C5_PERMISSION' ? permissionSchemeSpec : c === 'C6_ROLE_ACTOR' ? projectRoleSpec : null);

const spec: CapabilitySpec<ConfigRestoreWritePort> = {
  capability: WRITE_CAPABILITY_CONFIG_RESTORE, keyStem: 'ConfigRestore', flag: WRITE_FLAG_CONFIG_RESTORE, auditPrefix: 'WRITE_CONFIG_RESTORE', nounPlural: 'configuration objects to re-create', risk: 'CRITICAL',
  capPerExecution: RESTORE_MAX_ITEMS_PER_EXECUTION, capPerDay: RESTORE_MAX_ITEMS_PER_DAY, effects: RESTORE_EFFECTS,
  scopes: { status: BLOCKED_BY_PERMISSION_DECISION, write: ['write:field:jira', ...permissionSchemeSpec.scopes.write.filter((s) => s.startsWith('write:')), ...projectRoleSpec.scopes.write], read: ['UNVERIFIED_SET: union of the component read scopes'], rejectedClassic: ['manage:jira-configuration', 'manage:jira-project'], note: 'Union of the component scopes for the chosen kinds; none is in manifest.yml; no variant manifest exists.' },
  rollbackStatement: 'A restore is a re-creation, not a rollback (design doc section 3 rule 9). The inverse of each re-created object is the component capability\'s own inverse, run as a new governed plan. FirstTry is not a backup and never claims a faithful restore.',
  normalise(raw: unknown): Normalised {
    const o = raw as { items: readonly unknown[]; context?: unknown }; const cx = o.context;
    if (!isPlainObject(cx) || !hasOnlyKeys(cx, ['snapshotId', 'snapshotDigest'])) return { ok: false, code: 'SNAPSHOT_REFERENCE_REQUIRED' };
    if (typeof cx.snapshotId !== 'string' || !SNAP_ID.test(cx.snapshotId) || typeof cx.snapshotDigest !== 'string' || !HEX64.test(cx.snapshotDigest)) return { ok: false, code: 'SNAPSHOT_REFERENCE_INVALID' };
    const items: TargetItem[] = []; for (const r of o.items) { const n = normaliseRestoreItem(r); if ('code' in n) return { ok: false, code: n.code }; items.push(n.item); }
    return { ok: true, items, context: { snapshotId: cx.snapshotId, snapshotDigest: cx.snapshotDigest, digestVerifiedAgainstStore: false, kind: 'RECREATION_NOT_ROLLBACK' } };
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
    if (c.component === 'C2_FIELD') { const id = (c.inner as { fieldId: string }).fieldId; return { operation: 'TRASH_FIELD', jiraOperation: `POST /rest/api/3/field/${id}/trash`, requiresScope: 'delete:field:jira (capability C3: its own plan)', manualAlternative: 'A Jira administrator moves the field to the trash in Settings > Issues > Custom fields.', verifyBy: `GET /rest/api/3/field/search?id=${id} no longer lists the field` }; }
    return subSpec(c.component)!.inverse(innerItem(item));
  },
};
export const configRestoreEngine = createGovernedEngine(spec);
export { spec as configRestoreSpec };
