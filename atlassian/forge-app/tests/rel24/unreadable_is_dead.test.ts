// REL-24 point 1: an unreadable job is dead only when BOTH its own row lease and the execution lock held for it have run out. Each condition is tested alone, so neither can hide the other.
import { describe, expect, it } from 'vitest';
import { unreadableIsDead } from '../../src/domain/enterprise/collection/jobStore';
const NOW = 1_000_000;
const exec = (jobId: string, expiresAtMs: number) => ({ exec: { jobId, expiresAtMs } });
describe('unreadableIsDead', () => {
  it('row lease still live, no execution lock: NOT dead', () => { expect(unreadableIsDead({ leaseExpiresAtMs: NOW + 1 }, 'a', { exec: null }, NOW)).toBe(false); });
  it('row lease over, execution lock for this job still live: NOT dead', () => { expect(unreadableIsDead({ leaseExpiresAtMs: NOW - 1 }, 'a', exec('a', NOW + 1), NOW)).toBe(false); });
  it('no row lease known, execution lock for this job still live: NOT dead', () => { expect(unreadableIsDead({ leaseExpiresAtMs: null }, 'a', exec('a', NOW + 1), NOW)).toBe(false); });
  it('row lease over and execution lock over: dead', () => { expect(unreadableIsDead({ leaseExpiresAtMs: NOW - 1 }, 'a', exec('a', NOW - 1), NOW)).toBe(true); });
  it('an execution lock held by ANOTHER job does not keep this one alive', () => { expect(unreadableIsDead({ leaseExpiresAtMs: NOW - 1 }, 'a', exec('b', NOW + 1), NOW)).toBe(true); });
  it('no lease column and no lock: dead (nothing says it is running)', () => { expect(unreadableIsDead({ leaseExpiresAtMs: null }, 'a', { exec: null }, NOW)).toBe(true); });
});
