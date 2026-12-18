/**
 * Sandbox-to-production configuration DEPLOYMENT: READ-ONLY PLAN (R77 operational execution, requirement XP15 deployment half). PURE: no I/O, no clock (`nowMs` supplied), no write call. EXECUTION IS BLOCKED, deliberately.
 * What this module does: it verifies a SIGNED snapshot collected on the SOURCE site (same checks as a restore: signature of a trusted in-standing key, tenant/application/environment binding, digest, age, COMPLETE datasets, stored
 * descriptor payloads re-hashed) against the SOURCE site's own policy, then READS the TARGET site through the C9 component ports (reads only) and states, per object, whether it is absent on the target, already there, or refused by a
 * precondition. The result is a plan for a person; `executable` is the constant `false` and no function here or elsewhere executes it.
 * Why execution is blocked (recorded in every plan as `blockers`, and in docs/enterprise/OPEXEC_R77.md section 5):
 *   1. A restore verifies a snapshot against THE CURRENT installation (tenant binding is part of the signed digest). A snapshot signed for the source site is correctly REFUSED by the target's C9 restore (SNAPSHOT_CROSS_TENANT);
 *      there is no cross-site attestation scheme, so a source-site signature cannot authorise a write on the target.
 *   2. Descriptor digests are tenant-scoped, so a source object and a target object can never be compared by digest; only presence and precondition on the target are stated.
 *   3. No documented public REST operation that deploys a sandbox to production was found (the platform's sandbox deployment is an administrator feature of the product, beta); UNVERIFIED.
 *   4. The write scopes are not in the shipped manifest.
 * The plan is an input for the platform's own administrator tooling or for separate, individually governed plans on the target; it is never a rollback and never a claim that the sites are equal.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import { configRestoreSpec, verifySnapshotContext, type ConfigRestoreWritePort, type RestoreComponent } from './configRestore';
import type { Json } from './governedWriteEngine';
import { personDataIn } from './governedWriteEngine';
import type { SnapshotPolicy, SnapshotStorePort } from './snapshotProvenance';

export type DeploymentLineStatus = 'ABSENT_ON_TARGET' | 'ALREADY_PRESENT_ON_TARGET' | 'PRECONDITION_FAILED' | 'TARGET_UNREADABLE';
export interface DeploymentLine { readonly ref: string; readonly component: RestoreComponent; readonly status: DeploymentLineStatus; readonly detail: string | null }
export const DEPLOYMENT_BLOCKERS: readonly string[] = Object.freeze([
  'SOURCE_SIGNATURE_BINDS_THE_SOURCE_TENANT_AND_CANNOT_AUTHORISE_A_WRITE_ON_THE_TARGET',
  'DESCRIPTOR_DIGESTS_ARE_TENANT_SCOPED_SO_OBJECTS_ARE_NOT_COMPARABLE_BY_DIGEST_ACROSS_SITES',
  'NO_DOCUMENTED_PUBLIC_REST_OPERATION_FOUND_THAT_DEPLOYS_A_SANDBOX_UNVERIFIED',
  'WRITE_SCOPES_NOT_IN_THE_SHIPPED_MANIFEST',
]);
export interface DeploymentSource { readonly tenantId: string; readonly snapshotId: string; readonly snapshotDigest: string; readonly store: SnapshotStorePort; readonly policy: SnapshotPolicy }
export interface DeploymentPlan {
  readonly schema: 'ft.configDeploymentPlan@1'; readonly executable: false; readonly execution: 'BLOCKED'; readonly blockers: readonly string[]; readonly source: Json; readonly lines: readonly DeploymentLine[];
  readonly summary: Readonly<Record<DeploymentLineStatus, number>>; readonly notice: string; readonly planHash: string;
}
export type DeploymentPlanResult = { readonly ok: true; readonly plan: DeploymentPlan } | { readonly ok: false; readonly code: string; readonly detail?: string };
const NOTICE = 'PLAN ONLY. Nothing was written to the target. This is not a rollback, not a backup and not a claim that the two sites are equal; the source snapshot cannot authorise a write on the target.';

export async function planConfigDeployment(i: { readonly items: readonly unknown[]; readonly source: DeploymentSource; readonly target: ConfigRestoreWritePort; readonly nowMs: number }): Promise<DeploymentPlanResult> {
  const n = configRestoreSpec.normalise({ items: i.items, context: { snapshotId: i.source.snapshotId, snapshotDigest: i.source.snapshotDigest } });
  if ('code' in n) return { ok: false, code: n.code, ...(n.detail ? { detail: n.detail } : {}) };
  if (n.items.length === 0) return { ok: false, code: 'SELECTION_EMPTY' };
  const sourceView: ConfigRestoreWritePort = { ...i.target, snapshots: i.source.store, snapshotPolicy: i.source.policy };   // verification reads the SOURCE store with the SOURCE policy; the target ports are untouched here
  const v = await verifySnapshotContext(sourceView, i.source.tenantId, i.nowMs, n.context ?? null, n.items);
  if ('code' in v) return { ok: false, code: v.code, ...(v.detail ? { detail: v.detail } : {}) };
  const lines: DeploymentLine[] = [];
  for (const it of n.items) {
    const component = (it.change as unknown as { component: RestoreComponent }).component;
    const r = await configRestoreSpec.read(i.target, it);   // a READ port method; this module never references a write method
    if (r.status !== 'OK') { lines.push({ ref: it.ref, component, status: 'TARGET_UNREADABLE', detail: r.status }); continue; }
    if (r.value.exists && configRestoreSpec.isApplied(it, r.value)) { lines.push({ ref: it.ref, component, status: 'ALREADY_PRESENT_ON_TARGET', detail: null }); continue; }
    const pre = r.value.exists ? configRestoreSpec.precondition(it, r.value) : 'TARGET_OBJECT_MISSING';
    lines.push(pre === null ? { ref: it.ref, component, status: 'ABSENT_ON_TARGET', detail: null } : { ref: it.ref, component, status: 'PRECONDITION_FAILED', detail: pre });
  }
  const summary: Record<DeploymentLineStatus, number> = { ABSENT_ON_TARGET: 0, ALREADY_PRESENT_ON_TARGET: 0, PRECONDITION_FAILED: 0, TARGET_UNREADABLE: 0 }; for (const l of lines) summary[l.status] += 1;
  const source: Json = { snapshotId: i.source.snapshotId, snapshotDigest: i.source.snapshotDigest, verified: true, verifiedContext: v.context };
  if (personDataIn({ lines, source })) return { ok: false, code: 'PERSON_DATA_REFUSED' };
  const body = { schema: 'ft.configDeploymentPlan@1' as const, executable: false as const, execution: 'BLOCKED' as const, blockers: DEPLOYMENT_BLOCKERS, source, lines, summary, notice: NOTICE };
  return { ok: true, plan: { ...body, planHash: sha256Hex(canonicalJson(body)) } };
}
