/** R77 preparation: the edition table (one PAID edition, extension points) and the configurable 90-day existing-install transition PROPOSAL. Pure; nothing is activated (pinned below). LOCAL_PROVEN only. */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { EDITIONS, EDITION_IDS, DEFAULT_TRANSITION_NOTICE_DAYS, TRANSITION_PROPOSAL_STATUS, editionOfActiveLicence, editionTableViolations, proposeExistingInstallTransition } from '../../src/domain/enterprise/editionPolicy';
import { FEATURE_IDS, FEATURE_POLICY } from '../../src/domain/enterprise/capabilityTiers';
import { existingFreeInstallTransition, effectivePaidAccess, classifyEntitlement, readLicenseSnapshot, type LicensingConfig } from '../../src/domain/enterprise/assurance/licensing';
import { DEFAULT_LICENSING_CONFIG } from '../../src/infra/enterprise/licenseRuntime';

const APP = join(__dirname, '..', '..'); const DAY = 86_400_000; const NOW = Date.parse('2026-12-11T12:00:00Z');

describe('edition table: ONE paid edition, extension points kept safe by invariants', () => {
  it('there is exactly one edition (PAID) holding every PAID feature and no FREE feature; the shipped table has no violation', () => {
    expect([...EDITION_IDS]).toEqual(['PAID']); expect(editionTableViolations(EDITIONS)).toEqual([]);
    expect([...EDITIONS.PAID.features].sort()).toEqual(FEATURE_IDS.filter((f) => FEATURE_POLICY[f].tier === 'PAID').sort()); expect(EDITIONS.PAID.features.length).toBeGreaterThan(5); expect(EDITIONS.PAID.capabilitySetMarker).toBeNull();
  });
  it('any ACTIVE licence is the PAID edition; an absent, unrecognised or hostile marker never selects anything else (fail closed to the single edition)', () => {
    for (const m of [undefined, null, '', 'standard', 'capability_set_2', { x: 1 }, 5, '__proto__']) expect(editionOfActiveLicence(m)).toBe('PAID');
  });
  it('NEGATIVE CONTROLS: a second edition that steals a feature, a FREE feature put in an edition, an orphaned PAID feature, an unknown feature, a duplicate marker and an id mismatch are each reported (so a later edition cannot orphan or sell the free floor)', () => {
    const base = EDITIONS.PAID; const free = FEATURE_IDS.find((f) => FEATURE_POLICY[f].tier === 'FREE')!; const [f0, ...rest] = base.features;
    expect(editionTableViolations({ PAID: base, B: { ...base, id: 'B' as never, features: [f0] } }).join()).toMatch(/FEATURE_IN_TWO_EDITIONS/);
    expect(editionTableViolations({ PAID: { ...base, features: [...base.features, free] } }).join()).toMatch(new RegExp(`FREE_FEATURE_IN_EDITION:PAID:${free}`));
    expect(editionTableViolations({ PAID: { ...base, features: rest } }).join()).toMatch(new RegExp(`PAID_FEATURE_IN_NO_EDITION:${f0}`));
    expect(editionTableViolations({ PAID: { ...base, features: [...base.features, 'NOPE' as never] } }).join()).toMatch(/UNKNOWN_FEATURE/);
    expect(editionTableViolations({ PAID: { ...base, capabilitySetMarker: 'm' }, B: { ...base, id: 'B' as never, features: [], capabilitySetMarker: 'm' } }).join()).toMatch(/DUPLICATE_MARKER/);
    expect(editionTableViolations({ PAID: { ...base, id: 'X' as never } }).join()).toMatch(/ID_MISMATCH/);
  });
  it('a split of the paid features across TWO editions is valid (the extension path works), and still never touches a free feature', () => {
    const base = EDITIONS.PAID; const half = Math.ceil(base.features.length / 2);
    expect(editionTableViolations({ PAID: { ...base, features: base.features.slice(0, half) }, PLUS: { ...base, id: 'PLUS' as never, label: 'later', features: base.features.slice(half), capabilitySetMarker: 'marker_confirmed_on_hosted' } })).toEqual([]);
  });
});

