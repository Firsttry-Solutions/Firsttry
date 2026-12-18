/**
 * Test support (runtime builder E1): in-memory implementations of the CampaignReader / DecisionReader ports (the real adapters are Integration C's and D's) that COUNT
 * every call, so a test can prove "zero reads of licensed sections" when the licence check fails. Data is the deterministic dashboard fixtures; nothing is a production value.
 */
import type { Availability, AuditList, CampaignList, CampaignReader, DecisionReader, ExceptionList, RemediationList } from '../../../src/domain/enterprise/reporting/readerPorts';
import type { CampaignRowDto, DecisionRowDto, AuditRowDto } from '../../../src/domain/enterprise/reporting/pagination';
import { campaignRows, exceptionRows, remediationRows, audit, day, key, evRef } from '../reporting/dashboardFixtures.mts';

export interface Counted { calls: { campaigns: number; decisions: number; exceptions: number; remediation: number; audit: number; governance: number }; total(): number }

export const manyCampaigns = (n: number): CampaignRowDto[] => Array.from({ length: n }, (_, i) => ({ campaignId: `cmp_${String(i).padStart(4, '0')}`, title: `Review ${i}`, state: (['ACTIVE', 'PLANNED', 'COMPLETED', 'CANCELLED'] as const)[i % 4], startsAtUtc: day(-30), dueAtUtc: day(i % 50), itemsTotal: 10, itemsDecided: i % 10, itemsApproved: i % 5, scopeProjectCount: 5, evidence: key(evRef()) }));
export const decisionRows = (n: number): DecisionRowDto[] => Array.from({ length: n }, (_, i) => ({ recordId: `dec_${String(i).padStart(4, '0')}`, campaignId: i % 2 ? 'cmp_a' : 'cmp_b', findingId: 'PUBLIC_PROJECT_ACCESS', projectId: String(10000 + i), decision: (['ACCEPT_RISK', 'PLAN_REMEDIATION', 'FALSE_POSITIVE', 'DEFER'] as const)[i % 4], decidedAtUtc: day(-(i % 40), i % 24), approvalState: 'PENDING', actorLabel: 'Actor 1', evidence: key(evRef()) }));
export const auditRows = (n: number): AuditRowDto[] => Array.from({ length: n }, (_, i) => ({ eventId: `evt_${String(i).padStart(6, '0')}`, occurredAtUtc: day(-(i % 30), i % 24), kind: 'EXPORT_OPENED', outcome: (['ALLOWED', 'DENIED', 'FAILED'] as const)[i % 3], actorLabel: null, capability: 'EXPORT_EVIDENCE', subjectRef: null, reasonCode: null }));

export function memoryReaders(o: { campaigns?: number; decisions?: number; audit?: number; throwOn?: 'campaigns' | 'decisions' | 'exceptions' | 'remediation' | 'audit' } = {}): { campaigns: CampaignReader; decisions: DecisionReader } & Counted {
  const calls = { campaigns: 0, decisions: 0, exceptions: 0, remediation: 0, audit: 0, governance: 0 };
  const guard = (k: NonNullable<typeof o.throwOn>) => { if (o.throwOn === k) throw new Error(`reader ${k} failed`); };
  const ok = <T,>(value: T): Availability<T> => ({ available: true, value });
  const campaigns: CampaignReader = { campaigns: async () => { calls.campaigns++; guard('campaigns'); const rows = o.campaigns === undefined ? campaignRows() : manyCampaigns(o.campaigns); return ok<CampaignList>({ rows, activeTotal: rows.filter(r => r.state === 'ACTIVE').length, overdueTotal: 1 }); } };
  const decisions: DecisionReader = {
    decisions: async () => { calls.decisions++; guard('decisions'); return ok(decisionRows(o.decisions ?? 6)); },
    exceptions: async () => { calls.exceptions++; guard('exceptions'); return ok<ExceptionList>({ rows: exceptionRows(), expiryWarningDays: 14 }); },
    remediation: async () => { calls.remediation++; guard('remediation'); return ok<RemediationList>({ rows: remediationRows(), verifiedMaxAgeMs: 30 * 86_400_000 }); },
    audit: async () => { calls.audit++; guard('audit'); return ok<AuditList>({ rows: auditRows(o.audit ?? 8), availability: audit() }); },
  };
  return { campaigns, decisions, calls, total: () => Object.values(calls).reduce((a, b) => a + b, 0) };
}
