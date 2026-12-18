/**
 * R75 pump step H (SYSTEM_RECONCILE_REMEDIATION_HISTORY; no new scheduler, no customer login, no manual retry): heals any divergence between the operational remediation state
 * (rdl: cells) and the formal history by anchoring every derivable event that is not yet anchored. In normal operation there is nothing to do: RemediationDiscoveryService commits state
 * and events in ONE transaction. This step exists for states written before that (R74), a concurrent-writer window, and as an integrity probe.
 * Bounded per invocation: ONE page of PAGE ledgers from a persisted cursor (wraps at the end), at most ROUNDS transactions (23 events each) per ledger, at most VERIFY full chain verifications.
 * It has no actor and no viewer: it records only what the stored ledger proves, with the ledger's own action times (never its own clock as an event time), and never binds a pseudonym
 * (a person's attribution is bound only at the moment of the action, from the sealed context): such an event is recorded NOT_RECORDED. A failure is reported (the step is FAILED with codes), never swallowed.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import { KEY_FAMILIES, lineageHeadKey } from '../../domain/enterprise/storageKeys';
import { historyStatus, reconcileHistory } from '../../domain/enterprise/remediationHistory';
import type { LinkLedger } from '../../domain/enterprise/remediationDiscovery/types';
import type { StepBody } from './systemGovernanceSteps';

export const HISTORY_PUMP = Object.freeze({ PAGE: 25, ROUNDS: 3, VERIFY: 3 });
const cursorKey = lineageHeadKey('REMEDIATION', 'pump-cursor');
const SUBJECT = /^(rvw|fsc)_[0-9a-f]{32}$/;

export async function reconcileHistoryStep(p: { kv: KvStore; governance: GovernanceStore; clock: Clock }): Promise<StepBody> {
  const prefix = KEY_FAMILIES.REMEDIATION_LINK.prefix;
  if ((await p.kv.list(prefix, null, 1)).keys.length === 0) return null;   // idle: no ledger, one listing, nothing else
  const cur = await p.governance.get(cursorKey); let cursor: string | null = null;
  if (cur) { try { const c = (JSON.parse(cur.value) as { cursor?: unknown }).cursor; cursor = typeof c === 'string' ? c : null; } catch { cursor = null; } }
  const page = await p.kv.list(prefix, cursor, HISTORY_PUMP.PAGE);
  let anchored = 0, pending = 0, verified = 0; const failed: string[] = [];
  for (const key of page.keys) {
    const subjectId = key.slice(prefix.length);
    if (!SUBJECT.test(subjectId)) continue;
    const cell = await p.governance.get(key); if (!cell) continue;
    let l: LinkLedger; try { l = JSON.parse(cell.value) as LinkLedger; } catch { failed.push('LEDGER_UNREADABLE'); continue; }
    if (l.v !== 1 || typeof l.findingId !== 'string' || typeof l.projectId !== 'string' || typeof l.reviewItemId !== 'string') { failed.push('LEDGER_INVALID'); continue; }
    const subject = { subjectId, reviewItemId: l.reviewItemId.startsWith('rvw_') ? l.reviewItemId : `rvw_${'0'.repeat(32)}`, findingId: l.findingId, projectId: l.projectId, observedIn: l.evidenceRef as { snapshotId: string; contentHash: string } };
    for (let round = 0; round < HISTORY_PUMP.ROUNDS; round++) {
      const r = await reconcileHistory(p.governance, subject, l, p.clock.nowMs());
      if (r.status === 'APPENDED') { anchored += r.appended; pending = r.remaining; if (r.remaining === 0) { pending = 0; break; } continue; }
      if (r.status !== 'UNCHANGED') failed.push(r.code);
      break;
    }
    if (verified < HISTORY_PUMP.VERIFY) { verified++; const st = await historyStatus(p.governance, subjectId, l); if (st.state === 'FAILED') failed.push(st.code ?? 'HISTORY_INVALID'); else pending += st.pending; }
  }
  const next = JSON.stringify({ cursor: page.nextCursor });
  await p.governance.transact([{ key: cursorKey, expectVersion: cur ? cur.version : null, value: next }]);   // a lost race only repeats a page (idempotent)
  if (failed.length > 0) throw new Error(`HISTORY_RECONCILE_FAILED:${[...new Set(failed)].sort().join(',').slice(0, 100)}`);
  return page.keys.length === 0 && cursor === null ? null : `scanned=${page.keys.length} anchored=${anchored} pending=${pending}`;
}
