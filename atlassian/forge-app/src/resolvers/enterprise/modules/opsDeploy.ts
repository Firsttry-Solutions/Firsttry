/**
 * opsDeployModule (R77 OPS-DEPLOY): the cross-environment DEPLOYMENT customer journey, ten administrator keys over the existing TARGET_CHANGE engine (no new engine), on the same journey kit as restore, removal and recertification:
 * collect (what is and is not supported; with a mapping: a read of the TARGET object now) -> propose (an EXPLICIT mapping source object -> target object, bound to a SIGNED snapshot of the SOURCE site) -> approve (a DIFFERENT
 * administrator of THIS target installation, bound to the plan hash, which covers the mapping, the source digest and the target scope) -> execute (dry run by default; one ADD per plan; confirmation; kill switch) -> verify (an
 * independent fresh read of the TARGET object) -> monitor (recurrence).
 *   SOURCE EVIDENCE IS PROVENANCE, NEVER AUTHORITY. The source snapshot proves what the source configuration WAS; every authority check is the target's own and current (policy, holder, administrator right, approval, live state, switch).
 *   COMPARISON IS NOT MIGRATION. Seeing what differs between two sites, or applying one item, is not a migration, not a deployment and not a claim that the sites are equal. Atlassian's own sandbox deployment may cover part of this
 *   need; FirstTry has NOT verified what it covers (UNVERIFIED), so check it before relying on this journey for anything beyond the items listed here.
 * The target state is read complete-or-UNKNOWN: an unreadable object is reported UNKNOWN and refuses the proposal; it is never assumed absent. DEFAULT OFF, NOT WIRED in production (`deps.opsDeploy` is never set by the Forge shell).
 */
import { buildRecommendation, countsAsRemediation, isFail } from '../../../domain/enterprise/opintel/controlEngine';
import { DEPLOY_OPS, DEPLOY_UNSUPPORTED, changeOfMapping, itemOfDeployRecommendation } from '../../../domain/enterprise/opintel/deployItems';
import { itemOk, readPresence, type EngineItem, type PresencePort } from '../../../domain/enterprise/opintel/journeyItems';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { targetChangeEngine, WRITE_FLAG_TARGET_CHANGE, TARGET_COMPONENTS, type TargetChangeWritePort } from '../../../domain/enterprise/writes/targetChange';
import { listRecommendations } from '../../../infra/enterprise/opintelStore';
import { bad, buildJourneyModule, contextOf, lapseClassTable, nowUtc, ok, payloadOf, str, type JourneyDriver, type JourneyWiring, type Json } from './journeyKit';
import type { EnterpriseHandler, EnterpriseResolverModule } from '../registry';

const HEX64 = /^[0-9a-f]{64}$/;
export const DEPLOY_COPY = Object.freeze({
  comparison: 'Comparison is not migration. Seeing what differs between two sites, or applying the items listed here one at a time, is not a migration or a deployment, and it does not make the two sites equal.',
  native: 'Atlassian\'s own sandbox deployment may cover part of this need. FirstTry has not verified what it covers (UNVERIFIED): check it before relying on this journey for anything beyond the items listed here.',
  provenance: 'The source snapshot proves what the SOURCE configuration was. It authorises nothing on the target: authority is the target administrators\' independent approval of this exact plan and the target\'s own current state.',
});
export type TargetState = { readonly status: 'ABSENT' | 'PRESENT' | 'CONTAINER_MISSING' | 'UNKNOWN'; readonly reason?: string };
/** Complete-or-UNKNOWN read of the TARGET object a mapping names. Any answer that is not a complete read is UNKNOWN; absence is only reported when the read said so. */
export async function readTargetState(port: PresencePort, item: EngineItem): Promise<TargetState> {
  const r = await readPresence(port, item);
  if (r.status === 'OK') return { status: r.value.present ? 'PRESENT' : 'ABSENT' };
  if (r.status === 'NOT_FOUND' || (r.status === 'ERROR' && (r.detail === 'SCHEME_NOT_FOUND' || r.detail === 'ROLE_NOT_FOUND'))) return { status: 'CONTAINER_MISSING' };
  return { status: 'UNKNOWN', reason: r.status === 'ERROR' ? (r.detail ?? 'READ_ERROR') : r.status };
}
const flat = (o: unknown): Json | null => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Json) : null);

