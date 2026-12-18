/**
 * R77 mutation triage: (1) buildAuthorizationInputs yields exactly `null` (never undefined) when the server context names no installation, so the installation contract
 * `string | null` holds; (2) interpretMyPermissionsResponse maps a null / non-object / not-ok response to 'ERROR' without throwing.
 */
import { describe, it, expect } from 'vitest';
import { buildAuthorizationInputs, interpretMyPermissionsResponse, type AuthorizationInputsDeps } from '../../../../src/domain/enterprise/assurance/authorize';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';

const SITE = '11111111-2222-3333-4444-555555555555';
const deps: AuthorizationInputsDeps = { deriveActor: () => NO_ACTOR, probe: { administrator: () => 'GRANTED' }, roleSlots: [], policy: { roleDelegationEnabled: false }, nowMs: 1, separation: null, resourceInstallation: null };

describe('buildAuthorizationInputs installation derivation', () => {
  it.each([[{}], [{ context: {} }], [{ context: { accountId: 'x' } }], [null], [undefined], [{ context: null }]])('no installation in the server context (%j) is exactly null', (req) => {
    expect(buildAuthorizationInputs(req, deps).installation.contextInstallation).toBeNull();
  });
  it('a single or two agreeing identifiers give that installation; two disagreeing ones give null', () => {
    expect(buildAuthorizationInputs({ context: { cloudId: SITE } }, deps).installation.contextInstallation).toBe(SITE);
    expect(buildAuthorizationInputs({ context: { cloudId: SITE, installContext: `ari:cloud:jira::site/${SITE}` } }, deps).installation.contextInstallation).not.toBeUndefined();
    expect(buildAuthorizationInputs({ context: { cloudId: SITE, installContext: '99999999-2222-3333-4444-555555555555' } }, deps).installation.contextInstallation).toBeNull();
  });
});

describe('interpretMyPermissionsResponse non-object and not-ok answers', () => {
  it.each([[null], [undefined], ['str'], [42], [{ ok: false, json: async () => ({}) }], [{ ok: 'true', json: async () => ({}) }], [{ json: async () => ({}) }]])('%j is ERROR and never throws', async (r) => {
    await expect(interpretMyPermissionsResponse(Promise.resolve(r as never))).resolves.toBe('ERROR');
  });
  it('a rejected response promise is ERROR; a body that cannot be read is MALFORMED', async () => {
    await expect(interpretMyPermissionsResponse(Promise.reject(new Error('net')))).resolves.toBe('ERROR');
    await expect(interpretMyPermissionsResponse({ ok: true, json: async () => { throw new Error('bad'); } })).resolves.toBe('MALFORMED');
  });
});
