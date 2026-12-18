/**
 * LMR-03 pump step N (SYSTEM_DELIVER_ALERTS; PAID; opt-in is the administrator's scheduled-monitoring opt-in): (1) HARVEST alerts from the existing governance outputs into the in-product inbox (idempotent: deterministic ids,
 * create-only, so a missed or failed pump simply raises them on the next one) and (2) DISPATCH queued external deliveries when, and only when, the egress flag is ON and the egress adapter is wired (shipped build: neither).
 * Every failure is reported in the step detail or thrown: never swallowed. Reads stored evidence only; no Jira call.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import { alertFromBriefing, alertFromCampaignDeadlines, alertFromCampaignLimit, alertFromHumanVerification, alertFromLedger } from '../../domain/enterprise/alerting/sources';
import { dispatchDue, raiseAlert, trimInbox, type AlertingDeps, egressState } from '../../domain/enterprise/alerting/engine';
import { createKvBriefingStore, createLedgerReader, type StepBody } from './systemGovernanceSteps';
import { verifyBriefing } from '../../domain/enterprise/briefing/store';
import type { HumanVerificationReader } from '../../domain/enterprise/briefing/ports';
import type { CampaignReader } from '../../domain/enterprise/reporting/readerPorts';

export interface AlertingStepPorts { readonly kv: KvStore; readonly clock: Clock; readonly alerting: AlertingDeps; readonly behindEvidence?: () => Promise<boolean>; readonly humanVerification?: HumanVerificationReader; readonly campaigns?: CampaignReader }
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
  if (p.humanVerification) {   // G10: reviewer reminders from the SAME revalidated list the gadget and the briefing read (stored evidence only)
    try { const h = await p.humanVerification.needed(); if (h.available) { const e = alertFromHumanVerification(h.value, iso); if (e) note(await raiseAlert(p.alerting, e)); } } catch { sourceFailures.push('REVIEW_SOURCE'); }
  }
  let campaignNote = '';
  if (p.campaigns) {   // G10: campaign deadlines (overdue or due within 3 days) through the SAME reminder kind; an unavailable reader is stated in the step detail, a throwing one fails the step
    try { const c = await p.campaigns.campaigns(); if (c.available) { const e = alertFromCampaignDeadlines(c.value, p.clock.nowMs(), iso); if (e) note(await raiseAlert(p.alerting, e)); } else { const why = String((c as { reason?: unknown }).reason ?? 'UNKNOWN'); if (why === 'TOO_LARGE') note(await raiseAlert(p.alerting, alertFromCampaignLimit(iso))); campaignNote = ` campaignReminders=UNAVAILABLE:${String((c as { reason?: unknown }).reason ?? 'UNKNOWN').slice(0, 40)}`; } } catch { sourceFailures.push('CAMPAIGN_SOURCE'); }
  }
  let trimmed = 'trim=ok'; try { const t = await trimInbox(p.alerting); trimmed = `trimmed=${t.removed}${t.failed ? ` trimFailed=${t.failed}` : ''}`; if (t.failed) sourceFailures.push('INBOX_TRIM'); } catch { sourceFailures.push('INBOX_TRIM'); }
  const d = await dispatchDue(p.alerting);
  const detail = `${campaignNote.trim() ? campaignNote.trim() + '; ' : ''}inbox raised=${tally.raised} duplicate=${tally.duplicate} rejected=${tally.rejected} storeFailed=${tally.storeFailed} ${trimmed}; egress=${egressState(p.alerting)} dispatch=${d.status} sent=${d.sent} retried=${d.retried} dead=${d.deadLettered} deferred=${d.deferred} rateLimited=${d.rateLimited} storageFailures=${d.storageFailures}${d.reason ? ` reason=${d.reason}` : ''}`;
  if (tally.storeFailed > 0 || tally.queueFailed > 0 || tally.rejected > 0 || d.storageFailures > 0 || d.statsWriteFailed || d.status === 'DESTINATION_UNUSABLE' || sourceFailures.length > 0) {
    // the pump wrapper keeps the first 120 characters of an error message: the compact failure summary comes first
    throw new Error(`ALERTING_FAILURES dispatch=${d.status}${d.reason ? `:${d.reason}` : ''} inboxFail=${tally.storeFailed} queueFail=${tally.queueFailed} rejected=${tally.rejected} dispatchStoreFail=${d.storageFailures}${d.statsWriteFailed ? ' statsFail=1' : ''}${sourceFailures.length ? ` src=${sourceFailures.join(',')}` : ''}`);   // reported FAILED in the pump summary, never swallowed
  }
  return detail;
}
