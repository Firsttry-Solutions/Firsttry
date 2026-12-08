/**
 * Pump step P.privacyMaintenance (FREE_FLOOR, capability SYSTEM_PRIVACY_MAINTENANCE): the essential privacy maintenance of the EXISTING pump, no second scheduler. It never reads the entitlement and runs on a lapse.
 *  1. RECOVERY: an open erasure job (interrupted, or opened by a closed-account report) is resumed one bounded invocation at a time (continueErasure: lease + compare-and-set).
 *  2. REPORTING (DEFAULT OFF): only when a reporting port AND an account register are supplied. Nothing supplies them in the shipped runtime (needs the manifest scope `report:personal-data` and a register of account ids:
 *     owner decision, docs/enterprise/PRIVACY_REPORTING_DESIGN.md). One bounded page per pump; due accounts are reported; a `closed` account is mapped to its pseudonym SERVER-SIDE and queued as a job (only when no job is open).
 */
import { continueErasure, startClosureErasure, type ErasurePorts } from './identityErasureService';
import { closedAccounts, cycleMsFromHeader, dueForReport, type AccountRegister, type PrivacyReportPort } from './privacyReporting';
import type { StepBody } from './systemGovernanceSteps';
import type { ActorService } from './actors';

export interface PrivacyStepPorts { readonly erasure: ErasurePorts; readonly reporting?: { readonly port: PrivacyReportPort; readonly register: AccountRegister; readonly actors: Pick<ActorService, 'deriveForErasure'>; readonly cursor?: { get(): Promise<string | null>; set(c: string | null): Promise<void> } } }

export async function privacyMaintenanceStep(p: PrivacyStepPorts): Promise<StepBody> {
  const parts: string[] = [];
  const r = await continueErasure(p.erasure);
  if ('code' in r) { if (r.code !== 'NO_ERASURE_IN_PROGRESS') parts.push(`erasure=${r.code}`); }
  else parts.push(`erasure=${r.status}${r.outcome ? `:${r.outcome}` : ''}`);
  const rep = p.reporting;
  if (rep) {
    const now = p.erasure.clock.nowMs();
    const cursor = rep.cursor ? await rep.cursor.get() : null;
    const pg = await rep.register.page(cursor, 90);
    const due = dueForReport(pg.entries, now);
    if (due.length > 0) {
      const res = await rep.port.report(due.map((d) => ({ accountId: d.accountId, updatedAt: d.updatedAt })));
      if (res.status === 'OK') {
        await rep.register.markReported(due.map((d) => d.accountId), now);
        void cycleMsFromHeader(res.cyclePeriodMs === undefined ? undefined : res.cyclePeriodMs / 1000);
        let queued = 0, deferred = 0;
        for (const id of closedAccounts(due, res.accounts)) {
          const d = await rep.actors.deriveForErasure(id);
          if (d.status !== 'OK' || d.actor.kind !== 'PSEUDONYM') { deferred++; continue; }   // never dropped: the account stays registered until its pseudonym can be derived
          const s = await startClosureErasure(p.erasure, d.actor.ref);
          if (s.ok && s.started) { await rep.register.remove(id); queued++; } else deferred++;
        }
        parts.push(`report=${due.length} closedQueued=${queued} closedDeferred=${deferred}`);
      } else parts.push('report=UNAVAILABLE');
    }
    if (rep.cursor) await rep.cursor.set(pg.nextCursor);
  }
  return parts.length === 0 ? null : parts.join(' ');
}
