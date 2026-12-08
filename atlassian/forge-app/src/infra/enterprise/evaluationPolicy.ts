/**
 * Resolution of the policy the scheduled evaluation uses (R68, E06). The selection (domain/policySelection) names an authored policy version; this reads the current selection, loads
 * that exact version and verifies its content hash. ANY problem (no selection, unreadable or invalid selection, policy missing, hash differs) yields the DEFAULT policy with the reason
 * recorded: an evaluation is never skipped and never run on an unverifiable policy. Reads only (kv.get / kv.list); the write path is the policy module.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, policyVersionKey } from '../../domain/enterprise/storageKeys';
import { validatePolicyVersion, type PolicyVersion } from '../../domain/enterprise/policyVersion';
import { SELECTION_POLICY_ID, selectionKey, validateSelection, MAX_SELECTIONS, type PolicySelection } from '../../domain/enterprise/policySelection';
import { createRiskPolicy } from '../../domain/enterprise/policy/riskRules';

export const DEFAULT_EVALUATION_POLICY_ID = 'firsttry-default-risk';
export type SelectionRead = { status: 'NONE' } | { status: 'INVALID'; reason: string } | { status: 'OK'; selection: PolicySelection };

/** The highest-sequence selection (keys are zero-padded, so the greatest key is the latest). */
export async function readCurrentSelection(kv: KvStore): Promise<SelectionRead> {
  const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${SELECTION_POLICY_ID}:`;
  let cursor: string | null = null, last: string | null = null, n = 0;
  do {
    const pg = await kv.list(prefix, cursor, 50);
    for (const k of pg.keys) { n++; if (last === null || k > last) last = k; }
    cursor = pg.nextCursor;
  } while (cursor !== null && n <= MAX_SELECTIONS);
  if (last === null) return { status: 'NONE' };
  const v = validateSelection(await kv.get(last));
  if (!v.ok || selectionKey(v.value.seq) !== last) return { status: 'INVALID', reason: 'SELECTION_INVALID' };
  return { status: 'OK', selection: v.value };
}

/** The latest default policy of THIS build: every rule of the current catalogue at its current version (fixed creation time, so its digest changes only when the rule set does). */
export function latestDefaultPolicy(): PolicyVersion {
  const p = createRiskPolicy({ policyId: DEFAULT_EVALUATION_POLICY_ID, createdAtUtc: '2026-12-01T00:00:00.000Z' }, null);
  if (!p.ok) throw new Error('EVALUATION_POLICY_INVALID');
  return p.value;
}

export interface ResolvedEvaluationPolicy { policy: PolicyVersion; source: 'DEFAULT' | 'AUTHORED'; selectionSeq: number | null; selectionHash: string | null; fallbackReason: string | null }

export async function resolveEvaluationPolicy(kv: KvStore): Promise<ResolvedEvaluationPolicy> {
  const def = (reason: string | null): ResolvedEvaluationPolicy => {
    return { policy: latestDefaultPolicy(), source: 'DEFAULT', selectionSeq: null, selectionHash: null, fallbackReason: reason };
  };
  let cur: SelectionRead;
  try { cur = await readCurrentSelection(kv); } catch { return def('SELECTION_UNREADABLE'); }
  if (cur.status === 'NONE') return def(null);
  if (cur.status === 'INVALID') return def(cur.reason);
  const s = cur.selection;
  let stored: unknown;
  try { stored = await kv.get(policyVersionKey(s.policyId, s.policyVersion)); } catch { return def('SELECTED_POLICY_UNREADABLE'); }
  const p = validatePolicyVersion(stored);
  if (!p.ok) return def('SELECTED_POLICY_MISSING_OR_INVALID');
  if (p.value.contentHash !== s.policyContentHash || p.value.policyId !== s.policyId || p.value.version !== s.policyVersion) return def('SELECTED_POLICY_HASH_MISMATCH');
  return { policy: p.value, source: 'AUTHORED', selectionSeq: s.seq, selectionHash: s.contentHash, fallbackReason: null };
}
