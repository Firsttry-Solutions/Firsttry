import { describe, expect, it } from 'vitest';
import { buildJobGuidance, type JobGuidanceInput } from '../../../../src/domain/enterprise/collection/jobGuidance';

const now = 1000;
const input = (state: string, overrides: Partial<JobGuidanceInput> = {}): JobGuidanceInput => ({
  state, terminal: ['PARTIAL', 'FAILED', 'COMMITTED', 'ABANDONED'].includes(state),
  terminalReason: state === 'COMMITTED' ? 'COMPLETE' : ['PARTIAL', 'FAILED', 'ABANDONED'].includes(state) ? 'DEADLINE_EXCEEDED' : null,
  resumeAfterMs: ['WAITING_QUOTA', 'RETRYING'].includes(state) ? 2000 : null,
  deadlineAtMs: 5000, ...overrides,
});

describe('collection guidance: truthful and actionable status', () => {
  for (const state of ['QUEUED', 'RUNNING', 'CHECKPOINTED', 'WAITING_QUOTA', 'RETRYING', 'PARTIAL', 'FAILED', 'COMMITTED', 'ABANDONED']) {
    it(`provides a next step for ${state}`, () => {
      const r = buildJobGuidance(input(state), now);
      expect(r.code).toBe(state);
      expect(r.nextStep.length).toBeGreaterThan(0);
    });
  }
  it('does not equate plan completion with site-wide assurance', () => expect(buildJobGuidance(input('COMMITTED'), now).detail).toContain('does not show that the whole site was checked'));
  it('distinguishes committed partial evidence', () => expect(buildJobGuidance(input('COMMITTED', { terminalReason: 'PARTIAL_COMMITTED' }), now).code).toBe('PARTIAL_COMMITTED'));
  it('distinguishes integrity failure', () => expect(buildJobGuidance(input('FAILED', { terminalReason: 'INTEGRITY_FAILURE' }), now).code).toBe('INTEGRITY_FAILURE'));
  it('reports future eligibility, not a completion time', () => {
    const r = buildJobGuidance(input('WAITING_QUOTA'), now);
    expect(r.nextEligibleAtMs).toBe(2000);
    expect(r.detail).toContain('not a promise');
  });
  it('does not report an elapsed eligibility time as future', () => expect(buildJobGuidance(input('RETRYING', { resumeAfterMs: 1000 }), now).nextEligibleAtMs).toBeNull());
  it('flags an expired active deadline without inventing a terminal state', () => expect(buildJobGuidance(input('RUNNING', { deadlineAtMs: now }), now).code).toBe('DEADLINE_REACHED'));
  it('does not change a recorded terminal state when its deadline passes', () => expect(buildJobGuidance(input('COMMITTED', { deadlineAtMs: now }), now).code).toBe('COMMITTED'));
  for (const invalid of [input('NEW_STATE'), input('RUNNING', { terminal: true }), input('FAILED', { terminalReason: null }), input('COMMITTED', { terminalReason: 'UNKNOWN' }), input('WAITING_QUOTA', { resumeAfterMs: null }), input('RUNNING', { deadlineAtMs: NaN }), input('RETRYING', { resumeAfterMs: -1 }), input('FAILED', { resumeAfterMs: 2000 }), input('RUNNING', { terminalReason: 'COMPLETE' })]) {
    it(`fails closed on inconsistent input ${JSON.stringify(invalid)}`, () => expect(buildJobGuidance(invalid, now).code).toBe('STATUS_UNVERIFIED'));
  }
  it('never echoes an untrusted terminal reason', () => expect(JSON.stringify(buildJobGuidance(input('FAILED', { terminalReason: 'private@example.com' }), now))).not.toContain('private@example.com'));
  it('does not mutate the input', () => {
    const frozen = Object.freeze(input('WAITING_QUOTA'));
    expect(buildJobGuidance(frozen, now)).toEqual(buildJobGuidance(frozen, now));
  });
});
