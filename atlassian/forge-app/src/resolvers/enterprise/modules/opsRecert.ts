/**
 * opsRecertModule (R77 OPS-RECERT): the access RECERTIFICATION workflow, ten administrator keys. The campaign state machine (opintel/recertification.ts, existing) evaluates every entitlement across review cycles from the
 * decisions the decision ledger already holds and from presence observations of later complete runs; an entitlement whose revocation was requested and is pending or not effective becomes a RECERT_REVOKE recommendation;
 * the revocation itself runs THROUGH the ACCESS_REMOVAL engine (same governed removal as the access journey, no second write path); and it is counted as done only when (1) the execution was APPLIED, (2) an independent
 * read shows the entitlement absent AND (3) a LATER COMPLETE observation shows it absent. An incomplete or unevaluated observation verifies nothing (the step answers OBSERVATION_NOT_COMPLETE and records nothing).
 * DEFAULT OFF, NOT WIRED in production (`deps.opsRecert` is never set by the Forge shell).
 */
import { REMOVE_OPS, itemOfRecommendation, itemOk } from '../../../domain/enterprise/opintel/journeyItems';
import { evaluateRecertification, recertToRecommendations, type Entitlement, type PresenceObservation, type RecertEvent, type RecertReport } from '../../../domain/enterprise/opintel/recertification';
import { accessRemovalEngine, WRITE_FLAG_ACCESS_REMOVAL, type AccessRemovalWritePort } from '../../../domain/enterprise/writes/accessRemoval';
import { sha256Hex } from '../../../domain/enterprise/canonical';
import { bad, buildJourneyModule, lapseClassTable, nowUtc, str, type JourneyDriver, type JourneyWiring } from './journeyKit';
import { parseUtcIso } from '../../../domain/enterprise/canonical';

export interface RecertData { readonly entitlements: readonly Entitlement[]; readonly events: readonly RecertEvent[]; readonly observations: readonly PresenceObservation[]; /** key -> why an entitlement has no executable change although its holder is addressable (e.g. the scheme is shared by other projects, or its use is unknown). */ readonly notExecutable?: Readonly<Record<string, string>> }
/** present: null or complete:false = not evaluated; only complete:true with a boolean counts. */
export interface RecertObservation { readonly present: boolean | null; readonly complete: boolean; readonly observedAtUtc: string }
export interface RecertSource { load(): Promise<RecertData | null>; observe(key: string): Promise<RecertObservation | null> }
export type RecertWiring = JourneyWiring<AccessRemovalWritePort> & { readonly recert: RecertSource };
const summaryOf = (r: RecertReport) => ({ status: r.status, byState: r.byState, revokeVerified: r.revokeVerified, nextCycleCandidates: r.nextCycleCandidates.slice(0, 50), nextCycleDueUtc: r.nextCycleDueUtc, ignoredEvents: r.ignoredEvents, futureDatedEvents: r.futureDatedEvents, unknownKeyEvents: r.unknownKeyEvents, statement: r.statement });

const driver: JourneyDriver<AccessRemovalWritePort & { readonly fields?: undefined }> = {
  name: 'ops-recert-journey', prefix: 'ft_opsRecert', slot: 'opsRecert', flag: WRITE_FLAG_ACCESS_REMOVAL, engine: accessRemovalEngine, kinds: ['RECERT_REVOKE'], allowedOps: REMOVE_OPS, confirmAction: 'ACCESS_REMOVAL', wantPresent: false,
  proposeFields: ['key'],
  statement: 'Access recertification: a review decided that an access entitlement should be revoked. This journey turns that decision into a governed removal (two administrators, explicit confirmation) and counts it as done only when a separate read AND a later complete observation both show the entitlement gone. A request, an approval or a successful call is not a revocation.',
  async collect(call, w) {
    const src = (w as unknown as RecertWiring).recert; const data = await src.load(); if (!data) return { out: bad(call, 'RECERT_DATA_UNAVAILABLE', ['NOTHING_ASSUMED']) };
    const report = evaluateRecertification({ entitlements: data.entitlements, events: data.events, observations: data.observations, nowUtc: nowUtc(call) });
    return { data: { report: summaryOf(report), rows: report.rows.slice(0, 100).map((r) => ({ key: r.key, state: r.state, since: r.since, nextDueUtc: r.nextDueUtc, reasons: r.reasons })),
      limitations: ['Who holds an entitlement is not stored; entitlements are opaque keys.', 'REVOKE_VERIFIED needs a later COMPLETE observation; an unevaluated or incomplete observation is never read as absent.', 'Identification and a revocation request are not revocation.'] } };
  },
  async prepare(p, ctx, w, call) {
    const key = str(p.key); if (key === '') return { out: bad(call, 'REQUEST_INVALID', ['KEY_REQUIRED']) };
    const src = (w as unknown as RecertWiring).recert; const data = await src.load(); if (!data) return { out: bad(call, 'RECERT_DATA_UNAVAILABLE', ['NOTHING_ASSUMED']) };
    const now = nowUtc(call); const report = evaluateRecertification({ entitlements: data.entitlements, events: data.events, observations: data.observations, nowUtc: now });
    const row = report.rows.find((r) => r.key === key); if (!row) return { out: bad(call, 'ENTITLEMENT_UNKNOWN') };
    if (row.state !== 'REVOKE_PENDING' && row.state !== 'REVOKE_NOT_EFFECTIVE') return { out: bad(call, 'REVOCATION_NOT_REQUESTED', [row.state], { explanation: 'Only an entitlement whose revocation was requested in a review, and is not yet observed removed, can be proposed.' }) };
    const out = recertToRecommendations(report, data.entitlements.filter((e) => e.key === key), sha256Hex(JSON.stringify([report.byState, key, now.slice(0, 10)])), ctx.actor, now);
    const rec = out.recommendations[0]; if (!rec) return { out: bad(call, 'RECOMMENDATION_REFUSED', out.refused.map((x) => x.code).slice(0, 3)) };
    const o = itemOfRecommendation(rec, REMOVE_OPS); if (!itemOk(o)) { const why = data.notExecutable?.[key]; return { out: bad(call, 'RECOMMENDATION_NOT_EXECUTABLE', why ? [o.code, why] : [o.code], { explanation: why ? 'The grant sits in a permission scheme that other projects may also use, or whose use is not established: removing it could take access from projects the review did not cover. It stays a review item.' : 'No exact, supported removal was supplied for this entitlement: it stays a review item.' }) }; }
    return { rec, isNew: true, items: [o.engineItem], extra: { recertState: row.state } };
  },
  async extraVerify(rec, _item, w, call) {
    const o = await (w as unknown as RecertWiring).recert.observe(rec.proposal.subject.id); const ex = parseUtcIso(rec.lifecycle.execution?.executedAtUtc); const at = o ? parseUtcIso(o.observedAtUtc) : null;
    if (!o || !o.complete || o.present === null || at === null || ex === null || at <= ex) return { out: bad(call, 'OBSERVATION_NOT_COMPLETE', [!o ? 'NO_OBSERVATION' : !o.complete || o.present === null ? 'INCOMPLETE_OR_UNEVALUATED' : 'NOT_AFTER_EXECUTION'], { note: 'Nothing was verified and nothing was recorded. A later complete observation is required.' }) };
    return { evidence: { laterCompleteObservation: { present: o.present, observedAtUtc: new Date(at).toISOString() } }, holds: o.present === false };
  },
};
export const opsRecertModule = buildJourneyModule(driver);
export const OPS_RECERT_LAPSE_CLASS = lapseClassTable('ft_opsRecert');
