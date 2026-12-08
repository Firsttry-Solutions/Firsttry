/**
 * R76: the ONE seam through which the CURRENT verification policy reaches the pump step, the human-verification list and the briefing. No customer policy store exists yet (the decisions resolver
 * module also runs on the product default), so the policy in force is the product default (DEFAULT_DECISION_CONFIG, including DEFAULT_VERIFICATION_ATTESTATION); a customer-configurable store replaces
 * this function only. null = unavailable or revoked: nothing is recorded and nothing is listed as approvable.
 */
import { DEFAULT_DECISION_CONFIG, type DecisionConfig } from '../../domain/enterprise/decisions';

export const currentVerificationPolicy = async (): Promise<DecisionConfig | null> => DEFAULT_DECISION_CONFIG;
