/**
 * G10: reviewer reminders, in-app only. Overdue or soon-due undecided review items raise ONE REVIEW_REMINDER per UTC day through the existing alert inbox and pump step; nothing leaves the app;
 * acknowledgement stays durable; the alert record is never removed by acknowledging it. Synthetic campaign rows (the existing campaign reader supplies them in the pump).
 */
import { describe, it, expect } from 'vitest';
import { deliverAlertsStep } from '../../../src/infra/enterprise/alertingStep';
import { listInbox, acknowledgeAlert } from '../../../src/domain/enterprise/alerting/engine';
import { alertFromReviewDeadlines } from '../../../src/domain/enterprise/alerting/sources';
import { world, fakeDelivery } from '../../support/alerting/alertingFakes.mts';

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const DAY = 86_400_000;
const row = (o: Record<string, unknown> = {}) => ({ campaignId: 'cmp_' + 'a'.repeat(32), state: 'ACTIVE', dueAtUtc: new Date(NOW - DAY).toISOString(), itemsTotal: 10, itemsDecided: 4, ...o });
const step = (w: ReturnType<typeof world>, rows: any[] | 'UNAVAILABLE' | 'THROWS') => deliverAlertsStep({ kv: w.kv, clock: w.clock, alerting: w.deps,
  reviewDeadlines: async () => { if (rows === 'THROWS') throw new Error('READ_DOWN'); return rows === 'UNAVAILABLE' ? { available: false as const } : { available: true as const, rows }; } });

describe('G10 reminder source (pure)', () => {
  it('overdue -> HIGH, due within 3 days -> MEDIUM, later / fully decided / not ACTIVE -> nothing', () => {
    expect(alertFromReviewDeadlines([row()], NOW)).toMatchObject({ kind: 'REVIEW_REMINDER', severity: 'HIGH', count: 6, refs: ['cmp_' + 'a'.repeat(32)] });
    expect(alertFromReviewDeadlines([row({ dueAtUtc: new Date(NOW + 2 * DAY).toISOString() })], NOW)).toMatchObject({ severity: 'MEDIUM', count: 6 });
    expect(alertFromReviewDeadlines([row({ dueAtUtc: new Date(NOW + 10 * DAY).toISOString() })], NOW)).toBeNull();
    expect(alertFromReviewDeadlines([row({ itemsDecided: 10 })], NOW)).toBeNull();
    expect(alertFromReviewDeadlines([row({ state: 'CLOSED' }), row({ state: 'DRAFT' })], NOW)).toBeNull();
  });
  it('carries counts and opaque campaign ids only (no title or person field is read)', () => {
    const e = alertFromReviewDeadlines([{ ...row(), title: 'Quarterly review of Alice', assignee: 'alice@example.com' } as never], NOW)!;
    expect(JSON.stringify(e)).not.toMatch(/Alice|alice|example/);
  });
});

describe('G10 in the pump step (inbox only, no egress)', () => {
  it('an overdue campaign raises one reminder; the same day is a duplicate; the next day reminds again', async () => {
    const w = world();
    expect(await step(w, [row()])).toMatch(/raised=1 /);
    expect(await step(w, [row()])).toMatch(/raised=0 duplicate=1/);
    const l1: any = await listInbox(w.deps, 10); expect(l1.total).toBe(1); expect(l1.items[0]).toMatchObject({ kind: 'REVIEW_REMINDER', severity: 'HIGH', count: 6, acknowledgedAtUtc: null });
    w.clock.ms += DAY; expect(await step(w, [row()])).toMatch(/raised=1 /);
    expect(((await listInbox(w.deps, 10)) as any).total).toBe(2);
  });
  it('nothing leaves the app: the delivery adapter is never called and egress stays OFF', async () => {
    const d = fakeDelivery(); const w = world({ delivery: d as never });
    const detail = await step(w, [row()]); expect(detail).toMatch(/egress=OFF/); expect((d as any).calls?.length ?? 0).toBe(0);
  });
  it('acknowledgement is durable and the record stays in the history; a same-day replay does not un-acknowledge it', async () => {
    const w = world(); await step(w, [row()]);
    const id = ((await listInbox(w.deps, 10)) as any).items[0].alertId;
    expect(await acknowledgeAlert(w.deps, id)).toEqual({ status: 'ACKNOWLEDGED' });
    expect(await acknowledgeAlert(w.deps, id)).toEqual({ status: 'ALREADY_ACKNOWLEDGED' });
    await step(w, [row()]);
    const l: any = await listInbox(w.deps, 10); expect(l.total).toBe(1); expect(l.unacknowledged).toBe(0); expect(l.items[0].acknowledgedAtUtc).toBeTypeOf('string');
  });
  it('an unavailable or failing campaign source is a named failure of the step, never a silent "no reminders"', async () => {
    await expect(step(world(), 'UNAVAILABLE')).rejects.toThrow(/ALERTING_FAILURES/);
    await expect(step(world(), 'THROWS')).rejects.toThrow(/ALERTING_FAILURES/);
  });
  it('without the reader (campaign port absent) the step behaves as before and claims no reminder', async () => {
    const w = world(); const detail = await deliverAlertsStep({ kv: w.kv, clock: w.clock, alerting: w.deps }); expect(detail).toMatch(/raised=0/);
  });
});
