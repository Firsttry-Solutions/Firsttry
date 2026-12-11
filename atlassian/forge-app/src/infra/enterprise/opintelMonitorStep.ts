/**
 * Recurrence-monitoring sub-step (R77 OPS-JOURNEY 2): a clean-up that was independently verified (PROVEN or MONITORING) is re-checked against each NEWER stored inventory snapshot. Wired into runPumpMaintenance inside the
 * existing E.evaluateExceptions step next to the drift step (same feature switch, same system capability; NO second scheduler, no new tier). READ-ONLY on Jira (no call at all); it reads stored evidence and writes recommendation versions only.
 *  - IDLE WRITES NOTHING: with no PROVEN/MONITORING clean-up, or no snapshot newer than a record's last change, nothing is written (the step reports null). One recommendation listing is the whole idle cost.
 *  - COMPLETE-OR-UNKNOWN: a snapshot whose field or trashed list is not COMPLETE and verified is NOT used (reported as a skip, no record changes); a field found in neither list is inconclusive and left alone.
 *  - DETERMINISTIC: the observation time is the snapshot's creation time, so an interrupted run rebuilds the same version (create-only: a replay is EXISTS, not a second write).
 *  - A field active again REGRESSES the record (it stops counting as a clean-up); nothing is changed in Jira and nothing is proposed automatically.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import { parseUtcIso } from '../../domain/enterprise/canonical';
import { isFail, recordMonitoring } from '../../domain/enterprise/opintel/controlEngine';
import { latestInventory } from './opintelInventory';
import { listRecommendations, saveRecommendationVersion } from './opintelStore';

export type MonitorStepBody = string | null | { readonly skip: string };
export interface MonitorStepPorts { readonly kv: KvStore; readonly clock: Clock; readonly monitoringOptIn?: () => Promise<boolean> }

export async function monitorRecurrenceStep(p: MonitorStepPorts): Promise<MonitorStepBody> {
  if (p.monitoringOptIn && (await p.monitoringOptIn()) !== true) return { skip: 'MONITORING_NOT_OPTED_IN' };
  const ls = await listRecommendations(p.kv);
  const due = ls.recommendations.filter((r) => (r.lifecycle.state === 'PROVEN' || r.lifecycle.state === 'MONITORING') && r.proposal.change?.operation === 'TRASH_FIELD' && typeof r.proposal.change?.fieldId === 'string');
  if (due.length === 0) return null;                                   // idle: nothing to monitor, nothing written
  const inv = await latestInventory(p.kv);
  if (inv.status === 'NO_SNAPSHOT') return { skip: 'NO_INVENTORY_SNAPSHOT' };
  if (inv.status === 'UNREADABLE') return { skip: inv.code };
  const snap = inv.fields; const at = parseUtcIso(inv.latest.createdAtUtc);
  if (at === null) return { skip: 'SNAPSHOT_TIME_INVALID' };
  if (snap.listsState !== 'LOADED' || snap.fields === null || snap.trashed === null || snap.payload.fields.state !== 'COMPLETE' || snap.payload.trashedFields.state !== 'COMPLETE') return { skip: 'SNAPSHOT_NOT_COMPLETE' };
  const active = new Set(snap.fields.map((f) => f.i)); const trashed = new Set(snap.trashed.map((f) => f.i));
  const observedAtUtc = new Date(at).toISOString();
  let holds = 0, regressed = 0, notNewer = 0, inconclusive = 0, existing = 0;
  for (const r of due) {
    const last = r.lifecycle.history.length > 0 ? parseUtcIso(r.lifecycle.history[r.lifecycle.history.length - 1].atUtc) : null;
    if (last !== null && at <= last) { notNewer++; continue; }       // already observed (or proved later than this snapshot)
    const id = String(r.proposal.change?.fieldId);
    const state = active.has(id) ? 'ACTIVE' : trashed.has(id) ? 'TRASHED' : 'ABSENT';
    if (state === 'ABSENT') { inconclusive++; continue; }             // in neither list: UNKNOWN, never "holds"
    const m = recordMonitoring(r, { conditionStillHolds: state !== 'ACTIVE', observedAtUtc }, observedAtUtc);
    if (isFail(m)) { inconclusive++; continue; }
    const s = await saveRecommendationVersion(p.kv, m.rec);
    if (s.status === 'REFUSED') throw new Error(`OPINTEL_MONITOR_SAVE_REFUSED:${s.code}`);
    if (s.status === 'EXISTS') existing++; else if (state === 'ACTIVE') regressed++; else holds++;
  }
  return holds + regressed + existing === 0 && inconclusive === 0 ? null : `holds=${holds} regressed=${regressed} existing=${existing} inconclusive=${inconclusive} notNewer=${notNewer}`;
}
