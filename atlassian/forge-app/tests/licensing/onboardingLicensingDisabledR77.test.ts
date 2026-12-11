/**
 * ONBOARDING WITH LICENSING DISABLED (the production default: manifest.yml has no app.licensing, the generated build switch is false, `context.license` is undefined). R77 D14 readiness: the install -> first
 * result path must work end to end for a never-licensed installation and must not hint at a price, a purchase or a trial. Existing coverage: 13_first_run (licence ACTIVE), 39_first_run_preflight (LAPSED licence),
 * ci/first_run_* (status snapshot classification). This adds the NEVER-LICENSED default with the real collection, review and verifiable export, plus a wording guard on the first-run surfaces.
 * Evidence class LOCAL_PROVEN (simulated platform); the hosted onboarding experience is UNVERIFIED (docs/enterprise/PAID_LICENSING_READINESS_R77.md section 5).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import YAML from 'yaml';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { runExport, webHasher } from '../../src/gadget-ui/src/components/ExportAction';
import { LICENCE_FALLBACK_BUILD } from '../../src/infra/enterprise/licenceBuildConfig';

const ROOT = join(__dirname, '../..');
const NEVER = { accountId: 'SYN_admin', license: undefined };   // exactly what a FREE production installation sends: a context without a licence object
// price / purchase / upgrade vocabulary that must not appear on the first-run path (D8: no price or "paid soon" statement anywhere)
const COMMERCIAL = /\b(price|prices|pricing|cost|costs|billing|invoice|buy|purchase|purchased|upgrade|checkout|per user|per month|USD|EUR|GBP|discount|coupon)\b|[$€£]\s?\d/i;

describe('licensing-disabled default', () => {
  it('the shipped configuration is FREE: no licensing block in manifest.yml, build switch false and frozen', () => {
    const m: any = YAML.parse(readFileSync(join(ROOT, 'manifest.yml'), 'utf8'));
    expect(m.app.licensing ?? null).toBeNull(); expect(LICENCE_FALLBACK_BUILD.enabled).toBe(false); expect(Object.isFrozen(LICENCE_FALLBACK_BUILD)).toBe(true);
  });

  it('install -> preflight -> collect -> review -> verifiable export succeeds for a NEVER-LICENSED installation; the licence never blocks a step; the guide names one next step each time', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'onboarding-free', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
    const seen: unknown[] = []; let calls = 0; const call = async (k: string, p: Record<string, unknown> = {}) => { calls++; const r = await a.call(k, p, NEVER); seen.push(r); return r; };
    const g0 = (await call('ft_getFirstRunGuide_v1')).data;
    expect(g0.currentStep).toBe('COLLECT'); expect(g0.steps.map((s: any) => [s.id, s.state])).toEqual([['PREFLIGHT', 'DONE'], ['COLLECT', 'NEXT'], ['REVIEW', 'LOCKED'], ['EXPORT', 'LOCKED'], ['INVENTORY', 'OPTIONAL']]);
    const pre = (await call('ft_getCollectionPreflight_v1')).data;
    expect(pre.canStart).toBe(true); const lic = pre.checks.find((c: any) => c.id === 'LICENCE');
    expect(lic).toMatchObject({ state: 'READY', blocksStart: false });   // the licence check is informational for the free floor; it can never block
    expect(pre.checks.filter((c: any) => c.blocksStart)).toEqual([]);
    let r: any; for (let i = 0; i < 60; i++) { r = await call('ft_startCollectionJob_v1', { clientRequestId: 'onboard-free-0001', collectionKind: 'FULL' }); if (r.data.continuation !== 'CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID') break; await a.rt.world.advance(30_000); }
    expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true); expect(r.data.job.state).toBe('COMMITTED');
    const g1 = (await call('ft_getFirstRunGuide_v1')).data;
    expect(g1.currentStep).toBe('REVIEW'); expect(g1.steps.find((s: any) => s.id === 'EXPORT')).toMatchObject({ state: 'OPTIONAL', action: 'EXPORT_EVIDENCE' }); expect(g1.exportRunId).toBe(r.data.job.jobId);
    expect(g1.steps.filter((s: any) => s.state === 'NEXT' || s.state === 'CURRENT').length).toBeLessThanOrEqual(1);
    const health = (await a.call('ft_getHealthQueue_v1', {}, NEVER)).data; const access = (await a.call('ft_getEffectiveAccessReview_v1', {}, NEVER)).data;   // review content is not onboarding text (the licence-review disclaimer legitimately says savings are not computed)
    expect(health.items.length).toBeGreaterThan(0); expect(['EVALUATED', 'PARTIAL']).toContain(access.status);
    const out: any = await runExport({ invoke: (k, p) => call(k, p), runRef: g1.exportRunId, hasher: webHasher(webcrypto.subtle as unknown as SubtleCrypto) });
    expect(out.ok, JSON.stringify(out).slice(0, 200)).toBe(true);
    const verify: any = await import('../../tools/verify_evidence_pack.mjs'); expect(verify.verifyPack(Buffer.from(out.bytes)).ok).toBe(true);
    expect(calls).toBeLessThan(40);   // bounded: the licence adds no extra step or retry loop (13_first_run measures 12 calls to the first review)
    // nothing on the path is a commercial statement
    const text = JSON.stringify(seen.filter((x: any) => !(x?.data && 'bytes' in x.data)).map((x: any) => (x && x.data && x.data.zipBase64 ? { ...x, data: {} } : x)));
    expect(text.match(COMMERCIAL), 'first-run responses carry no price/purchase/upgrade wording').toBeNull();
  }, 300_000);

  it('a never-licensed installation is told what still works, not that it is blocked; paid keys answer a typed licence refusal that says stored evidence, collection and export remain', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    const r = await a.call('ft_campCreateCampaign_v1', {}, NEVER);
    expect(r).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENSE_REQUIRED', recoveryCode: 'CHECK_SUBSCRIPTION' });
    expect(r.reason).toMatch(/Stored evidence, collection, export and deletion remain available/); expect(JSON.stringify(r).match(COMMERCIAL)).toBeNull();
  });
});

describe('first-run source surfaces carry no commercial wording (static guard; the strings the customer can see on the first-run path)', () => {
  const FILES = ['src/gadget-ui/src/components/FirstRunPanel.ts', 'src/domain/enterprise/collection/firstRun.ts', 'src/domain/enterprise/collection/preflight.ts', 'src/domain/enterprise/licenceLapsePolicy.ts'];
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');   // comments are internal
  it.each(FILES)('%s', (f) => {
    const src = strip(readFileSync(join(ROOT, f), 'utf8'));
    const hits = [...src.matchAll(new RegExp(COMMERCIAL.source, 'gi'))].map((m) => m[0]);
    expect(hits).toEqual([]);
  });
  it('NEGATIVE CONTROL: the guard pattern does catch commercial wording', () => {
    for (const s of ['Upgrade now', 'only $5 per user', 'Buy a licence', 'pricing page', 'USD 3', 'per month']) expect(COMMERCIAL.test(s), s).toBe(true);
    for (const s of ['Check the app licence in Manage apps if you want paid features.', 'Starting a collection and opening saved evidence still work without a licence.']) expect(COMMERCIAL.test(s), s).toBe(false);
  });
});
