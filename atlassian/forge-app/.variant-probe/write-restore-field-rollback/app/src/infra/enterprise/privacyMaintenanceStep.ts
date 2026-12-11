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
import { runAttributionMigration } from './attributionMigrationService';
import { MIGRATABLE_FAMILIES, runPolicyChangeLinkMigration, runRecordLinkMigration } from './decisionLinkMigrationService';
import { createSlotLinkStore } from './attributionStore';
import { erasureStatus } from './identityErasureService';
import { resumePendingRedactions, type RedactionPorts } from './freeTextRedactionService';

/** R77: default-OFF flag for the bounded maintenance pass that migrates the v1 actor links of the decision / approval / exception / verification / policy-evaluation families and the verification-policy change links. Migration SEALS legacy links from now on; it is not proof that a legacy link was authentic when written (SEALING_BASIS). Anything but the exact value ON is OFF. */
export const ATTRIBUTION_MIGRATION_FLAG = 'ENTERPRISE_ATTRIBUTION_MIGRATION';
export const attributionMigrationEnabled = (env: Readonly<Record<string, string | undefined>> | undefined): boolean => env !== undefined && env !== null && typeof env === 'object' && env[ATTRIBUTION_MIGRATION_FLAG] === 'ON';
/** Links examined per family per invocation (the pass is resumable from its persisted cursor). */
export const RECORD_MIGRATION_MAX_LINKS = 20;
export interface PrivacyStepPorts { /** R77: flag-gated record-family link migration; absent or enabled=false: NOTHING is read or written for it. */ readonly recordMigration?: { readonly enabled: boolean; readonly maxLinks?: number }; readonly erasure: ErasurePorts; /** R76 PRIV4: resumes (bounded) the free-text redactions whose certificate is PENDING (FREE_FLOOR, like the erasure resume). Absent: not resumed here. */ readonly redaction?: RedactionPorts; readonly reporting?: { readonly port: PrivacyReportPort; readonly register: AccountRegister; readonly actors: Pick<ActorService, 'deriveForErasure'>; readonly cursor?: { get(): Promise<string | null>; set(c: string | null): Promise<void> } } }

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
  if (p.recordMigration?.enabled === true && e.bindingKeys && e.scopeDigest) {   // R77: default OFF (ENTERPRISE_ATTRIBUTION_MIGRATION). Pending is reported as pending, never as success.
    for (const kind of MIGRATABLE_FAMILIES) {
      try {
        const m = await runRecordLinkMigration({ store: e.store, kv: e.kv as never, links: e.links, slots: createSlotLinkStore(e.kv as never), keys: e.bindingKeys, scopeDigest: e.scopeDigest, maxLinks: p.recordMigration.maxLinks ?? RECORD_MIGRATION_MAX_LINKS, allowed: async () => { const s = await erasureStatus(e); return !('code' in s) && !s.open; } }, kind);
        if (m.status === 'MIGRATION_PENDING') parts.push(`recordLinkMigration.${kind}=MIGRATION_PENDING:${m.blocked ?? m.nextAction} migrated=${m.migrated} skipped=${Object.values(m.skipped).reduce((a, b) => a + b, 0)}`);
        else if (m.migrated > 0) parts.push(`recordLinkMigration.${kind}=COMPLETE migrated=${m.migrated}`);
      } catch { parts.push(`recordLinkMigration.${kind}=MIGRATION_PENDING:RESUME_MIGRATION`); }
    }
    try {   // the verification-policy change links (`vpc_`): the last link family; same flag, budget, cursor and erasure deferral
      const m = await runPolicyChangeLinkMigration({ kv: e.kv as never, links: e.links, slots: createSlotLinkStore(e.kv as never), keys: e.bindingKeys, scopeDigest: e.scopeDigest, maxLinks: p.recordMigration.maxLinks ?? RECORD_MIGRATION_MAX_LINKS, allowed: async () => { const s = await erasureStatus(e); return !('code' in s) && !s.open; } });
      if (m.status === 'MIGRATION_PENDING') parts.push(`recordLinkMigration.POLICY_CHANGE=MIGRATION_PENDING:${m.blocked ?? m.nextAction} migrated=${m.migrated} skipped=${Object.values(m.skipped).reduce((a, b) => a + b, 0)}`);
      else if (m.migrated > 0) parts.push(`recordLinkMigration.POLICY_CHANGE=COMPLETE migrated=${m.migrated}`);
    } catch { parts.push('recordLinkMigration.POLICY_CHANGE=MIGRATION_PENDING:RESUME_MIGRATION'); }
  }
  if (p.redaction) {
    try { const m = await resumePendingRedactions(p.redaction); if (m.resumed > 0 || m.stillPending > 0) parts.push(`freeTextRedaction=resumed:${m.resumed} pending:${m.stillPending}`); }
    catch { parts.push('freeTextRedaction=MIGRATION_PENDING:RESUME_REDACTION'); }   // fixed code: never success
  }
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
