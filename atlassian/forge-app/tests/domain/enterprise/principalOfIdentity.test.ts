import { describe, it, expect } from 'vitest';
import { principalOfIdentity, identityOfSealedDataset } from '../../../src/domain/enterprise/collection/authority';

describe('principalOfIdentity (exact, fail-closed)', () => {
  it('maps the two known identities exactly and nothing else', () => {
    expect(principalOfIdentity('asUser')).toBe('USER');
    expect(principalOfIdentity('asApp')).toBe('APP');
    for (const x of ['asuser', 'ASUSER', 'asUserX', 'user', 'app', '', null, undefined, 1, {}]) expect(principalOfIdentity(x), String(x)).toBeNull();
  });
  it('agrees with the sealed-dataset identity table: only administrator-initiated deep datasets are USER', () => {
    for (const kind of ['accounts', 'projects', 'globalAdminGroups']) { expect(principalOfIdentity(identityOfSealedDataset('ADMIN_INITIATED', kind))).toBe('APP'); expect(principalOfIdentity(identityOfSealedDataset('SCHEDULED_APP', kind))).toBe('APP'); }
    for (const kind of ['permissionSchemes', 'projectSchemeMapping', 'projectRoles']) { expect(principalOfIdentity(identityOfSealedDataset('ADMIN_INITIATED', kind))).toBe('USER'); expect(principalOfIdentity(identityOfSealedDataset('SCHEDULED_APP', kind))).toBe('APP'); }
    expect(principalOfIdentity(identityOfSealedDataset('LEGACY', 'accounts'))).toBeNull();
    expect(principalOfIdentity(identityOfSealedDataset('ADMIN_INITIATED', 'unknownKind'))).toBeNull();
  });
});