const driver: JourneyDriver<TargetChangeWritePort> = {
  name: 'ops-deploy-journey', prefix: 'ft_opsDeploy', slot: 'opsDeploy', flag: WRITE_FLAG_TARGET_CHANGE, engine: targetChangeEngine, kinds: ['TARGET_DEPLOY'], allowedOps: DEPLOY_OPS, confirmAction: 'TARGET_CHANGE', wantPresent: true,
  proposeFields: ['snapshotId', 'snapshotDigest', 'mapping'], collectFields: ['mapping'], itemOf: itemOfDeployRecommendation,
  statement: `${DEPLOY_COPY.comparison} ${DEPLOY_COPY.native} ${DEPLOY_COPY.provenance} This journey adds ONE permission grant or ONE group role actor to THIS site per change, named by an explicit mapping, after two administrators of this site agree. It is not atomic and not rolled back automatically.`,
  async collect(call, w, _ctx, p) {
    const supported = { components: [...TARGET_COMPONENTS], operations: ['ADD_GRANT (a group, project-role or application-role holder)', 'ADD_GROUP_ACTOR (a group actor of a project role)'] };
    const base = { supported, unsupported: DEPLOY_UNSUPPORTED, copy: DEPLOY_COPY, limitations: ['A signed source snapshot id and digest are required at proposal; the source snapshot store and policy are configured by this installation, not by the caller.', 'The target scheme or role must already exist on the target; the target holder must exist now.', 'Effective access of any person on the target is not established.'] };
    if (p.mapping === undefined) {
      const ls = await listRecommendations(call.deps.kv); const mine = ls.recommendations.filter((r) => r.proposal.kind === 'TARGET_DEPLOY');
      return { data: { ...base, existing: mine.map((r) => ({ recId: r.recId, state: r.lifecycle.state })), truncated: ls.truncated, invalidRecords: ls.invalid.length } };
    }
    const m = changeOfMapping(p.mapping); if ('code' in m) return { out: bad(call, 'REQUEST_INVALID', [m.code]) };
    const rec = { proposal: { kind: 'TARGET_DEPLOY', subject: { id: 'x' }, change: m.change } } as never; const io = itemOfDeployRecommendation(rec); if (!itemOk(io)) return { out: bad(call, 'REQUEST_INVALID', [io.code]) };
    const ts = await readTargetState(w.port(), io.readItem ?? io.engineItem);
    return { data: { ...base, preview: { sourceObject: flat(p.mapping)?.source ?? null, targetObject: flat(p.mapping)?.target ?? null, targetRef: io.ref, targetState: ts,
      meaning: ts.status === 'ABSENT' ? 'The target object was read and is not there yet: this item can be proposed.' : ts.status === 'PRESENT' ? 'The target already shows this object: there is nothing to deploy.' : ts.status === 'CONTAINER_MISSING' ? 'The target scheme or role named by the mapping was not found on the target: nothing can be added to it.' : 'The target could not be fully read. The state is UNKNOWN and nothing is assumed.' } } };
  },
  async prepare(p, ctx, w, call) {
    const snapshotId = str(p.snapshotId), snapshotDigest = str(p.snapshotDigest); if (snapshotId === '' || !HEX64.test(snapshotDigest)) return { out: bad(call, 'REQUEST_INVALID', ['SNAPSHOT_REFERENCE_REQUIRED']) };
    if (p.mapping === undefined) return { out: bad(call, 'REQUEST_INVALID', ['MAPPING_REQUIRED']) };
    const m = changeOfMapping(p.mapping); if ('code' in m) return { out: bad(call, 'REQUEST_INVALID', [m.code]) };
    const io = itemOfDeployRecommendation({ proposal: { kind: 'TARGET_DEPLOY', subject: { id: 'x' }, change: m.change } } as never); if (!itemOk(io)) return { out: bad(call, 'REQUEST_INVALID', [io.code]) };
    const ts = await readTargetState(w.port(), io.readItem ?? io.engineItem);   // complete-or-UNKNOWN, before anything is planned
    if (ts.status === 'UNKNOWN') return { out: bad(call, 'TARGET_STATE_UNKNOWN', [String(ts.reason ?? 'READ_INCOMPLETE').slice(0, 60)], { note: 'The target could not be fully read; nothing was planned and nothing was assumed.' }) };
    if (ts.status === 'CONTAINER_MISSING') return { out: bad(call, 'TARGET_OBJECT_MISSING', [], { note: 'The target scheme or role was not found; it is not created by this journey.' }) };
    if (ts.status === 'PRESENT') return { out: bad(call, 'TARGET_ALREADY_PRESENT', [], { note: 'The target already shows this object; there is nothing to deploy.' }) };
    const built = buildRecommendation({ kind: 'TARGET_DEPLOY', intent: 'DEPLOY_TO_TARGET', subject: { section: 'deployMapping', id: `dm_${sha256Hex(canonicalJson(m.change)).slice(0, 20)}`, name: null },
      basis: { source: 'SOURCE_SNAPSHOT', evidenceHash: snapshotDigest, fromRef: `snap:${snapshotId}`.slice(0, 80), toRef: io.ref.slice(0, 80) }, rationale: 'Add one configuration object to this site, mapped from an object that a named signed snapshot of another site recorded.',
      evidence: [`source snapshot ${snapshotId}`, io.ref], limitations: [DEPLOY_COPY.provenance, 'Who is a member of the holder on the target and which projects use the scheme are not read.', DEPLOY_COPY.comparison], change: m.change, proposedBy: ctx.actor, nowUtc: nowUtc(call) });
    if (isFail(built)) return { out: bad(call, 'RECOMMENDATION_REFUSED', [built.code]) };
    return { rec: built.rec, isNew: true, items: [io.engineItem], context: { snapshotId, snapshotDigest }, extra: { targetState: ts, note: 'A recommendation was created for this item. The source snapshot is verified against the SOURCE store and policy by the plan.' } };
  },
};
const base = buildJourneyModule(driver);
export const POST_CHECK_KEY = 'ft_opsDeployPostCheck_v1';
export const POST_CHECK_NOT_COVERED = Object.freeze([
  'Workflows, workflow schemes, screens, screen schemes, issue type schemes and notification schemes are not compared: reading them needs Jira scopes this app does not hold (an open release dependency, not a result).',
  'Only items deployed through this journey are re-read, one object each; target-only objects are neither read nor reported, and nothing says the two sites are equal.',
]);
/** XP12 post-migration verification: re-reads (existing read scopes only) the TARGET object of every item this journey deployed and reports whether it still holds. Reads only; complete-or-UNKNOWN. */
const postCheck: EnterpriseHandler = async (request, call) => {
  const w = (call.deps as unknown as { opsDeploy?: JourneyWiring<PresencePort> }).opsDeploy; if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
  if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED'); if (!ctx.administrator) return bad(call, 'ADMIN_REQUIRED');
  try {
    const ls = await listRecommendations(call.deps.kv); const items: Json[] = []; const port = w.port();
    for (const rec of ls.recommendations.filter((r) => r.proposal.kind === 'TARGET_DEPLOY').slice(0, 50)) {
      const io = itemOfDeployRecommendation(rec); const counted = countsAsRemediation(rec);
      if (!itemOk(io)) { items.push({ recId: rec.recId, state: rec.lifecycle.state, counted, result: 'UNKNOWN', reason: io.code }); continue; }
      const ts = await readTargetState(port, io.readItem ?? io.engineItem);
      const result = !counted ? 'NOT_DEPLOYED' : ts.status === 'PRESENT' ? 'HOLDS' : ts.status === 'UNKNOWN' ? 'UNKNOWN' : 'REGRESSED';
      items.push({ recId: rec.recId, state: rec.lifecycle.state, counted, targetRef: io.ref, targetState: ts.status, result, ...(ts.reason ? { reason: ts.reason } : {}) });
    }
    const n = (r: string) => items.filter((i) => i.result === r).length;
    return ok(call, { items, truncated: ls.truncated, summary: { checked: items.length, holds: n('HOLDS'), regressed: n('REGRESSED'), unknown: n('UNKNOWN'), notDeployed: n('NOT_DEPLOYED') }, notCovered: POST_CHECK_NOT_COVERED, statement: DEPLOY_COPY.comparison, generatedAtUtc: nowUtc(call) });
  } catch (e) { void e; return bad(call, 'JOURNEY_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }
};
export const opsDeployModule: EnterpriseResolverModule = { ...base, resolvers: { ...base.resolvers, [POST_CHECK_KEY]: postCheck }, classification: { ...base.classification, [POST_CHECK_KEY]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' } } };
export const OPS_DEPLOY_LAPSE_CLASS: Readonly<Record<string, ReturnType<typeof lapseClassTable>[string]>> = Object.freeze({ ...lapseClassTable('ft_opsDeploy'), [POST_CHECK_KEY]: 'EVIDENCE_ACCESS' });
