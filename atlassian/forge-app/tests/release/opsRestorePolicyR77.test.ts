/**
 * The ops-restore variant's restore-access and snapshot-trust policies are DEFAULT-DENY (variants/ops-restore/restoreAccessPolicy.ts): absent, malformed or oversized configuration can only give the default-deny policy,
 * owner widening can never remove the always-denied administration permissions, and the real restore-access safety check (assessRestoreAccess) refuses a grant under the default. Local tests with fakes: no hosted behaviour.
 */
import { describe, it, expect } from 'vitest';
import { ALWAYS_DENIED_PERMISSIONS, DEFAULT_DENY_POLICY, POLICY_ENV, SNAPSHOT_POLICY_ENV, resolveRestoreAccessPolicy, resolveSnapshotPolicy, restoreAccessPolicyProvider } from '../../variants/ops-restore/restoreAccessPolicy';
import { assessRestoreAccess, type AccessItem, type RestoreAccessPort } from '../../src/domain/enterprise/writes/restoreAccessSafety';

const port = (env: Record<string, string | undefined>): RestoreAccessPort => ({ readPolicy: restoreAccessPolicyProvider(() => env), holderExistsNow: async () => ({ status: 'OK', value: true }), actorMayAdminister: async () => ({ status: 'OK', value: true }), scheme: { projectsUsing: async () => ({ status: 'OK', value: [] }) } });
const grant = (permission: string): AccessItem => ({ ref: 'C5_PERMISSION:10000:g', component: 'C5_PERMISSION', permission, schemeId: '10000', holder: { kind: 'group', parameter: 'g' } });
const role: AccessItem = { ref: 'C6_ROLE_ACTOR:P:10:g', component: 'C6_ROLE_ACTOR', permission: null, holder: { kind: 'group', parameter: 'g' } };
const widen = (o: object) => ({ [POLICY_ENV]: JSON.stringify(o) });

describe('restore-access policy: default deny', () => {
  it('with no configuration nothing access-granting is restorable (the real safety check refuses grants and role actors)', async () => {
    expect(resolveRestoreAccessPolicy({})).toBe(DEFAULT_DENY_POLICY); expect(DEFAULT_DENY_POLICY.allowedComponents).toEqual([]);
    expect(await assessRestoreAccess(port({}), [grant('BROWSE_PROJECTS')])).toMatchObject({ ok: false, code: 'RESTORE_POLICY_DENIES_COMPONENT' });
    expect(await assessRestoreAccess(port({}), [role])).toMatchObject({ ok: false, code: 'RESTORE_POLICY_DENIES_COMPONENT' });
  });
  it.each(['not json', '{}', '[]', 'null', '{"version":"","allowedComponents":[],"deniedPermissions":[]}', '{"version":"v","allowedComponents":["C2_FIELD"],"deniedPermissions":[]}', '{"version":"v","allowedComponents":"C5_PERMISSION","deniedPermissions":[]}', '{"version":"v","allowedComponents":["C5_PERMISSION"],"deniedPermissions":[1]}', 'x'.repeat(9000)])('malformed owner configuration %# gives the default-deny policy, never a wider one', (raw) => {
    expect(resolveRestoreAccessPolicy({ [POLICY_ENV]: raw })).toBe(DEFAULT_DENY_POLICY);
  });
  it('the owner may widen to named components only; the administration permissions stay denied whatever is supplied', async () => {
    const env = widen({ version: 'owner-1', allowedComponents: ['C5_PERMISSION'], deniedPermissions: ['CREATE_ISSUES'] }); const p = resolveRestoreAccessPolicy(env);
    expect(p.allowedComponents).toEqual(['C5_PERMISSION']); for (const d of ['CREATE_ISSUES', ...ALWAYS_DENIED_PERMISSIONS]) expect(p.deniedPermissions).toContain(d);
    expect(await assessRestoreAccess(port(env), [grant('BROWSE_PROJECTS')])).toMatchObject({ ok: true });
    for (const d of ['CREATE_ISSUES', 'ADMINISTER', 'SYSTEM_ADMIN']) expect(await assessRestoreAccess(port(env), [grant(d)])).toMatchObject({ ok: false, code: 'RESTORE_POLICY_DENIES_PERMISSION' });
    expect(await assessRestoreAccess(port(env), [role])).toMatchObject({ ok: false, code: 'RESTORE_POLICY_DENIES_COMPONENT' });   // C6 was not widened
  });
  it('the provider reads the environment at call time and answers a value, never throws', async () => {
    let e: Record<string, string | undefined> = {}; const prov = restoreAccessPolicyProvider(() => e); expect((await prov()).status).toBe('OK'); e = widen({ version: 'v2', allowedComponents: ['C6_ROLE_ACTOR'], deniedPermissions: [] });
    expect(await prov()).toMatchObject({ status: 'OK', value: { version: 'v2', allowedComponents: ['C6_ROLE_ACTOR'] } });
  });
});

describe('snapshot trust policy: default deny', () => {
  it('no configuration (or malformed) = no trusted fingerprint and a fixed non-production environment', () => {
    for (const raw of [undefined, '', 'nope', '{}', '{"trustedFingerprints":"x","keyHistory":[]}', JSON.stringify({ trustedFingerprints: new Array(21).fill('a'), keyHistory: [] }), '{"trustedFingerprints":[""],"keyHistory":[]}', '{"trustedFingerprints":["a"],"keyHistory":[1]}']) {
      expect(resolveSnapshotPolicy({ [SNAPSHOT_POLICY_ENV]: raw })).toEqual({ trustedFingerprints: [], keyHistory: [], environment: 'staging' });
    }
  });
  it('a well-formed owner policy is passed through for the engine to verify against; the environment is still staging', () => {
    expect(resolveSnapshotPolicy({ [SNAPSHOT_POLICY_ENV]: JSON.stringify({ trustedFingerprints: ['ab12'], keyHistory: [{ keyId: 'k' }], environment: 'production' }) })).toMatchObject({ trustedFingerprints: ['ab12'], environment: 'staging' });
  });
});
