import { describe, it, expect } from 'vitest';
import { JOB_STATES, TERMINAL_JOB_STATES, CAPABILITIES, AUTH_DENIAL_REASONS, MAX_PAGE_LIMIT } from '../../../src/domain/enterprise/sharedContracts';

describe('shared enterprise contracts', () => {
  it('job states are unique and terminal states are a subset', () => {
    expect(new Set(JOB_STATES).size).toBe(JOB_STATES.length);
    for (const s of TERMINAL_JOB_STATES) expect(JOB_STATES).toContain(s);
  });
  it('capabilities and denial reasons are unique and never include a client-hint reason', () => {
    expect(new Set(CAPABILITIES).size).toBe(CAPABILITIES.length);
    expect(new Set(AUTH_DENIAL_REASONS).size).toBe(AUTH_DENIAL_REASONS.length);
    expect(AUTH_DENIAL_REASONS.join(' ')).not.toMatch(/CLIENT/);
  });
  it('page limit is bounded', () => { expect(MAX_PAGE_LIMIT).toBeGreaterThan(0); expect(MAX_PAGE_LIMIT).toBeLessThanOrEqual(100); });
});
