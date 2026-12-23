/** S1b step 1: authority of a stored EvidenceRef and reader-kind disclosure (pure). Legacy placeholder never elevated; a label is never a grant. */
import { describe, it, expect } from 'vitest';
import { authorityOfRef, authorityNotice, disclosureForReader, LEGACY_AUTHORITY_NOTICE, isKnownAuthority } from '../../../../src/domain/enterprise/collection/authority';

const cov = (legacy: boolean) => ({ legacy, overall: 'COMPLETE', datasets: { accounts: 'COMPLETE', projects: 'COMPLETE', projectSchemeMapping: 'COMPLETE', projectRoles: 'COMPLETE', permissionSchemes: 'COMPLETE' }, projectsBasis: 'X', historyTruncated: false, projectIdentityPresent: true });
const ref = (o: Record<string, unknown> = {}) => ({ snapshotId: 'r1', contentHash: 'a'.repeat(64), hashKind: 'CONTENT_HASH', evidenceSchemaVersion: '1', collectionContext: 'SCHEDULED_APP', collectedAtUtc: '2026-12-01T00:00:00.000Z', coverage: cov(false), ...o });

describe('authorityOfRef', () => {
  it('a sharded scheduled run is APP_SCHEDULED; a sharded administrator run is INVOKING_USER_UNVERIFIED (ADMIN_INITIATED_USER is unreachable from a ref)', () => {
    expect(authorityOfRef(ref())).toBe('APP_SCHEDULED');
    expect(authorityOfRef(ref({ collectionContext: 'ADMIN_INITIATED' }))).toBe('INVOKING_USER_UNVERIFIED');
  });
  it('the ADMIN_INITIATED placeholder of a legacy snapshot never yields an administrator label', () => {
    for (const o of [{ hashKind: 'CANONICAL_HASH' }, { evidenceSchemaVersion: 'firsttry-snapshot@legacy' }, { evidenceSchemaVersion: 'legacy.snapshot@2' }, { evidenceSchemaVersion: 'ecl.snapshot@1' }, { coverage: cov(true) }]) {
      expect(authorityOfRef(ref({ collectionContext: 'ADMIN_INITIATED', ...o }))).toBe('LEGACY_UNKNOWN');
      expect(authorityOfRef(ref({ collectionContext: 'SCHEDULED_APP', ...o }))).toBe('LEGACY_UNKNOWN');
    }
  });
  it('malformed, forged or extra fields fail to LEGACY_UNKNOWN; an authority field supplied by a caller is ignored', () => {
    for (const v of [null, undefined, 'x', 1, [], {}, ref({ collectionContext: 'EVIL' }), ref({ coverage: null }), ref({ coverage: {} }), ref({ evidenceSchemaVersion: 7 })]) expect(authorityOfRef(v)).toBe('LEGACY_UNKNOWN');
    expect(authorityOfRef({ ...ref({ hashKind: 'CANONICAL_HASH' }), authority: 'ADMIN_INITIATED_USER' })).toBe('LEGACY_UNKNOWN');
    expect(authorityOfRef(ref({ collectionContext: "ADMIN_INITIATED" }))).not.toBe("ADMIN_INITIATED_USER");
  });
  it('the legacy notice is the exact owner-approved wording and unknown authority is not known', () => {
    expect(LEGACY_AUTHORITY_NOTICE).toBe('Collection authority could not be independently established for this historical snapshot. Results must not be interpreted as complete or administrator-verified access evidence.');
    expect(authorityNotice('LEGACY_UNKNOWN')).toBe(LEGACY_AUTHORITY_NOTICE);
    expect(authorityNotice('ADMIN_INITIATED_USER')).toBeNull();
    expect(isKnownAuthority(authorityOfRef(ref({ hashKind: 'CANONICAL_HASH' })))).toBe(false);
  });
});

describe('disclosureForReader', () => {
  const base = { observationSlot: 'slotA', readerSlot: 'slotA' };
  it('verified administrator: known authority allowed unqualified; unknown allowed qualified for aggregates and refused when SENSITIVE', () => {
    expect(disclosureForReader({ ...base, reader: 'VERIFIED_ADMIN', authority: 'APP_SCHEDULED', sensitivity: 'SENSITIVE' })).toEqual({ allow: true, qualified: false });
    expect(disclosureForReader({ ...base, reader: 'VERIFIED_ADMIN', authority: 'LEGACY_UNKNOWN', sensitivity: 'AGGREGATE' })).toEqual({ allow: true, qualified: true });
    expect(disclosureForReader({ ...base, reader: 'VERIFIED_ADMIN', authority: 'LEGACY_UNKNOWN', sensitivity: 'SENSITIVE' })).toEqual({ allow: false, reason: 'AUTHORITY_UNVERIFIED' });
  });
  it('a non-reader and every forged reader value is refused: authority is not a grant', () => {
    for (const reader of ['NONE', undefined, null, true, 'verified_admin', 'ADMIN', {}, 1]) for (const authority of ['APP_SCHEDULED', 'ADMIN_INITIATED_USER', 'LEGACY_UNKNOWN'] as const)
      expect(disclosureForReader({ ...base, reader, authority, sensitivity: 'AGGREGATE' })).toEqual({ allow: false, reason: 'READER_NOT_VERIFIED_ADMIN' });
  });
  it('cross-installation is refused for every reader kind, including a missing slot', () => {
    for (const reader of ['VERIFIED_ADMIN', 'GRANTED_AUDITOR'] as const) for (const [o, r] of [['slotA', 'slotB'], ['slotA', null], [null, 'slotA'], ['', ''], [undefined, undefined]] as const)
      expect(disclosureForReader({ observationSlot: o, readerSlot: r, reader, authority: 'APP_SCHEDULED', sensitivity: 'AGGREGATE' })).toEqual({ allow: false, reason: 'TENANT_MISMATCH' });
  });
  it('a granted auditor receives evidence only qualified; unknown-authority SENSITIVE data is refused; app authority never becomes unqualified end-user access', () => {
    expect(disclosureForReader({ ...base, reader: 'GRANTED_AUDITOR', authority: 'APP_SCHEDULED', sensitivity: 'SENSITIVE' })).toEqual({ allow: true, qualified: true });
    expect(disclosureForReader({ ...base, reader: 'GRANTED_AUDITOR', authority: 'LEGACY_UNKNOWN', sensitivity: 'AGGREGATE' })).toEqual({ allow: true, qualified: true });
    expect(disclosureForReader({ ...base, reader: 'GRANTED_AUDITOR', authority: 'LEGACY_UNKNOWN', sensitivity: 'SENSITIVE' })).toEqual({ allow: false, reason: 'AUTHORITY_UNVERIFIED' });
  });
});
