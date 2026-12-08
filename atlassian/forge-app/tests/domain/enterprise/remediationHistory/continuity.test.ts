/** R75 D: one authoritative remediation state per stable finding+resource identity; a stale campaign review item must never overwrite newer shared decisions. */
import { describe, it, expect } from 'vitest';
import { ACTOR_A, ACTOR_B, ITEM_1, ITEM_2 } from '../../../__mocks__/decisions-fixtures';
import { rig } from '../../../support/remediationHistoryRig.mts';


describe('D: stale review item vs shared finding-scope state', () => {
  it('REPRODUCTION: a stale campaign-1 confirm must not overwrite the newer campaign-2 confirm+reject of the same finding (compare-and-set on the authoritative state)', async () => {
    const r = rig();
    // campaign 1 starts confirming issue 11: it has loaded an EMPTY state and is waiting on the viewer read of the issue
    r.hook.onRead = async () => {
      r.hook.onRead = undefined;
      // meanwhile campaign 2 (same finding + resource) confirms and then rejects the association
      expect((await r.svc().confirmLink(r.who(ACTOR_B), { reviewItemId: ITEM_2, issueId: '11', idempotencyKey: 'confirm-key-0009' })).status).toBe('OK');
      expect((await r.svc().rejectLink(r.who(ACTOR_B), { reviewItemId: ITEM_2, idempotencyKey: 'reject-key-0001' })).status).toBe('OK');
    };
    const stale = await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' });
    const s = await r.state();
    expect(s.rejected).toContain('11');                                   // the newer rejection survives
    expect(s.links.filter(l => !l.retired)).toHaveLength(0);              // no stale link resurrected
    expect(['CONFLICT', 'REFUSED']).toContain(stale.status);              // the stale writer is refused, never silently wins
  });
  it('different resource scope = different identity: no cross-talk', async () => {
    const r = rig({ scopeOf: (id) => (id === ITEM_1 ? 'group-a' : 'group-b') });
    await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' });
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_2 });
    expect(d.data!.task).toBeNull(); expect(d.data!.state).toBe('NO_LINK');
  });
});
