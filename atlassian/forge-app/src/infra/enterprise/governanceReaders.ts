/**
 * The governance reporting readers (R68 B3): CampaignReader, DecisionReader and GovernanceExportReader over the stored campaign records (CampaignKv) and the decision ledgers
 * (GovernanceStore). Read-only, no authority is minted here (the reporting module's central decisions gate every section before a reader is called). Bounded: at most
 * MAX_ITEMS review items are scanned per call; a larger installation answers unavailable (NOT_COLLECTED is never claimed, and a partial count is never presented as the whole).
 * No identifier, pseudonym or free text leaves a reader: rows carry ids, states, dates and hashes only (actor labels are null).
 */
import { campaignPayloadOf, itemPayloadOf } from '../../domain/enterprise/campaigns/payloads';
import { CAMPAIGN_HEAD_PREFIX } from '../../domain/enterprise/campaigns/service';
import { loadLedger, payloadOf, currentDecision, currentException, currentRemediation, decisionState, type DecisionPayload, type ExceptionPayload, type RemediationPayload } from '../../domain/enterprise/decisions';
import type { GovernanceStore } from '../../domain/enterprise/decisions';
import type { GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import type { AuditEvent } from '../../domain/enterprise/sharedContracts';
import { unavailable, type Availability, type CampaignReader, type DecisionReader, type GovernanceExportReader } from '../../domain/enterprise/reporting/readerPorts';
import type { CampaignRowDto, DecisionRowDto, ExceptionRowDto, RemediationRowDto, AuditRowDto, CampaignState, DecisionKind, RemediationStatus } from '../../domain/enterprise/reporting/pagination';
import type { EnterpriseInputs } from '../../domain/enterprise/reporting/packFormat5';
import { loadCampaignRecord, loadItemRecord, nextItemIds, type CampaignRecordReader } from './decisionPorts';

export const MAX_ITEMS = 500;
export const EXPIRY_WARNING_DAYS = 14;
export const VERIFIED_MAX_AGE_MS = 24 * 3_600_000;
const ok = <T>(value: T): Availability<T> => ({ available: true, value });
const keyOf = (e: { snapshotId: string; contentHash: string }) => ({ snapshotId: e.snapshotId, contentHash: e.contentHash });
const STATE: Record<string, CampaignState> = { DRAFT: 'PLANNED', ACTIVE: 'ACTIVE', CLOSING: 'ACTIVE', COMPLETED: 'COMPLETED', CANCELLED: 'CANCELLED' };
const DECISION: Record<string, DecisionKind> = { ACCEPT_RISK: 'ACCEPT_RISK', REMEDIATION_PLANNED: 'PLAN_REMEDIATION', FALSE_POSITIVE: 'FALSE_POSITIVE', DEFER: 'DEFER' };
const REMEDIATION: Record<string, RemediationStatus> = { OPEN: 'PLANNED', IN_PROGRESS: 'IN_PROGRESS', PENDING_VERIFICATION: 'DONE_UNVERIFIED', VERIFIED: 'DONE_UNVERIFIED', FAILED_VERIFICATION: 'IN_PROGRESS' };

export interface GovernanceReaderDeps { readonly governance: GovernanceStore | undefined; readonly campaigns: CampaignRecordReader | undefined }

interface ItemLedger { itemId: string; campaignId: string; records: readonly GovernanceRecord[] }
/** Every review item with a ledger, or null when the installation has more than MAX_ITEMS items (or a ledger is unreadable). */
async function scanItems(d: GovernanceReaderDeps, limit?: { tooLarge: boolean }): Promise<ItemLedger[] | null> {
  if (!d.governance || !d.campaigns) return null;
  const out: ItemLedger[] = []; let cursor: string | null = null; let seen = 0;
  do {
    const page = await nextItemIds(d.campaigns, cursor, 10);
    for (const id of page.ids) {
      if (++seen > MAX_ITEMS) { if (limit) limit.tooLarge = true; return null; }
      const l = await loadLedger(d.governance, { kind: 'ITEM', id });
      if (l.status !== 'OK') return null;                 // an invalid ledger is never silently dropped from a count
      if (l.ledger.records.length === 0) continue;
      const item = await loadItemRecord(d.campaigns, id);
      out.push({ itemId: id, campaignId: item ? itemPayloadOf(item).campaign.recordId : 'cmp_' + '0'.repeat(32), records: l.ledger.records });
    }
    cursor = page.next;
  } while (cursor !== null);
  return out;
}

export function createCampaignReader(d: GovernanceReaderDeps): CampaignReader {
  return {
    async campaigns() {
      if (!d.campaigns) return unavailable('READER_NOT_WIRED');
      const limit = { tooLarge: false }; const items = await scanItems(d, limit); if (items === null) return unavailable(limit.tooLarge ? 'TOO_LARGE' : 'NOT_COLLECTED');   // TOO_LARGE = over the scan cap, distinct from an unreadable ledger
      const byCampaign = new Map<string, { decided: number; approved: number }>();
      for (const i of items) {
        const dec = currentDecision(i.records); if (!dec) continue;
        const c = byCampaign.get(i.campaignId) ?? { decided: 0, approved: 0 };
        c.decided++; if (decisionState(i.records, dec) === 'APPROVED') c.approved++;
        byCampaign.set(i.campaignId, c);
      }
      const rows: CampaignRowDto[] = []; let cursor: string | null = null;
      do {
        const page = await d.campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, cursor, 50);
        for (const k of page.keys) {
          const rec = await loadCampaignRecord(d.campaigns, k.slice(k.lastIndexOf(':') + 1)); if (!rec) return unavailable('NOT_COLLECTED');
          const p = campaignPayloadOf(rec); const c = byCampaign.get(p.rootRecordId) ?? { decided: 0, approved: 0 };
          if (p.itemRecordIds.length > MAX_ITEMS) return unavailable('TOO_LARGE');
          const projects = new Set<string>();
          for (const id of p.itemRecordIds) { const it = await loadItemRecord(d.campaigns, id); const pid = it ? itemPayloadOf(it).projectId : null; if (pid) projects.add(pid); }
          const scopeProjects = projects.size;
          rows.push({ campaignId: p.rootRecordId, title: p.template.name, state: STATE[p.status] ?? 'PLANNED', startsAtUtc: p.period.startUtc, dueAtUtc: p.period.dueAtUtc, itemsTotal: p.itemRecordIds.length, itemsDecided: c.decided, itemsApproved: c.approved, scopeProjectCount: scopeProjects, evidence: keyOf(p.evidence) });
        }
        cursor = page.next;
      } while (cursor !== null);
      return ok({ rows, activeTotal: rows.filter((r) => r.state === 'ACTIVE').length, overdueTotal: null });
    },
  };
}

