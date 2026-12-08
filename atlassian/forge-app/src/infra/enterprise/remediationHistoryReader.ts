/**
 * R75: RemediationHistoryReadPort over the GovernanceStore (read-only; no write, no Jira call). It depends only on the public read API of remediationHistory
 * (`loadHistory`, `historyHeadKey`, `deriveEvents`, `eventKey`) and of remediationDiscovery (`ledgerKey`). Items are enumerated from the campaigns (not from the decision ledgers,
 * because a link event can exist before any decision). Bounded: more than MAX_ITEMS review items, or an unreadable enumeration, answers UNAVAILABLE (never a partial count).
 * Per item: a valid history -> its events; an invalid history -> a typed state (EXPIRED when its newest anchored event is past the 365-day KVS class, else UNAVAILABLE);
 * events the operational ledger proves but the chain does not hold yet -> `pending`. Past `maxEvents` loaded events the remaining items are OMITTED_SIZE (head count only).
 * What it cannot see: a DELETED history leaves no tombstone (delete-all removes ledger and history together), so DELETED is never produced here.
 */
import type { GovernanceStore } from '../../domain/enterprise/decisions';
import { deriveRecordId } from '../../domain/enterprise/governanceRecord';
import { TTL_CLASSES } from '../../domain/enterprise/storageKeys';
import { parseUtcIso } from '../../domain/enterprise/canonical';
import { deriveEvents, eventKey, historyHeadKey, loadHistory } from '../../domain/enterprise/remediationHistory';
import { ledgerKey, type LinkLedger } from '../../domain/enterprise/remediationDiscovery';
import type { LinkEventPayload } from '../../domain/enterprise/decisions/linkEventPayload';
import type { EventView, HistorySourceItem, RemediationHistoryReadPort } from '../../domain/enterprise/reporting/remediationHistoryExport';
import { nextItemIds, type CampaignRecordReader } from './decisionPorts';

export const HISTORY_MAX_ITEMS = 500;
const DAY_MS = 86_400_000;
export interface HistoryReaderDeps { readonly governance: GovernanceStore | undefined; readonly campaigns: CampaignRecordReader | undefined; readonly nowMs: () => number }

async function readLedger(store: GovernanceStore, id: string): Promise<LinkLedger | null> {
  const cell = await store.get(ledgerKey(id)); if (!cell) return null;
  try { const l = JSON.parse(cell.value) as LinkLedger; return l && l.v === 1 && l.reviewItemId === id && Array.isArray(l.links) && Array.isArray(l.events) ? l : null; } catch { return null; }
}
/** Events the operational ledger proves that the chain does not hold (isolated so a change of the anchoring contract touches one line). */
const pendingOf = (ledger: LinkLedger | null, have: ReadonlySet<string>): number =>
  ledger === null ? 0 : deriveEvents(ledger).filter(s => !have.has(deriveRecordId('REMEDIATION', eventKey(ledger.reviewItemId, s.event, s.issueId, s.discriminator)))).length;

export function createRemediationHistoryReader(d: HistoryReaderDeps): RemediationHistoryReadPort {
  return {
    async load(maxEvents) {
      const store = d.governance; if (!store || !d.campaigns) return { status: 'UNAVAILABLE' };
      const out: HistorySourceItem[] = []; let loaded = 0; let seen = 0; let cursor: string | null = null;
      try {
        do {
          const page = await nextItemIds(d.campaigns, cursor, 10);
          for (const id of page.ids) {
            if (++seen > HISTORY_MAX_ITEMS) return { status: 'UNAVAILABLE' };
            const cell = await store.get(historyHeadKey(id));
            const ledger = await readLedger(store, id);
            if (!cell) { if (ledger && pendingOf(ledger, new Set()) > 0) out.push({ reviewItemId: id, findingId: ledger.findingId, projectId: ledger.projectId, state: 'OK', eventCount: 0, headHash: null, events: [], pending: pendingOf(ledger, new Set()) }); continue; }
            let head: { entries?: unknown[]; lastAtUtc?: string } | null = null; try { head = JSON.parse(cell.value); } catch { head = null; }
            const count = head && Array.isArray(head.entries) ? head.entries.length : null;
            if (count !== null && loaded + count > maxEvents) { out.push({ reviewItemId: id, findingId: ledger?.findingId ?? '', projectId: ledger?.projectId ?? null, state: 'OMITTED_SIZE', eventCount: count, headHash: null, events: [], pending: 0 }); continue; }
            const h = await loadHistory(store, id);
            if (h.status !== 'OK' || !h.history.head) {
              const last = head && typeof head.lastAtUtc === 'string' ? parseUtcIso(head.lastAtUtc) : null;
              const expired = h.status === 'INVALID' && h.code === 'HISTORY_RECORD_MISSING' && last !== null && d.nowMs() - last > TTL_CLASSES.AUDIT_PERIOD_MAX_365D.value * DAY_MS;
              out.push({ reviewItemId: id, findingId: ledger?.findingId ?? '', projectId: ledger?.projectId ?? null, state: expired ? 'EXPIRED' : 'UNAVAILABLE', eventCount: count, headHash: null, events: [], pending: 0 });
              continue;
            }
            const recs = h.history.records; const first = recs[0].payload as unknown as LinkEventPayload;
            const events: EventView[] = recs.map(r => { const p = r.payload as unknown as LinkEventPayload; return { sequence: p.sequence, atUtc: r.createdAtUtc, event: p.event, source: p.source, confidence: p.confidence, humanAction: p.humanAction, actor: r.actor, issueId: p.issueId, evidence: { snapshotId: p.evidence.snapshotId, contentHash: p.evidence.contentHash }, observationHash: p.observationHash }; });
            loaded += events.length;
            out.push({ reviewItemId: id, findingId: first.findingId, projectId: first.projectId, state: 'OK', eventCount: events.length, headHash: h.history.head.headHash, events, pending: pendingOf(ledger, new Set(recs.map(r => r.recordId))) });
          }
          cursor = page.next;
        } while (cursor !== null);
      } catch { return { status: 'UNAVAILABLE' }; }
      return { status: 'OK', items: out };
    },
  };
}
