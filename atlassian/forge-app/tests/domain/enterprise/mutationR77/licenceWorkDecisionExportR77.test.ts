/**
 * R77 mutation triage: the EVIDENCE_EXPORT branch of licenceWorkDecision distinguishes an ENTITLED holder (LICENSED / TRIAL) from the free-floor continuation
 * (EXISTING_EVIDENCE_EXPORT) in its audit code. Kills the `||`->`&&` mutant of the LICENSED-or-TRIAL test.
 */
import { describe, it, expect } from 'vitest';
import { licenceWorkDecision } from '../../../../src/domain/enterprise/licenceFreshness';

describe('licenceWorkDecision EVIDENCE_EXPORT codes', () => {
  it.each([['LICENSED', 'ACTIVE'], ['TRIAL', 'EVALUATION']])('state %s is ENTITLED', (state, reason) => {
    expect(licenceWorkDecision({ state, reason }, 'EVIDENCE_EXPORT')).toEqual({ allowed: true, code: 'ENTITLED' });
  });
  it.each([['UNLICENSED', 'INACTIVE'], ['EXPIRED', 'EXPIRED'], ['UNKNOWN', 'MALFORMED_LICENSE'], ['UNKNOWN', 'LICENCE_UNAVAILABLE']])('state %s / %s still exports existing evidence but is NOT reported as entitled', (state, reason) => {
    expect(licenceWorkDecision({ state, reason }, 'EVIDENCE_EXPORT')).toEqual({ allowed: true, code: 'EXISTING_EVIDENCE_EXPORT' });
  });
  it('a stale answer continues as STALE_WINDOW_CONTINUATION and a never-licensed installation is refused', () => {
    expect(licenceWorkDecision({ state: 'UNKNOWN', reason: 'LICENCE_STALE' }, 'EVIDENCE_EXPORT')).toEqual({ allowed: true, code: 'STALE_WINDOW_CONTINUATION' });
    expect(licenceWorkDecision({ state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED' }, 'EVIDENCE_EXPORT')).toEqual({ allowed: false, code: 'LICENCE_NOT_ACTIVE' });
  });
});
