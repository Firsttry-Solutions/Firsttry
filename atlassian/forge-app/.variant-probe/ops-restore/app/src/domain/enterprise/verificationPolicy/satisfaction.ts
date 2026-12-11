/**
 * R76b POLICY SATISFACTION: a DERIVED predicate over five separately modelled facts (nothing here is stored as "compliant"):
 *   1 technical verification   a VERIFICATION record with outcome VERIFIED (a machine observation or a person's, see 2)
 *   2 human attestation        verificationModeOf = HUMAN_ATTESTED_*  (a machine record never satisfies HUMAN_REQUIRED)
 *   3 reviewer independence    INDEPENDENT | SELF_REVIEW | UNDETERMINABLE (independence.ts), recorded in the hashed payload at attestation time
 *   4 identifiable attribution the person is still attributable now (HUMAN_ATTESTED_IDENTITY_RETAINED); after erasure independence is UNDETERMINABLE and does not count
 *   5 policy                   the requirement (policy.ts) the facts are judged against
 * HISTORICAL vs CURRENT: the record carries the policy it was evaluated under (`verificationPolicy`, hashed): the historical judgement uses THAT requirement and the independence as recorded;
 * the current judgement uses the CURRENT policy's requirement and the erasure-adjusted independence. A historically valid attestation may fail a stricter current policy: both are returned.
 */
import type { GovernanceRecord } from '../governanceRecord';
import { payloadOf } from '../decisions/derive';
import { verificationModeOf } from '../decisions/verificationMode';
import type { VerificationPayload } from '../decisions/payloads';
import type { PolicySource, VerificationRequirement } from './policy';
import type { Independence } from './independence';

export const RECORDED_INDEPENDENCE = ['INDEPENDENT', 'SELF_REVIEW', 'UNDETERMINABLE', 'NOT_ASSESSED'] as const;
export type RecordedIndependence = typeof RECORDED_INDEPENDENCE[number];
/** Written into the hashed VERIFICATION payload at record time: which policy the verification was evaluated under, and what that policy required of this finding. */
export interface RecordedPolicy { readonly source: PolicySource; readonly policyId: string; readonly version: number | null; readonly contentHash: string | null; readonly humanRequired: boolean; readonly independenceRequired: boolean; readonly controlClass: string }
export interface Judgement { readonly satisfied: boolean; readonly unmet: readonly string[] }
export interface VerificationCompliance {
  readonly technicalVerification: boolean; readonly humanAttestation: boolean; readonly identifiableAttribution: boolean;
  readonly recordedIndependence: RecordedIndependence; readonly currentIndependence: Independence;
  readonly historical: (Judgement & { readonly policy: RecordedPolicy }) | null;   // null = the record predates policy attribution (NOT_RECORDED)
  readonly current: Judgement & { readonly requirement: VerificationRequirement };
  /** True when the historical judgement held and the current one does not (a stricter policy now), or the reverse. */
  readonly diverges: boolean;
}
function judge(req: { humanRequired: boolean; independenceRequired: boolean }, f: { technical: boolean; human: boolean; independence: Independence }): Judgement {
  const unmet: string[] = [];
  if (!f.technical) unmet.push('NOT_VERIFIED');
  if (req.humanRequired && !f.human) unmet.push('HUMAN_ATTESTATION_REQUIRED');
  if (req.independenceRequired && f.independence !== 'INDEPENDENT') unmet.push(`INDEPENDENT_REVIEW_REQUIRED:${f.independence}`);
  return { satisfied: unmet.length === 0, unmet };
}
const asIndependence = (r: RecordedIndependence): Independence => (r === 'INDEPENDENT' || r === 'SELF_REVIEW' ? r : 'UNDETERMINABLE');
export function evaluateCompliance(record: GovernanceRecord, current: VerificationRequirement): VerificationCompliance {
  const p = payloadOf<VerificationPayload>(record); const mode = verificationModeOf(record);
  const technical = p.outcome === 'VERIFIED'; const human = mode === 'HUMAN_ATTESTED_IDENTITY_RETAINED' || mode === 'HUMAN_ATTESTED_IDENTITY_ERASED'; const identifiable = mode === 'HUMAN_ATTESTED_IDENTITY_RETAINED';
  const recorded: RecordedIndependence = p.reviewerIndependence ?? 'NOT_ASSESSED';
  const recordedI = asIndependence(recorded);
  const nowI: Independence = recorded === 'INDEPENDENT' && !identifiable ? 'UNDETERMINABLE' : recordedI;   // identity erased or unattributed: independence is no longer demonstrable
  const hp = p.verificationPolicy ? (p.verificationPolicy as RecordedPolicy) : null;
  const historical = hp ? { policy: hp, ...judge(hp, { technical, human, independence: recordedI }) } : null;
  const cur = { requirement: current, ...judge(current, { technical, human, independence: nowI }) };
  return { technicalVerification: technical, humanAttestation: human, identifiableAttribution: identifiable, recordedIndependence: recorded, currentIndependence: nowI, historical, current: cur, diverges: historical !== null && historical.satisfied !== cur.satisfied };
}
