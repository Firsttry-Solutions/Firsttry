/**
 * R75: RemediationHistoryReadPort over the GovernanceStore (read-only; no write, no Jira call). It depends only on the public read API of remediationHistory
 * (`loadHistory`, `historyHeadKey`, `historyStatus`). R75 model: history and operational state belong to the SUBJECT (stable finding+resource scope `fsc_`, else the review item), resolved by `subjectOf`; several campaign items of one finding are ONE subject, reported once (under the first item seen). Continuation segments are loaded by `loadHistory`. A history with missing leading records (INCOMPLETE) is exported as a gap, never as complete: EXPIRED_RETENTION when its newest event is past the 365-day class, else UNAVAILABLE. Items are enumerated from the campaigns (not from the decision ledgers,
 * because a link event can exist before any decision). Bounded: more than MAX_ITEMS review items, or an unreadable enumeration, answers UNAVAILABLE (never a partial count).
 * Per item: a valid history -> its events; an invalid history -> a typed state (EXPIRED when its newest anchored event is past the 365-day KVS class, else UNAVAILABLE);
 * events the operational ledger proves but the chain does not hold yet -> `pending`. Past `maxEvents` loaded events the remaining items are OMITTED_SIZE (head count only).
 * What it cannot see: a DELETED history leaves no tombstone (delete-all removes ledger and history together), so DELETED is never produced here.
 */
import type { GovernanceStore } from '../../domain/enterprise/decisions';
import { TTL_CLASSES } from '../../domain/enterprise/storageKeys';
import { parseUtcIso } from '../../domain/enterprise/canonical';
import { historyHeadKey, historyStatus, loadHistory } from '../../domain/enterprise/remediationHistory';
import { type LinkLedger } from '../../domain/enterprise/remediationDiscovery';
import { ledgerKey } from '../../domain/enterprise/remediationDiscovery';
import type { LinkEventPayload } from '../../domain/enterprise/decisions/linkEventPayload';
import type { EventView, HistorySourceItem, RemediationHistoryReadPort } from '../../domain/enterprise/reporting/remediationHistoryExport';
import { nextItemIds, type CampaignRecordReader } from './decisionPorts';

export const HISTORY_MAX_ITEMS = 500;
const DAY_MS = 86_400_000;
export interface HistoryReaderDeps {
  readonly governance: GovernanceStore | undefined; readonly campaigns: CampaignRecordReader | undefined; readonly nowMs: () => number;
  /** Authoritative state id of a review item (resolvers/enterprise/modules/remediation.ts `remediationSubjectOf`); absent: the review item itself. */
  readonly subjectOf?: (reviewItemId: string) => Promise<{ subjectId: string; key: string }>;
}

/** A ledger cell that does not parse or validate is UNREADABLE (never read as "no ledger"); no cell is null. */
async function readLedger(store: GovernanceStore, key: string, findingScoped: boolean, id: string): Promise<LinkLedger | null | 'UNREADABLE'> {
  const cell = await store.get(key); if (!cell) return null;
  try { const l = JSON.parse(cell.value) as LinkLedger; return l && l.v === 1 && (findingScoped || l.reviewItemId === id) && Array.isArray(l.links) && Array.isArray(l.events) ? l : 'UNREADABLE'; } catch { return 'UNREADABLE'; }
}

export function createRemediationHistoryReader(d: HistoryReaderDeps): RemediationHistoryReadPort {
  return {
    async load(maxEvents) {
      const store = d.governance; if (!store || !d.campaigns) return { status: 'UNAVAILABLE' };
      const out: HistorySourceItem[] = []; let loaded = 0; let seen = 0; let cursor: string | null = null; const done = new Set<string>();
      try {
        do {
          const page = await nextItemIds(d.campaigns, cursor, 10);
          for (const id of page.ids) {
            if (++seen > HISTORY_MAX_ITEMS) return { status: 'UNAVAILABLE' };
            const sub = d.subjectOf ? await d.subjectOf(id) : { subjectId: id, key: ledgerKey(id) };
            if (done.has(sub.subjectId)) continue; done.add(sub.subjectId);
            const cell = await store.get(historyHeadKey(sub.subjectId));
            const ledgerRead = await readLedger(store, sub.key, sub.subjectId !== id, id);
            if (ledgerRead === 'UNREADABLE') { out.push({ reviewItemId: id, findingId: '', projectId: null, state: 'UNAVAILABLE', eventCount: null, headHash: null, events: [], pending: 0 }); continue; }   // an unreadable ledger is a fault, not an absent one
            const ledger = ledgerRead;
            const pend = async (): Promise<number> => (ledger ? (await historyStatus(store, sub.subjectId, ledger)).pending : 0);
            if (!cell) { const n = await pend(); if (ledger && n > 0) out.push({ reviewItemId: id, findingId: ledger.findingId, projectId: ledger.projectId, state: 'OK', eventCount: 0, headHash: null, events: [], pending: n }); continue; }
            let head: { entries?: unknown[]; lastAtUtc?: string; segment?: number } | null = null; try { head = JSON.parse(cell.value); } catch { head = null; }
            const count = head && Array.isArray(head.entries) ? head.entries.length + ((head.segment ?? 1) - 1) * 200 : null;   // archived segments are full (200 entries each)
            if (count !== null && loaded + count > maxEvents) { out.push({ reviewItemId: id, findingId: ledger?.findingId ?? '', projectId: ledger?.projectId ?? null, state: 'OMITTED_SIZE', eventCount: count, headHash: null, events: [], pending: 0 }); continue; }
            const h = await loadHistory(store, sub.subjectId);
            if (h.status !== 'OK' || !h.history.head || h.history.expired > 0) {
              const last = head && typeof head.lastAtUtc === 'string' ? parseUtcIso(head.lastAtUtc) : null;
              const partial = h.status === 'OK' && h.history.expired > 0;   // INCOMPLETE: leading records expired by retention
              const expired = (partial || (h.status === 'INVALID' && h.code === 'HISTORY_RECORD_MISSING')) && last !== null && d.nowMs() - last > TTL_CLASSES.AUDIT_PERIOD_MAX_365D.value * DAY_MS;   // missing records are EXPIRED only past the 365-day class, else UNAVAILABLE (a fault is never called an expiry)
              out.push({ reviewItemId: id, findingId: ledger?.findingId ?? '', projectId: ledger?.projectId ?? null, state: expired ? 'EXPIRED' : 'UNAVAILABLE', eventCount: count, headHash: null, events: [], pending: 0 });
              continue;
            }
            const recs = h.history.records; const first = recs[0].payload as unknown as LinkEventPayload;
            const events: EventView[] = recs.map(r => { const p = r.payload as unknown as LinkEventPayload; return { sequence: p.sequence, atUtc: p.eventAtUtc ?? r.createdAtUtc, event: p.event, source: p.source, confidence: p.confidence, humanAction: p.humanAction, actor: r.actor, issueId: p.issueId, evidence: { snapshotId: p.evidence.snapshotId, contentHash: p.evidence.contentHash }, observationHash: p.observationHash }; });
            loaded += events.length;
            out.push({ reviewItemId: id, findingId: first.findingId, projectId: first.projectId, state: 'OK', eventCount: events.length, headHash: h.history.head.headHash, events, pending: await pend() });
          }
          cursor = page.next;
        } while (cursor !== null);
      } catch { return { status: 'UNAVAILABLE' }; }
      return { status: 'OK', items: out };
    },
  };
}
