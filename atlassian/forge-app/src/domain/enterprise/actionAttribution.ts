/**
 * R76 owner decisions (b)-(d): which actions may run UNATTRIBUTED (identity persistence OFF) and which need individual accountability. ONE table; nothing else classifies an action.
 *  LOW_RISK  ordinary authorised reads, navigation, evidence collection, permitted exports and non-binding SUGGESTIONS: no person is bound to the outcome.
 *  MATERIAL  confirmations, formal rejections, approvals, accepted-risk decisions, exceptions, independent attestations and policy changes: a person must be accountable, so they are REFUSED while
 *            persistence is OFF. An unattributed action is never recorded as, or presented as, an independently attributable approval.
 * Runtime authorisation (authorize()) is mandatory for every class and runs BEFORE this gate; this table never grants anything.
 */
export const ACTION_RISK = Object.freeze({
  READ: 'LOW_RISK', NAVIGATE: 'LOW_RISK', EVIDENCE_COLLECTION: 'LOW_RISK', EXPORT_PERMITTED: 'LOW_RISK', SUGGESTION_NON_BINDING: 'LOW_RISK',
  CONFIRM_LINK: 'MATERIAL', REJECT_LINK: 'MATERIAL', APPROVAL: 'MATERIAL', ACCEPTED_RISK_DECISION: 'MATERIAL', EXCEPTION_GRANT: 'MATERIAL', INDEPENDENT_ATTESTATION: 'MATERIAL', POLICY_CHANGE: 'MATERIAL',
} as const);
export type ActionClass = keyof typeof ACTION_RISK;
export const ACTION_CLASSES = Object.freeze(Object.keys(ACTION_RISK) as ActionClass[]);
export const IDENTITY_PERSISTENCE_REFUSAL = 'IDENTITY_PERSISTENCE_NOT_APPROVED';
export const requiresIndividualAttribution = (a: ActionClass): boolean => ACTION_RISK[a] === 'MATERIAL';
/** null = may proceed (after authorisation); otherwise the bounded refusal code. An unknown class is refused (fail closed). */
export function attributionRefusal(action: ActionClass, identityPersisted: boolean): typeof IDENTITY_PERSISTENCE_REFUSAL | null {
  const risk = (ACTION_RISK as Record<string, string | undefined>)[action];
  return risk === 'LOW_RISK' || (risk === 'MATERIAL' && identityPersisted === true) ? null : IDENTITY_PERSISTENCE_REFUSAL;
}
