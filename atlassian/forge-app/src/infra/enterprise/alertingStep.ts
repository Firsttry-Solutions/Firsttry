/**
 * LMR-03 pump step N (SYSTEM_DELIVER_ALERTS; PAID; opt-in is the administrator's scheduled-monitoring opt-in): (1) HARVEST alerts from the existing governance outputs into the in-product inbox (idempotent: deterministic ids,
 * create-only, so a missed or failed pump simply raises them on the next one) and (2) DISPATCH queued external deliveries when, and only when, the egress flag is ON and the egress adapter is wired (shipped build: neither).
 * Every failure is reported in the step detail or thrown: never swallowed. Reads stored evidence only; no Jira call.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import { alertFromBriefing, alertFromLedger, alertFromReviewDeadlines, type ReviewDeadlineRow } from '../../domain/enterprise/alerting/sources';
import { dispatchDue, raiseAlert, trimInbox, type AlertingDeps, egressState } from '../../domain/enterprise/alerting/engine';
import { createKvBriefingStore, createLedgerReader, type StepBody } from './systemGovernanceSteps';
import { verifyBriefing } from '../../domain/enterprise/briefing/store';

export interface AlertingStepPorts { readonly kv: KvStore; readonly clock: Clock; readonly alerting: AlertingDeps; readonly behindEvidence?: () => Promise<boolean>
  /** G10: campaign rows from the existing campaign reader (absent: no reminders are raised, nothing is claimed) */
  readonly reviewDeadlines?: () => Promise<{ available: true; rows: readonly ReviewDeadlineRow[] } | { available: false }> }
export async function deliverAlertsStep(p: AlertingStepPorts): Promise<StepBody> {
  const iso = new Date(p.clock.nowMs()).toISOString();
  const tally = { raised: 0, duplicate: 0, rejected: 0, storeFailed: 0, queued: 0, queueFailed: 0 };
  const note = (r: Awaited<ReturnType<typeof raiseAlert>>): void => {
    if (r.status === 'RAISED') tally.raised++; else if (r.status === 'DUPLICATE') tally.duplicate++; else if (r.status === 'REJECTED') tally.rejected++; else tally.storeFailed++;
    if (r.external === 'QUEUED') tally.queued++; if (r.external === 'QUEUE_FAILED') tally.queueFailed++;
  };
  const sourceFailures: string[] = [];
  try { const b = await createKvBriefingStore(p.kv).latest('admin'); if (b && verifyBriefing(b)) note(await raiseAlert(p.alerting, alertFromBriefing(b))); } catch { sourceFailures.push('BRIEFING_SOURCE'); }
  try {
    const l = await createLedgerReader(p.kv, p.behindEvidence ?? (async () => false)).reader.exceptions();
    if (l.available) { const e = alertFromLedger(l.value, iso); if (e) note(await raiseAlert(p.alerting, e)); }
  } catch { sourceFailures.push('LEDGER_SOURCE'); }
  if (p.reviewDeadlines) {
    try { const c = await p.reviewDeadlines(); if (c.available) { const e = alertFromReviewDeadlines(c.rows, p.clock.nowMs()); if (e) note(await raiseAlert(p.alerting, e)); } else sourceFailures.push('REVIEW_DEADLINE_SOURCE_UNAVAILABLE'); } catch { sourceFailures.push('REVIEW_DEADLINE_SOURCE'); }
  }
  let trimmed = 'trim=ok'; try { const t = await trimInbox(p.alerting); trimmed = `trimmed=${t.removed}${t.failed ? ` trimFailed=${t.failed}` : ''}`; if (t.failed) sourceFailures.push('INBOX_TRIM'); } catch { sourceFailures.push('INBOX_TRIM'); }
  const d = await dispatchDue(p.alerting);
  const detail = `inbox raised=${tally.raised} duplicate=${tally.duplicate} rejected=${tally.rejected} storeFailed=${tally.storeFailed} ${trimmed}; egress=${egressState(p.alerting)} dispatch=${d.status} sent=${d.sent} retried=${d.retried} dead=${d.deadLettered} deferred=${d.deferred} rateLimited=${d.rateLimited} storageFailures=${d.storageFailures}${d.reason ? ` reason=${d.reason}` : ''}`;
  if (tally.storeFailed > 0 || tally.queueFailed > 0 || tally.rejected > 0 || d.storageFailures > 0 || d.statsWriteFailed || d.status === 'DESTINATION_UNUSABLE' || sourceFailures.length > 0) {
    // the pump wrapper keeps the first 120 characters of an error message: the compact failure summary comes first
    throw new Error(`ALERTING_FAILURES dispatch=${d.status}${d.reason ? `:${d.reason}` : ''} inboxFail=${tally.storeFailed} queueFail=${tally.queueFailed} rejected=${tally.rejected} dispatchStoreFail=${d.storageFailures}${d.statsWriteFailed ? ' statsFail=1' : ''}${sourceFailures.length ? ` src=${sourceFailures.join(',')}` : ''}`);   // reported FAILED in the pump summary, never swallowed
  }
  return detail;
}
