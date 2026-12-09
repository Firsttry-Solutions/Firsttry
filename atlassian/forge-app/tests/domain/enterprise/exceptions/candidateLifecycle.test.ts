import { describe, it, expect } from 'vitest';
import { applyDelivery, attemptAllowed, deliveryExhausted, newDelivery, DELIVERY_STATES, DEFAULT_DELIVERY_POLICY, type DeliveryEvent, type DeliveryRecord } from '../../../../src/domain/enterprise/exceptions/candidateLifecycle';
import { T } from './hardeningFixtures.mts';

const ok = (r: ReturnType<typeof applyDelivery>): DeliveryRecord => { if (!r.ok) throw new Error((r as { reason: string }).reason); return r.record; };
const M = 60_000, at = (min: number): string => new Date(Date.parse(T(1)) + min * M).toISOString();

describe('B. candidate delivery lifecycle: generated, attempted, delivered, failed, acknowledged are separate states', () => {
  it('the five states exist and a candidate starts GENERATED (not delivered)', () => {
    expect(DELIVERY_STATES).toEqual(['GENERATED', 'DELIVERY_ATTEMPTED', 'DELIVERED', 'DELIVERY_FAILED', 'ACKNOWLEDGED']);
    expect(newDelivery('cand_1')).toMatchObject({ state: 'GENERATED', attempts: 0 });
  });
  it('happy path GENERATED -> ATTEMPTED -> DELIVERED -> ACKNOWLEDGED; a delivered candidate is never attempted again; acknowledged is final', () => {
    let r = newDelivery('c'); r = ok(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(0) })); expect(r.state).toBe('DELIVERY_ATTEMPTED');
    r = ok(applyDelivery(r, { type: 'DELIVERED', atUtc: at(1) })); expect(r.state).toBe('DELIVERED');
    expect(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(500) })).toEqual({ ok: false, reason: 'ALREADY_DELIVERED' });
    expect(attemptAllowed(r, at(500))).toEqual({ allowed: false, reason: 'ALREADY_DELIVERED' });
    r = ok(applyDelivery(r, { type: 'ACKNOWLEDGE', atUtc: at(5), by: 'ap1_aaaa000000000000' })); expect(r).toMatchObject({ state: 'ACKNOWLEDGED', acknowledgedBy: 'ap1_aaaa000000000000' });
    for (const ev of [{ type: 'ATTEMPT' }, { type: 'DELIVERED' }, { type: 'ACKNOWLEDGE', by: 'x' }] as Array<Partial<DeliveryEvent>>) expect(applyDelivery(r, { ...ev, atUtc: at(9) } as DeliveryEvent)).toEqual({ ok: false, reason: 'ACKNOWLEDGED_IS_FINAL' });
  });
  it('illegal transitions are refused (no DELIVERED without an attempt, no acknowledge of a candidate nobody delivered or failed, an acknowledgement needs an actor)', () => {
    const g = newDelivery('c');
    expect(applyDelivery(g, { type: 'DELIVERED', atUtc: at(0) })).toEqual({ ok: false, reason: 'ILLEGAL_TRANSITION' });
    expect(applyDelivery(g, { type: 'FAILED', atUtc: at(0), failureCode: 'X' })).toEqual({ ok: false, reason: 'ILLEGAL_TRANSITION' });
    expect(applyDelivery(g, { type: 'ACKNOWLEDGE', atUtc: at(0), by: 'a' })).toEqual({ ok: false, reason: 'ILLEGAL_TRANSITION' });
    const d = ok(applyDelivery(ok(applyDelivery(g, { type: 'ATTEMPT', atUtc: at(0) })), { type: 'DELIVERED', atUtc: at(1) }));
    expect(applyDelivery(d, { type: 'ACKNOWLEDGE', atUtc: at(2), by: '' })).toEqual({ ok: false, reason: 'ACK_BY_REQUIRED' });
    expect(applyDelivery(g, { type: 'ATTEMPT', atUtc: 'garbage' })).toEqual({ ok: false, reason: 'INVALID_TIME' });
  });
  it('a documented delivery failure is retried with backoff and a hard attempt budget; the exhausted state is explicit', () => {
    const p = DEFAULT_DELIVERY_POLICY; let r = newDelivery('c'); let t = 0;
    r = ok(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(t) })); expect(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(t + 1) })).toEqual({ ok: false, reason: 'ATTEMPT_IN_PROGRESS' });
    r = ok(applyDelivery(r, { type: 'FAILED', atUtc: at(t), failureCode: 'HTTP_500' })); expect(r).toMatchObject({ state: 'DELIVERY_FAILED', failureCode: 'HTTP_500', attempts: 1 });
    expect(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(t + 14) })).toEqual({ ok: false, reason: 'RETRY_BACKOFF' });
    t += 15; r = ok(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(t) })); r = ok(applyDelivery(r, { type: 'FAILED', atUtc: at(t), failureCode: 'HTTP_500' }));
    expect(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(t + 59) })).toEqual({ ok: false, reason: 'RETRY_BACKOFF' });
    t += 60; r = ok(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(t) })); expect(r.attempts).toBe(3); r = ok(applyDelivery(r, { type: 'FAILED', atUtc: at(t), failureCode: 'HTTP_500' }));
    expect(r.nextRetryAtUtc).toBeNull(); expect(deliveryExhausted(r)).toBe(true);
    expect(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(t + 100_000) })).toEqual({ ok: false, reason: 'RETRY_BUDGET_EXHAUSTED' });
    expect(p.maxAttempts).toBe(3);
    expect(ok(applyDelivery(r, { type: 'ACKNOWLEDGE', atUtc: at(t + 1), by: 'a' })).state).toBe('ACKNOWLEDGED');     // a person may still acknowledge a failed one
  });
  it('an attempt that never reported back is retried only after the stale window, and still counts against the budget', () => {
    let r = ok(applyDelivery(newDelivery('c'), { type: 'ATTEMPT', atUtc: at(0) }));
    expect(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(59) })).toEqual({ ok: false, reason: 'ATTEMPT_IN_PROGRESS' });
    r = ok(applyDelivery(r, { type: 'ATTEMPT', atUtc: at(61) })); expect(r.attempts).toBe(2);
  });
});
