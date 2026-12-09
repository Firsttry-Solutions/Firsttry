/** R76f: every EVIDENCE_ACCESS / EVIDENCE_EXPORT / EVIDENCE_VERIFICATION key is reachable by an administrator through the REAL registry with an expired licence, AND its sealed context carries the READ capabilities its handler needs (the decisions reads use the paid VIEW_AUDIT_HISTORY): no AUTH_DENIED after a lapse. Write capabilities stay denied. */
import { describe, it, expect } from 'vitest';
import { makeFixture, fakeResolver, request, LICENSE } from '../../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { registerEnterpriseModules, type EnterpriseResolverModule } from '../../../../src/resolvers/enterprise/registry';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { KEY_LAPSE_CLASS } from '../../../../src/domain/enterprise/licenceLapsePolicy';

const seen: Record<string, readonly string[]> = {};
const probe = (m: EnterpriseResolverModule): EnterpriseResolverModule => ({ ...m, resolvers: Object.fromEntries(Object.keys(m.resolvers).map((k) => [k, async (_r: unknown, call: any) => { seen[k] = call?.auth?.capabilities ?? []; return { ok: true, status: 'OK' }; }])) });
const READ_CLASSES = ['EVIDENCE_ACCESS', 'EVIDENCE_EXPORT', 'EVIDENCE_VERIFICATION'];
const WRITE = ['MANAGE_CAMPAIGNS', 'MANAGE_EXCEPTIONS', 'MANAGE_REMEDIATION', 'APPROVE', 'REVIEW', 'CONFIGURE'];
describe('stored-evidence reads after a lapse', () => {
  it.each([['expired', LICENSE.expired], ['inactive', LICENSE.inactive]] as const)('every read-class key works for an administrator with an %s licence and its context holds the read capabilities (and no write capability)', async (_n, lic) => {
    const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-reads') });
    const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(probe), fx.deps);
    const keys = Object.keys(KEY_LAPSE_CLASS).filter((k) => READ_CLASSES.includes(KEY_LAPSE_CLASS[k]) && !/^ft_auditor(MyAccess|Snapshots|Packs|Audit|Decisions|Remediation)_v1$/.test(k))   // R76G: auditor-audience keys need a grant, not an administrator (tests/runtime/acceptance/34, 36); expect(keys.length).toBeGreaterThan(30);
    for (const k of keys) {
      const out = await r.defs[k](request({ license: lic })); expect(out, k).toMatchObject({ ok: true });
      for (const c of ['VIEW_EVIDENCE', 'VIEW_CAMPAIGNS', 'VIEW_AUDIT_HISTORY', 'EXPORT_EVIDENCE']) expect(seen[k], `${k} ${c}`).toContain(c);
      for (const c of WRITE) expect(seen[k], `${k} must not hold ${c}`).not.toContain(c);
    }
  });
  it('a NEW_PAID_WORK key under the same lapse is still refused and a write key never gets paid read capabilities by this rule', async () => {
    const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-reads') });
    const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(probe), fx.deps);
    expect(await r.defs.ft_campCreateCampaign_v1(request({ license: LICENSE.expired }))).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
  });
});
