/**
 * R76b: the ONE seam through which the CURRENT verification policy reaches the pump step, the human-verification list, the decision service and the briefing. It reads the INSTALLATION's active policy version
 * (customerVerificationPolicy.ts); with no version stored the product default applies (source DEFAULT, disclosed); an unreadable or invalid store yields the STRICTEST policy (never weaker). It never returns null:
 * an unavailable store makes the policy stricter, not absent. Each verification the pump or a person records carries the policy version it was evaluated under (policyRef in the config -> hashed payload).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { DecisionConfig } from '../../domain/enterprise/decisions';
import { decisionConfigOf, resolveVerificationPolicy } from './customerVerificationPolicy';

export const currentVerificationPolicy = async (kv: KvStore): Promise<DecisionConfig | null> => decisionConfigOf(await resolveVerificationPolicy(kv));
