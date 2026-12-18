/**
 * R77 mutation triage: the paid-capability licence gate in authorize() must allow on paid ALLOWED or paid GRACE by themselves, independently of the work-class lapse policy.
 * Kills the `||`->`&&` mutant of `access.paid === 'ALLOWED' || access.paid === 'GRACE' || licenceWorkDecision(...).allowed`.
 */
import { describe, it, expect } from 'vitest';
import { authorize, type AuthorizationInputs, type PermissionProbe } from '../../../../src/domain/enterprise/assurance/authorize';
import { derivePseudonym } from '../../../../src/domain/enterprise/actorRef';
import { testHmac, RAW_ACCOUNT_IDS } from '../../../__mocks__/enterprise-fixtures';

const SITE = '11111111-2222-3333-4444-555555555555'; const NOW = Date.UTC(2026, 11, 6, 12, 0, 0); const DAY = 86_400_000;
const admin: PermissionProbe = { administrator: async () => 'GRANTED' };
const ctx = (over: Partial<AuthorizationInputs> = {}): AuthorizationInputs => ({
  actor: derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac()), installation: { contextInstallation: SITE, resourceInstallation: null }, permissions: admin, roleSlots: [],
  license: { active: true }, nowMs: NOW, policy: { roleDelegationEnabled: false }, separation: null, ...over,
});
const lapsed = (sinceMs: number) => ({ lastState: 'LICENSED', lastObservedAtMs: NOW - 1000, firstObservedAtMs: NOW - 90 * DAY, lapsedSinceMs: sinceMs });

describe('paid capability gate: ALLOWED and GRACE stand on their own', () => {
  it('an active licence is allowed whatever the (even unrecognised) work class says', async () => {
    expect(await authorize('REVIEW', ctx({ workClass: 'NOT_A_WORK_CLASS' as never }))).toEqual({ allow: true, capability: 'REVIEW' });
  });
  it('a lapsed licence inside the configured grace window keeps paid capabilities (NEW_PAID_WORK by default)', async () => {
    const licensing = { observation: lapsed(NOW - DAY), config: { lapseGraceMs: 7 * DAY, transitionNoticeMs: 0 } };
    expect(await authorize('REVIEW', ctx({ license: { active: false }, licensing }))).toEqual({ allow: true, capability: 'REVIEW' });
  });
  it('after the grace window ends the same lapse is refused, and with no grace configured it is refused at once', async () => {
    const config = { lapseGraceMs: 7 * DAY, transitionNoticeMs: 0 };
    expect(await authorize('REVIEW', ctx({ license: { active: false }, licensing: { observation: lapsed(NOW - 8 * DAY), config } }))).toMatchObject({ allow: false, reason: 'LICENSE_REQUIRED' });
    expect(await authorize('REVIEW', ctx({ license: { active: false }, licensing: { observation: lapsed(NOW - DAY), config: { lapseGraceMs: 0, transitionNoticeMs: 0 } } }))).toMatchObject({ allow: false, reason: 'LICENSE_REQUIRED' });
  });
});
