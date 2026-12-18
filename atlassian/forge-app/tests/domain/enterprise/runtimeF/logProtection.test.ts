/**
 * Runtime builder F / log protection (EA-14, TM-I03) over the WHOLE registered enterprise surface (demo module with every classification shape, plus the lane
 * modules when present): every console method and stdout/stderr write is captured across hostile paths; no identifier, justification text, seal or secret may appear.
 */
import { describe, it, expect } from 'vitest';
import { registerEnterpriseModules, enterpriseClassificationRows } from '../../../../src/resolvers/enterprise/registry';
import { createGuardHooks } from '../../../../src/infra/enterprise/guardHooks';
import { makeFixture, scriptedTransport, fakeResolver, request, licensedRequest, LICENSE, CLOUD_A } from '../../../support/enterprise/runtime.mts';
import { makeDemoModule, newEffects } from '../../../support/enterprise/demoModule.mts';
import { loadRuntimeModules } from '../../../support/enterprise/allModules.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';
import { captureLogs } from '../../../support/enterprise/logCapture.mts';

const ACCOUNT = 'SYN_canary_account_77';
const JUSTIFICATION = 'JUSTIFICATION-CANARY: Alice Example approved because of the audit finding';
const SECRET = ['SECRET', 'CANARY', 'sealing', 'key', 'material'].join('-');
const EMAIL = 'canary.person@example.invalid';
const CANARIES = [ACCOUNT, JUSTIFICATION, 'Alice Example', SECRET, EMAIL, CLOUD_A.slice(0, 13), 'ari:cloud'];

describe('no identifier, free text, seal or secret reaches any log line, on any enterprise key, on any hostile path', () => {
  it('runs every key through allowed, denied, unlicensed, check-failed, malformed-input and throwing-handler paths with canaries everywhere a client can put them', async () => {
    const { loaded } = await loadRuntimeModules();
    const hostilePayload = { justification: JUSTIFICATION, accountId: ACCOUNT, email: EMAIL, secret: SECRET, roles: ['APPROVER'], nested: { note: JUSTIFICATION }, items: [ACCOUNT] };
    const sink: string[] = [];
    const { all } = await captureLogs(async () => {
      for (const mode of ['ADMIN', 'NOT_ADMIN', 'HTTP_429', 'THROWS', 'MALFORMED_BODY'] as const) {
        for (const lic of ['active', 'inactive', 'malformed', 'undefined'] as const) {
          for (const identity of [false, true]) {
            const fx = makeFixture({ transport: scriptedTransport(mode), env: identity ? { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' } : {}, installSecret: identity ? syntheticInstallSecret(SECRET) : null });
            const r = fakeResolver(); const demo = makeDemoModule(newEffects());
            const throwing = { ...demo, resolvers: Object.fromEntries(Object.keys(demo.resolvers).map((k) => [k, async () => { throw new Error(`boom ${JUSTIFICATION} ${ACCOUNT} ${SECRET}`); }])) };
            registerEnterpriseModules(r, [throwing, ...loaded.filter(() => mode === 'ADMIN')], fx.deps, createGuardHooks({ log: (l) => { console.log(l); sink.push(l); }, error: (l) => { console.error(l); sink.push(l); } }));
            for (const k of Object.keys(r.defs)) {
              for (const req of [licensedRequest(lic, { accountId: ACCOUNT, payload: hostilePayload, top: hostilePayload }), request({ accountId: null, payload: hostilePayload, top: hostilePayload, license: LICENSE[lic] }), request({ cloudId: null, accountId: ACCOUNT, payload: hostilePayload })]) await r.defs[k](req);
            }
          }
        }
      }
    });
    expect(sink.length).toBeGreaterThan(50);            // the hooks really did log (the assertion below is not vacuous)
    for (const c of CANARIES) expect(all.includes(c), `canary leaked: ${c.slice(0, 16)}`).toBe(false);
    expect(all).not.toMatch(/ap1_[0-9a-f]{16}/);        // not even a pseudonym
    expect(all).not.toMatch(/\b[0-9a-f]{64}\b/);        // no seal / hash material
    for (const line of sink) expect(line).toMatch(/^\[FT_ENTERPRISE_(?:AUTH|ERROR)\] key=ft_[A-Za-z0-9]+_v\d+ /);
  });
  it('the guard hook output contains only the key, stage/capability and a fixed code; an error is reported by class name only and sanitised', () => {
    const lines: string[] = []; const h = createGuardHooks({ log: (l) => lines.push(l), error: (l) => lines.push(l) });
    h.onError!('ft_x_v1', 'HANDLER', Object.assign(new Error('msg with ' + ACCOUNT), { name: 'Weird Name/' + ACCOUNT }));
    h.onError!('ft_x_v1', 'AUDIT', 'a string');
    expect(lines[0]).toMatch(/^\[FT_ENTERPRISE_ERROR\] key=ft_x_v1 stage=HANDLER kind=\w{0,40}$/); expect(lines[0]).not.toContain('msg with'); expect(lines[1]).toContain('kind=NonError');
  });
  it('a denial envelope returned to the client carries no identifier, tenant id or entitlement detail either', async () => {
    const fx = makeFixture({ transport: scriptedTransport('NOT_ADMIN') }); const r = fakeResolver(); registerEnterpriseModules(r, [makeDemoModule(newEffects())], fx.deps);
    const out = JSON.stringify(await r.defs.ft_demoCampaignRead_v1(licensedRequest('active', { accountId: ACCOUNT })));
    for (const c of [ACCOUNT, CLOUD_A, 'trial', 'subscription']) expect(out).not.toContain(c);
    expect(enterpriseClassificationRows([makeDemoModule(newEffects())]).length).toBeGreaterThan(10);
  });
});
