/**
 * Claims gate over CUSTOMER-VISIBLE strings of the enterprise review surface (R68, gap 10 groundwork; no public site is touched). Two scans with the existing claims guard
 * (`findProhibitedClaims`: certified, framework names, SOC 2, ISO 27001, compliant, all-clear, continuous, unqualified "complete", "all projects", guarantee, real time, ...) plus three extra
 * rules (prevents / protects, complete or full coverage, "ensures"):
 *  (1) every string literal of the gadget components and the review, collection-guidance and report builders;
 *  (2) every display and text the registered review keys return in the harness (first run, preflight, reviews, report, support, disclosure).
 * A phrase passes only when the same clause negates it ("not a certification") or it is the defined upper-case state token. Negative controls prove the detector.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { findProhibitedClaims } from '../../src/domain/enterprise/reporting/claimsGuard';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';

const ROOT = join(__dirname, '../..');
const EXTRA: Array<{ id: string; re: RegExp }> = [
  { id: 'PREVENTS', re: /\b(prevents?|protects? (you|your)|stops? (attacks|breaches))\b/i },
  { id: 'COMPLETE_COVERAGE', re: /\b(complete|full|total|100%) (coverage|visibility)\b/i },
  { id: 'ENSURES', re: /\bensures?\b/i },
];
const NEG = /\b(not|no|never|neither|nor|cannot|without|nothing|isn't|doesn't|don't)\b/i;
export function claimsIn(text: string): string[] {
  const out = findProhibitedClaims(text).map((f) => `${f.rule}: ${f.match} in "${text.slice(Math.max(0, f.index - 40), f.index + 60).replace(/\s+/g, ' ')}"`);
  for (const x of EXTRA) { const m = x.re.exec(text); if (m) { const before = text.slice(0, m.index); const clause = before.slice(Math.max(before.lastIndexOf('.'), before.lastIndexOf('\n')) + 1); if (!NEG.test(clause)) out.push(`${x.id}: ${m[0]} in "${text.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\s+/g, ' ')}"`); } }
  return out;
}
const FILES = [
  ...readdirSync(join(ROOT, 'src/gadget-ui/src/components')).filter((n) => /^(ReviewPanel|ReviewToolbar|FirstRunPanel|CollectionPreflightPanel|CollectionGuidancePanel|ExportAction|EnterpriseGovernancePanel|PolicyUpgradePanel)\.ts$/.test(n)).map((n) => `src/gadget-ui/src/components/${n}`),
  ...readdirSync(join(ROOT, 'src/domain/enterprise/inventory')).filter((n) => /\.ts$/.test(n)).map((n) => `src/domain/enterprise/inventory/${n}`),
  ...['firstRun', 'preflight', 'jobGuidance', 'supportDetails'].map((n) => `src/domain/enterprise/collection/${n}.ts`),
  'src/domain/enterprise/policyUpgrade.ts',
];
const literals = (src: string): string[] => [...src.matchAll(/'((?:[^'\\\n]|\\.){12,})'|"((?:[^"\\\n]|\\.){12,})"|`((?:[^`\\]|\\.){12,})`/g)].map((m) => m[1] ?? m[2] ?? m[3]).filter((s) => /\s/.test(s) && !/^(\.\.?\/|[a-z-]+\/)/.test(s) && !s.includes('${') && !/&&|===|=>|\?\.|\s\?\s/.test(s) && !/[{};=]/.test(s.slice(0, 3)));

describe('claims in customer-visible strings', () => {
  it('the detector blocks what it exists to block and lets explicit negations through (negative controls)', () => {
    for (const s of ['The app is SOC 2 certified.', 'We are ISO 27001 compliant.', 'This prevents breaches.', 'It guarantees safety.', 'Gives complete coverage of your site.', 'All projects were checked.']) expect(claimsIn(s).length, s).toBeGreaterThan(0);
    for (const s of ['This is not a certification.', 'It does not guarantee anything.', 'Nothing here is a compliance status.', 'No framework alignment is claimed.']) expect(claimsIn(s), s).toEqual([]);
  });
  it('string literals of the gadget components and the review builders carry no unsupported claim', () => {
    const hits: string[] = [];
    for (const f of FILES) for (const s of literals(readFileSync(join(ROOT, f), 'utf8'))) for (const h of claimsIn(s)) hits.push(`${f}: ${h}`);
    expect(hits).toEqual([]);
  });
  it('rendered displays and texts of the registered review keys carry no unsupported claim', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'claims', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
    const who = { accountId: 'SYN_admin' };
    for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'claims-full-0001', collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); }
    a.rt.world.jira.fieldData.fields = [{ id: 'customfield_1', name: 'Team', schema: { type: 'string', custom: 'c' }, screensCount: 1, contextsCount: 1 }];
    const keys = ['ft_getHealthQueue_v1', 'ft_getEffectiveAccessReview_v1', 'ft_getDependencyImpact_v1', 'ft_getDriftMonitor_v1', 'ft_getHygieneView_v1', 'ft_getLicenceCandidates_v1', 'ft_getSharingInventory_v1', 'ft_getAppDisclosure_v1', 'ft_getReviewReport_v1', 'ft_getConfigDocumentation_v1', 'ft_getSupportDetails_v1', 'ft_getFirstRunGuide_v1', 'ft_getCollectionPreflight_v1', 'ft_getGovernanceDashboard_v1'];
    const hits: string[] = []; let seen = 0;
    for (const k of keys) { const r: any = await a.call(k, {}, who); const t = r?.ok ? JSON.stringify(r.data) : ''; if (t) seen++; for (const s of t.match(/"(?:[^"\\]|\\.){12,}"/g) ?? []) for (const h of claimsIn(JSON.parse(s))) hits.push(`${k}: ${h}`); }
    expect(seen).toBeGreaterThanOrEqual(10); expect(hits).toEqual([]);
  }, 300000);
});
