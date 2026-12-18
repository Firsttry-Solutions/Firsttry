/**
 * DISTRIBUTION boundary. The only delivery surface is in-product: a stored, permission-checked view the user opens. There is NO email, webhook, remote or
 * Jira notification implementation, and none may be added without owner approval (docs/enterprise/BRIEFING_DELIVERY_OPTIONS.md).
 */
import type { Authorizer } from './authorizer';
import type { BriefingStore } from './ports';
import { verifyBriefing } from './store';
import type { Briefing } from './types';

export type OpenResult = { status: 'OK'; briefing: Briefing } | { status: 'NOT_FOUND' } | { status: 'DENIED' } | { status: 'INTEGRITY_FAILURE' };
export interface DeliverySurface { open(briefingId: string, viewer: Authorizer): Promise<OpenResult> }

/** The viewer must hold EVERY capability the briefing was generated with: a role never reads a briefing made for a broader audience. Checked before the record is returned. */
export function inProductSurface(store: BriefingStore): DeliverySurface {
  return {
    async open(id, viewer) {
      const b = await store.get(id);
      if (!b) return { status: 'NOT_FOUND' };
      for (const c of b.audience.capabilities) { let d; try { d = await viewer(c); } catch { d = null; } if (!d || d.allow !== true) return { status: 'DENIED' }; }
      return verifyBriefing(b) ? { status: 'OK', briefing: b } : { status: 'INTEGRITY_FAILURE' };
    },
  };
}
