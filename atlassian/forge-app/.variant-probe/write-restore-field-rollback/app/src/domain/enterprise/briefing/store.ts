import { contentHashOf } from '../canonical';
import type { BriefingStore } from './ports';
import type { Briefing } from './types';

/** True when the stored briefing's content hash matches its content. A copy that was altered after generation fails. */
export function verifyBriefing(b: Briefing): boolean {
  if (!b || typeof b !== 'object' || typeof b.contentHash !== 'string') return false;
  const { contentHash, ...body } = b;
  try { return contentHashOf(body) === contentHash; } catch { return false; }
}
/** Reference create-only store (tests and the single-process seam). The production adapter must provide the same create-only semantics. */
export function memoryBriefingStore(): BriefingStore & { readonly records: Map<string, Briefing> } {
  const records = new Map<string, Briefing>();
  return {
    records,
    async create(b) { const e = records.get(b.briefingId); if (e) return e.contentHash === b.contentHash ? 'EXISTS' : 'CONFLICT'; records.set(b.briefingId, structuredClone(b)); return 'CREATED'; },
    async get(id) { const b = records.get(id); return b ? structuredClone(b) : null; },
    async latest(k) { let best: Briefing | null = null; for (const b of records.values()) if (b.audienceKey === k && (!best || b.periodIndex > best.periodIndex)) best = b; return best ? structuredClone(best) : null; },
  };
}
