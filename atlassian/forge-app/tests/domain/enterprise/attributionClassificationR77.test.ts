/**
 * R77 attribution classification (review of keys outside the journey lineage). Every write key either declares PERSON_ATTRIBUTED_WRITE (a named administrator is stored; refused without identity
 * persistence) or is deliberately NONE with the reason pinned here. Declaring attribution on a NO_ACTOR config write would add an IDENTITY_PERSISTENCE_NOT_APPROVED gate and change licensing /
 * free-floor behaviour, so those stay NONE until their handlers store an actor by design.
 */
import { describe, it, expect } from 'vitest';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';

const attributionOf = (key: string): string | undefined => { for (const m of ENTERPRISE_MODULES) { const c = (m.classification as Record<string, { attribution?: string }>)[key]; if (c) return c.attribution; } return undefined; };

const PERSON_ATTRIBUTED = ['ft_campAdvanceRecurrence_v1', 'ft_campCreateTemplate_v1', 'ft_campCreateCampaign_v1', 'ft_campMaterialize_v1', 'ft_campTransition_v1', 'ft_campAssign_v1', 'ft_campRevise_v1',
  'ft_policyEnforceDefine_v1', 'ft_policyEnforceExceptionRequest_v1', 'ft_policyEnforceExceptionApprove_v1', 'ft_policyEnforcePropose_v1', 'ft_acceptPolicyUpgrade_v1'];
const NONE_WITH_REASON: Record<string, string> = {
  ft_createPolicyVersion_v1: 'ADMIN_LICENSED CONFIGURE write; handler stores NO_ACTOR by design',
  ft_selectEvaluationPolicy_v1: 'ADMIN_LICENSED CONFIGURE write; handler stores NO_ACTOR by design',
  ft_saveReviewViews_v1: 'ADMIN_LICENSED CONFIGURE write; handler stores NO_ACTOR by design',
  ft_setCollectionFlags_v1: 'ADMIN_LICENSED CONFIGURE write; handler stores NO_ACTOR by design',
  ft_designateBaseline_v1: 'ADMIN_LICENSED CONFIGURE write; handler stores NO_ACTOR by design',
  ft_acknowledgeChanges_v1: 'ADMIN_LICENSED CONFIGURE write; handler stores NO_ACTOR by design',
  ft_declinePolicyUpgrade_v1: 'stores an actor only when persistable; declining is safe in every identity state',
  ft_privacyEraseConfirm_v1: 'free-floor deletion; must never be identity-gated (NO_ACTOR audit event)',
  ft_privacyEraseContinue_v1: 'free-floor deletion; must never be identity-gated',
  ft_privacyFreeText_v1: 'free-floor deletion; must never be identity-gated',
  ft_identityConsentSet_v1: 'privacy setting withdrawable in every state',
  ft_evidenceRetention_v1: 'retention keys store no actor; reduction is free floor',
  ft_auditRetention_v1: 'retention keys store no actor; reduction is free floor',
};
describe('attribution classification of write keys', () => {
  for (const k of PERSON_ATTRIBUTED) it(`${k} is PERSON_ATTRIBUTED_WRITE`, () => expect(attributionOf(k)).toBe('PERSON_ATTRIBUTED_WRITE'));
  for (const [k, why] of Object.entries(NONE_WITH_REASON)) it(`${k} stays NONE (${why})`, () => { const a = attributionOf(k); if (a !== undefined) expect(a).toBe('NONE'); });
  it('every ops journey / recert / policy-enforce write step is PERSON_ATTRIBUTED (invariant over the real registry)', () => {
    const writes: string[] = [];
    for (const m of ENTERPRISE_MODULES) for (const k of Object.keys(m.classification)) if (/^ft_ops(Journey|Bulk|Restore|Access|Recert|Deploy)(Propose|Approve|Execute|Verify|Monitor|Cancel|Enable|Disable)_v1$/.test(k) || /^ft_opsInbox(Approve|Reject|Cancel)_v1$/.test(k)) writes.push(k);
    expect(writes.length).toBeGreaterThan(20);
    for (const k of writes) expect(attributionOf(k), k).toBe('PERSON_ATTRIBUTED_WRITE');
  });
});
