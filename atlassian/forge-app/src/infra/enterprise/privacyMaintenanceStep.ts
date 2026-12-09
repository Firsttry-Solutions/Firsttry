/**
 * Pump step P.privacyMaintenance (FREE_FLOOR, capability SYSTEM_PRIVACY_MAINTENANCE): the essential privacy maintenance of the EXISTING pump, no second scheduler. It never reads the entitlement and runs on a lapse.
 *  1. RECOVERY: an open erasure job (interrupted, or opened by a closed-account report) is resumed one bounded invocation at a time (continueErasure: lease + compare-and-set).
 *  2. REPORTING (DEFAULT OFF): only when a reporting port AND an account register are supplied. Nothing supplies them in the shipped runtime (needs the manifest scope `report:personal-data` and a register of account ids:
 *     owner decision, docs/enterprise/PRIVACY_REPORTING_DESIGN.md). One bounded page per pump; due accounts are reported; a `closed` account is mapped to its pseudonym SERVER-SIDE and queued as a job (only when no job is open).
 */
import { continueErasure, startClosureErasure, type ErasurePorts } from './identityErasureService';
import { DEFAULT_BACKOFF_MS, closedAccounts, cycleMsFromHeader, dueForReport, type AccountRegister, type PrivacyReportPort } from './privacyReporting';
import type { StepBody } from './systemGovernanceSteps';
import type { ActorService } from './actors';
import { runAttributionMigration } from './attributionMigrationService';
import { createSlotLinkStore } from './attributionStore';
import { erasureStatus } from './identityErasureService';
import { resumePendingRedactions, type RedactionPorts } from './freeTextRedactionService';

export interface PrivacyStepPorts { readonly erasure: ErasurePorts; /** R76 PRIV4: resumes (bounded) the free-text redactions whose certificate is PENDING (FREE_FLOOR, like the erasure resume). Absent: not resumed here. */ readonly redaction?: RedactionPorts; readonly reporting?: { readonly port: PrivacyReportPort; readonly register: AccountRegister & { markUpdated?(accountIds: readonly string[], atMs: number): Promise<void> }; /** R76 PRIV4: persisted back-off (ms instant; 0 = none). */ readonly backoff?: { get(): Promise<number>; set(untilMs: number): Promise<void> }; readonly actors: Pick<ActorService, 'deriveForErasure'>; readonly cursor?: { get(): Promise<string | null>; set(c: string | null): Promise<void> } } }

export async function privacyMaintenanceStep(p: PrivacyStepPorts): Promise<StepBody> {
  const parts: string[] = [];
  const r = await continueErasure(p.erasure);
  if ('code' in r) { if (r.code !== 'NO_ERASURE_IN_PROGRESS') parts.push(`erasure=${r.code}`); }
  else parts.push(`erasure=${r.status}${r.outcome ? `:${r.outcome}` : ''}`);
  // R76 PRIV3 (C6.3): bounded, resumable re-binding of the v1 remediation-history links. FREE_FLOOR (it only re-protects existing mappings). Pending is reported as pending, never as success.
  const e = p.erasure;
  if (e.bindingKeys && e.scopeDigest) {
    try {
      const m = await runAttributionMigration({ store: e.store, kv: e.kv as never, links: e.links, slots: createSlotLinkStore(e.kv as never), keys: e.bindingKeys, scopeDigest: e.scopeDigest, allowed: async () => { const s = await erasureStatus(e); return !('code' in s) && !s.open; } });
      if (m.status === 'MIGRATION_PENDING') parts.push(`attributionMigration=MIGRATION_PENDING:${m.blocked ?? m.nextAction} migrated=${m.migrated}`);
      else if (m.migrated > 0) parts.push(`attributionMigration=COMPLETE migrated=${m.migrated}`);
    } catch { parts.push('attributionMigration=MIGRATION_PENDING:RESUME_MIGRATION'); }
  }
  if (p.redaction) {
    try { const m = await resumePendingRedactions(p.redaction); if (m.resumed > 0 || m.stillPending > 0) parts.push(`freeTextRedaction=resumed:${m.resumed} pending:${m.stillPending}`); }
    catch { parts.push('freeTextRedaction=MIGRATION_PENDING:RESUME_REDACTION'); }   // fixed code: never success
  }
  const rep = p.reporting;
  if (rep) {
    const now = p.erasure.clock.nowMs();
    try {
      // R76 PRIV4: a persisted back-off (Retry-After of a 429 / 503, or the default after an unavailable platform) is honoured across invocations; nothing is reported before it.
      const until = rep.backoff ? await rep.backoff.get() : 0;
      if (now < until) { parts.push('report=BACKOFF'); return parts.join(' '); }
      // Due entries: the persisted cursor when a cursor port is supplied (one page per pump); otherwise the first due page within a bounded walk (the register is one bounded cell, so the walk is cheap).
      let cursor = rep.cursor ? await rep.cursor.get() : null; let pg = await rep.register.page(cursor, 90); let due = dueForReport(pg.entries, now);
      for (let hops = 0; !rep.cursor && due.length === 0 && pg.nextCursor !== null && hops < 12; hops++) { cursor = pg.nextCursor; pg = await rep.register.page(cursor, 90); due = dueForReport(pg.entries, now); }
      if (due.length > 0) {
        const res = await rep.port.report(due.map((d) => ({ accountId: d.accountId, updatedAt: d.updatedAt })));
        if (res.status === 'OK') {
          if (rep.backoff && until !== 0) await rep.backoff.set(0);
          void cycleMsFromHeader(res.cyclePeriodMs === undefined ? undefined : res.cyclePeriodMs / 1000);
          let queued = 0, deferred = 0, removed = 0; const retryNow = new Set<string>(); const updated: string[] = [];
          for (const g of res.accounts) if (g.status === 'updated' && due.some((d) => d.accountId === g.accountId)) updated.push(g.accountId);
          for (const id of closedAccounts(due, res.accounts)) {
            const d = await rep.actors.deriveForErasure(id);
            if (d.status === 'NO_SECRET' || d.status === 'INVALID_ACCOUNT') { await rep.register.remove(id); removed++; continue; }   // no pseudonym of any account was ever stored: only the register row itself is personal data, and it is erased now
            if (d.status !== 'OK' || d.actor.kind !== 'PSEUDONYM') { deferred++; retryNow.add(id); continue; }   // never dropped and never marked reported: it is asked again on the next pump
            const s = await startClosureErasure(p.erasure, d.actor.ref);
            if (s.ok && s.started) { await rep.register.remove(id); queued++; } else { deferred++; retryNow.add(id); }   // another job is open: retried on the next pump
          }
          const reportedIds = due.map((d) => d.accountId).filter((id) => !retryNow.has(id));
          if (updated.length > 0 && rep.register.markUpdated) await rep.register.markUpdated(updated, now);
          await rep.register.markReported(reportedIds.filter((id) => !updated.includes(id)), now);
          parts.push(`report=${due.length} closedQueued=${queued} closedRemoved=${removed} closedDeferred=${deferred} updated=${updated.length}`);
        } else {
          const wait = Math.max(0, res.retryAfterMs ?? DEFAULT_BACKOFF_MS);
          if (rep.backoff) await rep.backoff.set(now + wait);
          parts.push(`report=UNAVAILABLE backoffMs=${wait}`);
        }
      }
      if (rep.cursor) await rep.cursor.set(pg.nextCursor);
    } catch { parts.push('report=REGISTER_UNAVAILABLE'); }   // fixed code: the register is kept, nothing is claimed reported
  }
  return parts.length === 0 ? null : parts.join(' ');
}