describe('existing-install transition PROPOSAL: configurable, default 90 days, not activated, free floor permanent', () => {
  it('defaults to 90 days, maps onto the existing LicensingConfig, and states that it is a proposal needing platform confirmation and separate owner approval', () => {
    const r = proposeExistingInstallTransition(); expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.value).toMatchObject({ status: TRANSITION_PROPOSAL_STATUS, noticeDays: 90, requiresPlatformConfirmation: true, requiresOwnerApproval: true, freeFloorPermanent: true, licensingConfig: { transitionNoticeMs: 90 * DAY, lapseGraceMs: 0 } });
    expect(DEFAULT_TRANSITION_NOTICE_DAYS).toBe(90); expect(TRANSITION_PROPOSAL_STATUS).toBe('PROPOSAL_NOT_ACTIVATED');
  });
  it('is configurable (notice and lapse grace), and refuses rather than clamps a bad value', () => {
    expect(proposeExistingInstallTransition({ noticeDays: 30, lapseGraceDays: 7 })).toMatchObject({ ok: true, value: { noticeDays: 30, licensingConfig: { transitionNoticeMs: 30 * DAY, lapseGraceMs: 7 * DAY } } });
    expect(proposeExistingInstallTransition({ noticeDays: 0 })).toMatchObject({ ok: true });
    for (const bad of [-1, 1.5, 366, NaN, Infinity, '90', null, {}]) expect(proposeExistingInstallTransition({ noticeDays: bad as never }), String(bad)).toMatchObject({ ok: false, errors: ['NOTICE_DAYS_INVALID'] });
    expect(proposeExistingInstallTransition({ lapseGraceDays: 400 })).toMatchObject({ ok: false, errors: ['LAPSE_GRACE_DAYS_INVALID'] });
  });
  it('REUSES the existing engine: with the proposed config an existing free install sees the notice for 90 days, and after day 90 (and for ever) the free floor is intact, the app is never broken, and paid work needs a subscription', () => {
    const cfg = (proposeExistingInstallTransition() as { ok: true; value: { licensingConfig: LicensingConfig } }).value.licensingConfig;
    const obs = { firstObservedAtMs: NOW, lastObservedAtMs: NOW, lastState: 'UNLICENSED', lapsedSinceMs: null } as never;
    const at = (days: number) => existingFreeInstallTransition({ hasPriorFreeData: true, observation: obs, nowMs: NOW + days * DAY, config: cfg });
    expect(at(0)).toMatchObject({ noticeVisible: true, freeFeatures: 'ALL_PRESERVED', paidFeatures: 'REQUIRES_SUBSCRIPTION', appBroken: false }); expect(at(89).noticeVisible).toBe(true);
    for (const d of [90, 91, 365, 3650]) expect(at(d), String(d)).toMatchObject({ noticeVisible: false, freeFeatures: 'ALL_PRESERVED', paidFeatures: 'REQUIRES_SUBSCRIPTION', appBroken: false });   // no indefinite stay-FREE restriction, no free feature ever paywalled
    const a = classifyEntitlement(readLicenseSnapshot(undefined), NOW, 'MISSING'); expect(effectivePaidAccess(a, obs, NOW + 100 * DAY, cfg)).toMatchObject({ free: 'ALLOWED', paid: 'DENIED' });   // a never-licensed install gets no paid access from the notice period
    // NEGATIVE CONTROL: a fresh install with no prior free data has no notice at all
    expect(existingFreeInstallTransition({ hasPriorFreeData: false, observation: null, nowMs: NOW, config: cfg })).toMatchObject({ noticeVisible: false, freeFeatures: 'ALL_PRESERVED' });
  });
  it('NOT ACTIVATED: the shipped default config is still 0 / 0, and no runtime source imports the proposal module (only tests and docs do)', () => {
    expect(DEFAULT_LICENSING_CONFIG).toEqual({ lapseGraceMs: 0, transitionNoticeMs: 0 });
    const r = spawnSync('git', ['grep', '--untracked', '-l', 'editionPolicy', '--', 'src', 'tools'], { cwd: APP, encoding: 'utf8' }); expect(r.status, 'git grep ran (1 = no match)').toBeLessThanOrEqual(1);
    expect(r.stdout.split('\n').filter(Boolean), 'no runtime source or tool imports the proposal module').toEqual([]);
  });
});
