/**
 * opsRestoreModule (R77 OPS-RESTORE): the configuration-RESTORATION customer journey, from a drift recommendation (DRIFT_RESTORE) or an explicit item, bound to a SIGNED snapshot, as ten administrator keys over the existing C9
 * restore engine (no new engine): collect -> propose -> approve -> execute -> verify -> monitor (+ cancel, get, enable, disable). A historical snapshot proves historical configuration, NOT present authorisation: for a permission grant or
 * a role actor the C9 engine's access-safety checks (current policy, current holder, current administrator right, drift refusal) run at proposal and again at execution. Restoration is counted only after an APPLIED execution and an
 * independent read that shows the object present. A restore is a re-creation, not a rollback. DEFAULT OFF, NOT WIRED in production (`deps.opsRestore` is never set by the Forge shell).
 */
import { buildRecommendation, isFail, type Recommendation } from '../../../domain/enterprise/opintel/controlEngine';
import { ADD_OPS, itemOfRecommendation, itemOk } from '../../../domain/enterprise/opintel/journeyItems';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { configRestoreEngine, type ConfigRestoreWritePort } from '../../../domain/enterprise/writes/configRestore';
import { WRITE_FLAG_CONFIG_RESTORE } from '../../../domain/enterprise/writes/configRestore';
import { listRecommendations } from '../../../infra/enterprise/opintelStore';
import { bad, buildJourneyModule, loadRec, nowUtc, lapseClassTable, recSummary, str, type JourneyDriver, type Json } from './journeyKit';

const HEX64 = /^[0-9a-f]{64}$/;
const flat = (o: unknown): Json | null => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Json) : null);

const driver: JourneyDriver<ConfigRestoreWritePort> = {
  name: 'ops-restore-journey', prefix: 'ft_opsRestore', slot: 'opsRestore', flag: WRITE_FLAG_CONFIG_RESTORE, engine: configRestoreEngine, kinds: ['DRIFT_RESTORE'], allowedOps: ADD_OPS, confirmAction: 'CONFIG_RESTORE', wantPresent: true,
  proposeFields: ['recId', 'snapshotId', 'snapshotDigest', 'item'],
  statement: 'This journey re-creates configuration that a drift finding says went missing, from a signed snapshot, after two administrators agree. A snapshot shows what the configuration WAS; it does not make the access acceptable now, so grants and role actors are re-checked against the current policy, holder and your current right. It is a re-creation, not a rollback, and not a backup.',
  async collect(call) {
    const ls = await listRecommendations(call.deps.kv); const eligible: Json[] = []; const unsupported: Record<string, number> = {};
    for (const r of ls.recommendations.filter((x) => x.proposal.kind === 'DRIFT_RESTORE' && x.lifecycle.state === 'PROPOSED')) {
      const o = itemOfRecommendation(r, ADD_OPS); if (itemOk(o)) eligible.push({ recId: r.recId, ref: o.ref, operation: o.op, subject: r.proposal.subject }); else unsupported[o.code] = (unsupported[o.code] ?? 0) + 1;
    }
    return { data: { eligible, unsupportedByReason: unsupported, truncated: ls.truncated, invalidRecords: ls.invalid.length,
      limitations: ['Only a missing custom field (restorable from the trash), a permission grant or a group role actor can be restored; every other drift finding stays review-only.', 'A snapshot id and digest are required: a restore is refused without a verified, signed, complete, recent snapshot of THIS installation.', 'Identification is not restoration: nothing is restored until a plan is approved, run and read back.'] } };
  },
  async prepare(p, ctx, _w, call) {
    const snapshotId = str(p.snapshotId), snapshotDigest = str(p.snapshotDigest); if (snapshotId === '' || !HEX64.test(snapshotDigest)) return { out: bad(call, 'REQUEST_INVALID', ['SNAPSHOT_REFERENCE_REQUIRED']) };
    const context = { snapshotId, snapshotDigest };
    if (p.recId !== undefined && p.item !== undefined) return { out: bad(call, 'REQUEST_INVALID', ['RECOMMENDATION_OR_ITEM_NOT_BOTH']) };
    if (p.recId !== undefined) {
      const l = await loadRec(call, str(p.recId)); if ('out' in l) return l; if (l.rec.proposal.kind !== 'DRIFT_RESTORE') return { out: bad(call, 'RECOMMENDATION_KIND_MISMATCH') };
      const o = itemOfRecommendation(l.rec, ADD_OPS); if (!itemOk(o)) return { out: bad(call, 'RECOMMENDATION_NOT_RESTORABLE', [o.code]) };
      return { rec: l.rec, isNew: false, items: [o.engineItem], context };
    }
    // An explicit grant or role actor to re-create from the snapshot: a NEW recommendation is built for it (flat, non-person change).
    const it = flat(p.item); if (!it) return { out: bad(call, 'REQUEST_INVALID', ['RECOMMENDATION_OR_ITEM_REQUIRED']) };
    const comp = str(it.component), inner = flat(it.item); if (!inner) return { out: bad(call, 'REQUEST_INVALID', ['ITEM_INVALID']) };
    const holder = flat(inner.holder);
    const change: Record<string, string> | null = comp === 'C5_PERMISSION' && inner.op === 'ADD_GRANT' && holder ? { op: 'ADD_GRANT', schemeId: str(inner.schemeId), permission: str(inner.permission), holderType: str(holder.type), holderParameter: str(holder.parameter) }
      : comp === 'C6_ROLE_ACTOR' && inner.op === 'ADD_GROUP_ACTOR' ? { op: 'ADD_GROUP_ACTOR', projectKey: str(inner.projectKey), roleId: str(inner.roleId), groupId: str(inner.groupId) } : null;
    if (!change) return { out: bad(call, 'REQUEST_INVALID', ['ITEM_NOT_RESTORABLE']) };
    const o = itemOfRecommendation({ proposal: { kind: 'DRIFT_RESTORE', subject: { id: 'x' }, change } } as unknown as Recommendation, ADD_OPS); if (!itemOk(o)) return { out: bad(call, 'REQUEST_INVALID', [o.code]) };
    const built = buildRecommendation({ kind: 'DRIFT_RESTORE', intent: 'RESTORE', subject: { section: comp === 'C5_PERMISSION' ? 'permissionGrant' : 'projectRoleActor', id: `${comp === 'C5_PERMISSION' ? 'pg' : 'ra'}_${sha256Hex(canonicalJson(change)).slice(0, 20)}`, name: null },
      basis: { source: 'INVENTORY_DRIFT', evidenceHash: snapshotDigest, fromRef: `snap:${snapshotId}`.slice(0, 80), toRef: null }, rationale: 'Re-create a configuration object that the named signed snapshot recorded.', evidence: [`snapshot ${snapshotId}`, o.ref],
      limitations: ['A snapshot proves historical configuration, not that this access is acceptable now; the current policy, holder and your current right are checked again.', 'Who is a member of the holder now and which projects use the scheme are not read.'], change, proposedBy: ctx.actor, nowUtc: nowUtc(call) });
    if (isFail(built)) return { out: bad(call, 'RECOMMENDATION_REFUSED', [built.code]) };
    return { rec: built.rec, isNew: true, items: [o.engineItem], context, extra: { note: 'A recommendation was created for this item.' } };
  },
};
export const opsRestoreModule = buildJourneyModule(driver);
export const OPS_RESTORE_LAPSE_CLASS = lapseClassTable('ft_opsRestore');
void recSummary;
