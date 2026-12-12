/**
 * opsAccessModule (R77 OPS-ACCESS): the access-remediation (NARROW_ACCESS) customer journey, ten administrator keys over the ACCESS_REMOVAL engine (no new engine), for ONE permission grant or ONE group role actor per change.
 * Source: a stored ACCESS_NARROW or DRIFT_ACCESS_NARROW recommendation that carries an exact non-person REMOVE change. A plan needs the live grant or actor to exist now and not be the last holder, the acting administrator's
 * current right, independent approval, an explicit confirmation, and a read-back that shows it gone; effective access (who loses what) is NOT computed and is disclosed as UNKNOWN. Not universally reversible: the compensating
 * action is a re-add through the restore journey. DEFAULT OFF, NOT WIRED in production (`deps.opsAccess` is never set by the Forge shell).
 */
import { REMOVE_OPS, itemOfRecommendation, itemOk } from '../../../domain/enterprise/opintel/journeyItems';
import { accessRemovalEngine, WRITE_FLAG_ACCESS_REMOVAL, type AccessRemovalWritePort } from '../../../domain/enterprise/writes/accessRemoval';
import type { Recommendation } from '../../../domain/enterprise/opintel/controlEngine';
import { listRecommendations } from '../../../infra/enterprise/opintelStore';
import { bad, buildJourneyModule, loadRec, lapseClassTable, type JourneyDriver, type Json } from './journeyKit';

export const ACCESS_KINDS = ['ACCESS_NARROW', 'DRIFT_ACCESS_NARROW'] as const;
/** A policy-enforcement ACCESS violation (rule PE_NO_PUBLIC_GRANTS) is taken by this journey too: R76-03 routes it here and it is PROPOSED ONLY. It is executable only when it carries one exact removal of an addressable holder. */
export const isPolicyAccessViolation = (r: Recommendation): boolean => r.proposal.kind === 'POLICY_VIOLATION' && r.proposal.evidence.includes('rule:PE_NO_PUBLIC_GRANTS');
const accepted = (r: Recommendation): boolean => (ACCESS_KINDS as readonly string[]).includes(r.proposal.kind) || isPolicyAccessViolation(r);
const driver: JourneyDriver<AccessRemovalWritePort & { readonly fields?: undefined }> = {
  name: 'ops-access-journey', prefix: 'ft_opsAccess', slot: 'opsAccess', flag: WRITE_FLAG_ACCESS_REMOVAL, engine: accessRemovalEngine, kinds: ACCESS_KINDS, alsoAccepts: isPolicyAccessViolation, allowedOps: REMOVE_OPS, confirmAction: 'ACCESS_REMOVAL', wantPresent: false,
  proposeFields: ['recId'],
  statement: 'This journey narrows access: it removes ONE permission grant or ONE group role actor that an access finding names, after two administrators agree. Who loses access is NOT computed (group membership and the projects on a scheme are not read), so treat the blast radius as everything the holder can reach. It is not undone automatically and not universally reversible: re-adding is a separate governed change.',
  async collect(call) {
    const ls = await listRecommendations(call.deps.kv); const eligible: Json[] = []; const reviewOnly: Json[] = []; const policyViolations: Json[] = []; const unsupported: Record<string, number> = {};
    for (const r of ls.recommendations.filter((x) => accepted(x) && x.lifecycle.state === 'PROPOSED')) {
      const o = itemOfRecommendation(r, REMOVE_OPS); const pol = isPolicyAccessViolation(r);
      if (itemOk(o)) eligible.push({ recId: r.recId, ref: o.ref, operation: o.op, subject: r.proposal.subject, rationale: r.proposal.rationale, ...(pol ? { source: 'POLICY_ENFORCEMENT' } : {}) });
      else if (pol) policyViolations.push({ recId: r.recId, ruleId: 'PE_NO_PUBLIC_GRANTS', blocker: o.code }); else if (r.proposal.intent === 'REVIEW_ONLY') reviewOnly.push({ recId: r.recId, subject: r.proposal.subject }); else unsupported[o.code] = (unsupported[o.code] ?? 0) + 1;
    }
    return { data: { eligible, policyViolations, reviewOnlyCount: reviewOnly.length, unsupportedByReason: unsupported, truncated: ls.truncated, invalidRecords: ls.invalid.length,
      limitations: ['Only a group, project-role or application-role grant, or a group role actor, can be removed; "anyone", person grants and person actors are never addressed.', 'Effective access of any person is not established; an empty list is not an all-clear.', 'Identification is not remediation: nothing counts until the removal was run and a separate read shows it gone.'] } };
  },
  async prepare(p, _ctx, _w, call) {
    const l = await loadRec(call, String(p.recId ?? '')); if ('out' in l) return l; if (!accepted(l.rec)) return { out: bad(call, 'RECOMMENDATION_KIND_MISMATCH') };
    const o = itemOfRecommendation(l.rec, REMOVE_OPS); if (!itemOk(o)) return { out: bad(call, 'RECOMMENDATION_NOT_EXECUTABLE', [o.code]) };
    return { rec: l.rec, isNew: false, items: [o.engineItem] };
  },
};
export const opsAccessModule = buildJourneyModule(driver);
export const OPS_ACCESS_LAPSE_CLASS = lapseClassTable('ft_opsAccess');