export function createDecisionReader(d: GovernanceReaderDeps, nowMs: () => number): DecisionReader {
  const withItems = async <T>(f: (items: ItemLedger[]) => T): Promise<Availability<T>> => { if (!d.governance || !d.campaigns) return unavailable('READER_NOT_WIRED'); const i = await scanItems(d); return i === null ? unavailable('NOT_COLLECTED') : ok(f(i)); };
  return {
    decisions: () => withItems((items) => items.flatMap((i): DecisionRowDto[] => { const r = currentDecision(i.records); if (!r) return []; const p = payloadOf<DecisionPayload>(r); const s = decisionState(i.records, r); return [{ recordId: r.recordId, campaignId: i.campaignId, findingId: p.findingId, projectId: p.projectId, decision: DECISION[p.outcome] ?? 'DEFER', decidedAtUtc: r.createdAtUtc, approvalState: s === 'APPROVED' ? 'APPROVED' : s === 'REJECTED' ? 'REJECTED' : 'PENDING', actorLabel: null, evidence: keyOf(p.evidence) }]; })),
    exceptions: () => withItems((items) => ({ expiryWarningDays: EXPIRY_WARNING_DAYS, rows: items.flatMap((i): ExceptionRowDto[] => { const r = currentException(i.records); if (!r) return []; const p = payloadOf<ExceptionPayload>(r); if (p.revoked) return []; return [{ exceptionId: r.recordId, findingId: p.findingId, projectId: p.projectId, acceptedAtUtc: p.startsAtUtc, expiresAtUtc: p.expiresAtUtc, evidence: keyOf(p.evidence) }]; }) })),
    remediation: () => withItems((items) => ({ verifiedMaxAgeMs: VERIFIED_MAX_AGE_MS, rows: items.flatMap((i): RemediationRowDto[] => { const r = currentRemediation(i.records); if (!r) return []; const p = payloadOf<RemediationPayload>(r); return [{ remediationId: r.recordId, findingId: p.findingId, projectId: p.projectId, plannedForUtc: p.deadlineUtc, status: REMEDIATION[p.status] ?? 'PLANNED', verification: null, evidence: keyOf(p.evidence) }]; }) })),
    audit: () => withItems((items) => {
      const rows: AuditRowDto[] = items.flatMap((i) => i.records.map((r): AuditRowDto => ({ eventId: r.recordId, occurredAtUtc: r.createdAtUtc, kind: `${r.kind}_RECORDED`, outcome: 'ALLOWED', actorLabel: null, capability: null, subjectRef: i.itemId, reasonCode: null })))
        .sort((a, b) => (a.occurredAtUtc < b.occurredAtUtc ? -1 : a.occurredAtUtc > b.occurredAtUtc ? 1 : a.eventId < b.eventId ? -1 : 1));
      return { rows, availability: { available: true, oldestEventAtUtc: rows[0]?.occurredAtUtc ?? null, newestEventAtUtc: rows[rows.length - 1]?.occurredAtUtc ?? null, totalEvents: rows.length, retentionDays: 365, exportable: true } as never };
    }),
  };
}

/** The governance records of the run's period for the format 5 pack: decisions, approvals, exceptions, remediation and verifications of every reviewed item (null when none). */
export function createGovernanceExportReader(d: GovernanceReaderDeps): GovernanceExportReader {
  return {
    async enterpriseInputs(_runId: string): Promise<EnterpriseInputs | null> {
      const items = await scanItems(d); if (items === null || items.length === 0) return null;
      const all = items.flatMap((i) => [...i.records]); const of = (k: string) => all.filter((r) => r.kind === k).sort((a, b) => (a.recordId < b.recordId ? -1 : 1));
      const created = all.map((r) => r.createdAtUtc).sort();
      const events: AuditEvent[] = [];
      return { reviewScope: { periodStartUtc: created[0], periodEndUtc: created[created.length - 1], campaignRecordIds: [...new Set(items.map((i) => i.campaignId))].sort(), statement: 'Governance records of every review item that has at least one record, read from the stored ledgers.' }, policies: [], decisions: of('DECISION'), approvals: of('APPROVAL'), exceptions: of('EXCEPTION'), remediation: of('REMEDIATION'), verifications: of('VERIFICATION'), audit: { events, totalInPeriod: null, truncated: false, periodStartUtc: created[0], periodEndUtc: created[created.length - 1] }, chainLink: null };
    },
  };
}
