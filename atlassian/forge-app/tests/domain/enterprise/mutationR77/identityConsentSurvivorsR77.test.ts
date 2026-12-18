/** R77 mutation triage (identityConsent): every validateConsentRecord rule rejected on its own, plus the accepted shapes. */
import { describe, it, expect } from 'vitest';
import { validateConsentRecord, NEVER_SET_CONSENT } from '../../../../src/domain/enterprise/identityConsent';

const H = 'ab'.repeat(32);
const enabled = (o: Record<string, unknown> = {}) => ({ ...NEVER_SET_CONSENT, seq: 1, state: 'ENABLED', textVersion: 'ic-1', textHash: H, changedAtMs: 5, enabledAtMs: 5, ...o });
const err = (v: unknown) => { const r = validateConsentRecord(v); return r.ok ? 'OK' : r.error; };

describe('validateConsentRecord', () => {
  it('accepts the never-set record (time 0, seq 0), an ENABLED record, and a later DISABLED record that keeps its text', () => {
    expect(err(NEVER_SET_CONSENT)).toBe('OK'); expect(err(enabled())).toBe('OK');
    expect(err(enabled({ seq: 2, state: 'DISABLED' }))).toBe('OK');
  });
  it('seq and time must be non-negative integers', () => {
    expect(err(enabled({ seq: -1 }))).toBe('CONSENT_SEQ_INVALID'); expect(err(enabled({ seq: 1.5 }))).toBe('CONSENT_SEQ_INVALID'); expect(err(enabled({ seq: '1' }))).toBe('CONSENT_SEQ_INVALID');
    expect(err(enabled({ changedAtMs: -1 }))).toBe('CONSENT_TIME_INVALID'); expect(err(enabled({ changedAtMs: 0.5 }))).toBe('CONSENT_TIME_INVALID');
    expect(err(enabled({ changedAtMs: 0 }))).toBe('OK');
  });
  it('a text version without a hash, or a hash without a version, or a malformed one is CONSENT_TEXT_INVALID', () => {
    expect(err(enabled({ textHash: null }))).toBe('CONSENT_TEXT_INVALID'); expect(err(enabled({ textVersion: null }))).toBe('CONSENT_TEXT_INVALID');
    expect(err(enabled({ textVersion: 'v1' }))).toBe('CONSENT_TEXT_INVALID'); expect(err(enabled({ textHash: 'zz' }))).toBe('CONSENT_TEXT_INVALID');
    expect(err({ ...NEVER_SET_CONSENT, seq: 1, textVersion: 'ic-1' })).toBe('CONSENT_TEXT_INVALID'); expect(err({ ...NEVER_SET_CONSENT, seq: 1, textHash: H })).toBe('CONSENT_TEXT_INVALID');
  });
  it('ENABLED needs text and an integer enabledAtMs; a non-integer enabledAtMs is a time error even when DISABLED; null is allowed when DISABLED', () => {
    expect(err(enabled({ enabledAtMs: null }))).toBe('CONSENT_ENABLED_INCOMPLETE'); expect(err(enabled({ enabledAtMs: 1.5 }))).toBe('CONSENT_ENABLED_INCOMPLETE');
    expect(err(enabled({ state: 'DISABLED', enabledAtMs: 1.5 }))).toBe('CONSENT_TIME_INVALID'); expect(err(enabled({ state: 'DISABLED', enabledAtMs: null }))).toBe('OK');
    expect(err({ ...NEVER_SET_CONSENT, seq: 1, state: 'ENABLED' })).toBe('CONSENT_ENABLED_INCOMPLETE');
  });
  it('seq 0 must be the empty DISABLED record', () => {
    expect(err(enabled({ seq: 0 }))).toBe('CONSENT_SEQ_ZERO_MUST_BE_EMPTY');
    expect(err(enabled({ seq: 0, state: 'DISABLED' }))).toBe('CONSENT_SEQ_ZERO_MUST_BE_EMPTY');
    expect(err({ ...NEVER_SET_CONSENT, state: 'ENABLED', textVersion: null, textHash: null, enabledAtMs: 1 })).toBe('CONSENT_ENABLED_INCOMPLETE');
  });
  it('shape errors: non-object, extra field, wrong version and unknown state', () => {
    expect(err(null)).toBe('CONSENT_NOT_AN_OBJECT'); expect(err([])).toBe('CONSENT_NOT_AN_OBJECT'); expect(err({ ...enabled(), x: 1 })).toBe('CONSENT_FIELDS_INVALID');
    expect(err(enabled({ v: 99 }))).toBe('CONSENT_VERSION_UNSUPPORTED'); expect(err(enabled({ state: 'MAYBE' }))).toBe('CONSENT_STATE_INVALID');
  });
});
