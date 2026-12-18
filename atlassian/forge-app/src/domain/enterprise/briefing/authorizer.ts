/** Audience authorisation. Interactive: bind `(cap) => authorize(cap, ctx)`. Scheduled (no user): the static role-slot decision below, from the same central table. */
import type { AuthDecision, Capability } from '../sharedContracts';
import { CAPABILITY_REQUIREMENTS, type RoleSlot } from '../assurance/authorize';

export type Authorizer = (capability: Capability) => Promise<AuthDecision> | AuthDecision;
export const roleSlotAuthorizer = (slot: RoleSlot): Authorizer => (capability) => {
  const r = CAPABILITY_REQUIREMENTS[capability];
  return r && r.access === 'ADMIN_OR_ROLE' && r.roleSlot === slot ? { allow: true, capability } : { allow: false, capability, reason: 'ROLE_NOT_ASSIGNED' };
};
