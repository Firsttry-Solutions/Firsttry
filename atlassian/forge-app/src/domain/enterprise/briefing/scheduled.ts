/**
 * generate-if-due (pure unit; NOT wired into the pump: another workstream owns that). Ports: clock, period store (commit markers), briefing store (create-only),
 * readers, system authority (generation has no user identity) and an entitlement gate. Order: entitlement first (unlicensed: nothing read, nothing created),
 * then recovery of an interrupted run, then the due computation, then generation, then the commit marker.
 *
 * Idempotency: one briefing id per audience and period; create-only store; the marker is create-only too. Interruption: a briefing stored without its marker is
 * re-verified and its marker is committed on the next call (RECOVERED), it is never regenerated with different content. Missed periods give one current
 * briefing (campaign recurrence semantics) and a skipped count.
 */
import type { AuthDecision, Capability } from '../sharedContracts';
import type { RecurrenceRule } from '../campaigns/recurrence';
import { briefingDue } from './due';
import { roleSlotAuthorizer } from './authorizer';
import { generateBriefing, SOURCE_CAPABILITY } from './generate';
import type { BriefingReaders, BriefingStore } from './ports';
import { verifyBriefing } from './store';
import type { Audience } from './types';

export interface Clock { nowUtc(): string }
export interface PeriodMarker { readonly index: number; readonly briefingId: string; readonly contentHash: string; readonly committedAtUtc: string }
/** Create-only commit markers: `commit` of an existing (audience, index) is EXISTS and changes nothing. */
export interface PeriodStore { last(audienceKey: string): Promise<PeriodMarker | null>; commit(audienceKey: string, m: PeriodMarker): Promise<'COMMITTED' | 'EXISTS'> }
export type AudienceSpec = { readonly kind: 'ADMIN' | 'ROLE_SLOT'; readonly roleSlot: Audience['roleSlot'] };
/** The system actor that generates (no user identity). It answers only for the audience's SOURCE capabilities; it never stands in for a viewer. */
export interface SystemAuthority { authorize(audience: AudienceSpec, capability: Capability): Promise<AuthDecision> | AuthDecision }
/** True while the entitlement allows generation (adapter: licensing.scheduledRunGate run). */
export interface EntitlementPort { generationAllowed(): Promise<boolean> }

const SOURCES: readonly Capability[] = [SOURCE_CAPABILITY.EVIDENCE, SOURCE_CAPABILITY.GOVERNANCE, SOURCE_CAPABILITY.AUDIT];
/** Default authority: an ADMIN audience may contain the three read sources; a role audience only those its slot holds (the same central table). */
export const staticSystemAuthority: SystemAuthority = {
  authorize: (a, c) => a.kind === 'ADMIN' ? (SOURCES.includes(c) ? { allow: true, capability: c } : { allow: false, capability: c, reason: 'NOT_ADMINISTRATOR' }) : a.roleSlot ? roleSlotAuthorizer(a.roleSlot)(c) : { allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' },
};

export interface GenerateIfDueInput {
  readonly audience: AudienceSpec; readonly rule: RecurrenceRule; readonly clock: Clock; readonly periods: PeriodStore; readonly briefings: BriefingStore;
  readonly readers: BriefingReaders; readonly authority: SystemAuthority; readonly entitlement: EntitlementPort;
}
export type GenerateIfDueResult =
  | { status: 'GENERATED'; briefingId: string; skippedCount: number }
  | { status: 'RECOVERED'; briefingId: string }
  | { status: 'UP_TO_DATE' | 'NOT_YET_DUE' | 'SKIPPED_UNLICENSED' | 'DENIED' | 'STORE_CONFLICT' | 'CLOCK_REGRESSION' | 'FAILED' };

export async function generateIfDue(i: GenerateIfDueInput): Promise<GenerateIfDueResult> {
  try {
    const key = i.audience.kind === 'ADMIN' ? 'admin' : (i.audience.roleSlot ?? '').toLowerCase();
    if (!key) return { status: 'DENIED' };
    if ((await i.entitlement.generationAllowed()) !== true) return { status: 'SKIPPED_UNLICENSED' };
    const now = i.clock.nowUtc();
    let last = await i.periods.last(key);
    let recovered: string | null = null;
    const stored = await i.briefings.latest(key);                          // interruption recovery: stored but not committed
    if (stored && verifyBriefing(stored) && (!last || stored.periodIndex > last.index)) {
      last = { index: stored.periodIndex, briefingId: stored.briefingId, contentHash: stored.contentHash, committedAtUtc: stored.generatedAtUtc };
      await i.periods.commit(key, last); recovered = stored.briefingId;
    }
    const due = briefingDue(i.rule, now, last ? { index: last.index, createdAtUtc: last.committedAtUtc } : null);
    if (due.status === 'CLOCK_REGRESSION') return { status: 'CLOCK_REGRESSION' };
    if (due.status !== 'DUE') return recovered ? { status: 'RECOVERED', briefingId: recovered } : { status: due.status };
    const g = await generateBriefing({ audience: i.audience, authorize: (c) => i.authority.authorize(i.audience, c), readers: i.readers, store: i.briefings, periodIndex: due.instance.index, nowUtc: now });
    if (g.status !== 'GENERATED') return { status: g.status };
    await i.periods.commit(key, { index: g.briefing.periodIndex, briefingId: g.briefing.briefingId, contentHash: g.briefing.contentHash, committedAtUtc: now });
    return { status: 'GENERATED', briefingId: g.briefing.briefingId, skippedCount: due.skippedCount };
  } catch { return { status: 'FAILED' }; }
}
export const memoryPeriodStore = (): PeriodStore & { readonly markers: Map<string, PeriodMarker> } => {
  const markers = new Map<string, PeriodMarker>();
  return {
    markers,
    async last(k) { let best: PeriodMarker | null = null; for (const [mk, m] of markers) if (mk.startsWith(k + '#') && (!best || m.index > best.index)) best = m; return best ? { ...best } : null; },
    async commit(k, m) { const id = `${k}#${m.index}`; if (markers.has(id)) return 'EXISTS'; markers.set(id, { ...m }); return 'COMMITTED'; },
  };
};
