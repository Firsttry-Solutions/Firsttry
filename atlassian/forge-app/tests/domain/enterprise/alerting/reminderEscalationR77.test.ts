/** R77 G10: unacknowledged REVIEW_REMINDERs surface as a derived escalation after 3 days; acknowledgement clears it; nothing is stored or sent; no clock = not computed (never zero). */
import { describe, it, expect } from 'vitest';
import { raiseAlert, listInbox, acknowledgeAlert, REMINDER_ESCALATION_MS } from '../../../../src/domain/enterprise/alerting/engine';
import { world, evt } from '../../../support/alerting/alertingFakes.mts';

describe('G10 reminder escalation (derived)', () => {
  it('escalates only an unacknowledged REVIEW_REMINDER at or beyond the threshold; other kinds and acknowledged reminders never escalate; no clock -> null; read writes nothing', async () => {
    const w = world(); const raised = (await raiseAlert(w.deps, evt({ kind: 'REVIEW_REMINDER', severity: 'LOW', sourceId: 'src-0001' }))) as any; await raiseAlert(w.deps, evt({ kind: 'DRIFT_DETECTED', severity: 'LOW', sourceId: 'src-0002' }));
    const t0 = w.deps.clock.nowMs(); const before = JSON.stringify([...w.kv.m.entries()]);
    const early = await listInbox(w.deps, 10, t0 + REMINDER_ESCALATION_MS - 1); expect(early.status === 'OK' && early.reminderEscalation?.count).toBe(0);
    const late = await listInbox(w.deps, 10, t0 + REMINDER_ESCALATION_MS + 60_000); expect(late.status === 'OK' && late.reminderEscalation).toMatchObject({ afterMs: REMINDER_ESCALATION_MS, count: 1 });
    expect(late.status === 'OK' && late.reminderEscalation?.alerts.every((a) => a.kind === 'REVIEW_REMINDER')).toBe(true);
    expect((await listInbox(w.deps, 10)).status === 'OK' && (await listInbox(w.deps, 10) as any).reminderEscalation).toBeNull();
    expect(JSON.stringify([...w.kv.m.entries()])).toBe(before);
    expect((await acknowledgeAlert(w.deps, raised.alertId)).status).toBe('ACKNOWLEDGED');
    const after = await listInbox(w.deps, 10, t0 + 10 * REMINDER_ESCALATION_MS); expect(after.status === 'OK' && after.reminderEscalation?.count).toBe(0);
  });
});
