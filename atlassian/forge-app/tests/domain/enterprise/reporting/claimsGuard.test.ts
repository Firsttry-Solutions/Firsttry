// @vitest-environment jsdom
/**
 * Lane 4 (F): claims guard. Scans this lane's strings, documents, rendered views and generated pack text for claims the product may not make
 * (certified, compliant, all-clear, continuous, unqualified complete, verified remediation without a qualifier, framework names, signed/tamper-proof wording).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { CLAIM_RULES, findProhibitedClaims } from '../../../../src/domain/enterprise/reporting/claimsGuard';
import { buildDashboardViewModel } from '../../../../src/domain/enterprise/reporting/viewModels';
import { exportViewModel, type ExportPhase } from '../../../../src/domain/enterprise/reporting/exportStatus';
import { readmeTextV5, INTEGRITY_STATEMENT, buildPackV5 } from '../../../../src/domain/enterprise/reporting/packFormat5';
import { renderGovernanceDashboard } from '../../../../src/gadget-ui/src/enterprise/GovernanceDashboard';
import { renderExportStatus } from '../../../../src/gadget-ui/src/enterprise/ExportStatus';
import { generateTenant } from '../../../support/scale/index.mts';
import { packInput } from '../../../support/reporting/fixtures.mts';
import { audit, campaigns, collection, dashboard, datasets, evRef, exceptions, remediation, risks, remediationRows } from '../../../support/reporting/dashboardFixtures.mts';

const ROOT = join(__dirname, '../../../..');
const hits = (t: string) => findProhibitedClaims(t).map(f => `${f.rule}:"${f.match}" in "${f.clause}"`);

describe('the guard itself', () => {
  it.each([
    'This system is SOC 2 compliant.', 'Certified by an auditor.', 'The environment is audit-ready and tamper-proof.', 'Evidence is collected continuously.', 'We provide continuous monitoring.',
    'All clear: nothing found.', 'Coverage is complete.', 'Complete coverage of every project.', 'Reviews all projects and all accounts.', 'This is a verified remediation.', 'Remediation verified.',
    'Evidence is signed PDF output.', 'We guarantee independence.', 'Real-time evidence.', 'Pen tested by a third party.', 'No personal data is handled.', 'Fully compliant with GDPR.',
  ])('flags: %s', (s) => { expect(findProhibitedClaims(s).length, s).toBeGreaterThan(0); });
  it.each([
    'This is not a compliance certification.', 'An empty list is not an all-clear.', 'The pack does not prove who produced it or any compliance status.', 'Coverage is not complete.', 'The listing is incomplete.',
    'Complete for what the app can read.', 'Coverage state: COMPLETE', 'Resolved, verified against snapshot snap7; coverage limits apply.', 'Campaign completed.', 'Collection is periodic, not continuous.',
    'Nothing is certified.', 'The pack is unsigned.', 'A downloaded pack proves integrity and internal consistency only.', 'Consecutive failures: 3.', 'Resolved (checked against evidence snap2; coverage limits apply)',
  ])('allows: %s', (s) => { expect(hits(s), s).toEqual([]); });
  it('a negator in ANOTHER sentence does not excuse a claim', () => { expect(findProhibitedClaims('We do not sign packs. The product is certified.').map(f => f.rule)).toEqual(['CERTIFIED']); });
  it('has a stated reason for every rule', () => { for (const r of CLAIM_RULES) expect(r.why.length).toBeGreaterThan(10); });
});

describe('strings, documents and rendered views of this lane contain no prohibited claim', () => {
  const walk = (d: string, exts: RegExp): string[] => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p, exts) : exts.test(n) ? [p] : []; });
  const files = [
    ...walk(join(ROOT, 'src/domain/enterprise/reporting'), /\.ts$/).filter(f => !f.endsWith('claimsGuard.ts')),
    ...walk(join(ROOT, 'src/gadget-ui/src/enterprise'), /\.(ts|md)$/),
    ...walk(join(ROOT, 'tests/support/reporting'), /\.mts$/),
    join(ROOT, 'tools/verify_evidence_pack.mjs'),
  ];
  it('scans the expected files', () => { expect(files.length).toBeGreaterThanOrEqual(14); });
  /** Prose of a source file: comments and string literals (template placeholders removed). Identifier-like literals (ids, enum tokens) are not prose. */
  const prose = (src: string): string => {
    const parts: string[] = []; const noComments = src.replace(/\/\*[\s\S]*?\*\/|(^|[^:'"`\\])\/\/[^\n]*/g, (m) => { parts.push(m.replace(/^[^/]*/, '')); return ''; });
    for (const m of noComments.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? []) { const t = m.slice(1, -1).replace(/\$\{[^}]*\}/g, 'X'); if (/\s/.test(t)) parts.push(t); }
    return parts.join('\n');
  };
  /** R77 D05: the verifier restates, byte for byte, two qualified sentences of the drift engine (src/domain/enterprise/drift/driftEngine.ts) so a recomputed result equals the engine's. Both state a PRECONDITION of a comparison ("both ... complete and fresh"), not a coverage claim, and tests/tools/driftRecomputeParityR77.test.ts fails if they diverge. Only these two exact sentences are exempt. */
  const MIRRORED = ['Drift is computed between two committed evidence runs of the same collection context, both complete and fresh for every coverage dataset; it describes what changed in what the FirstTry app could read, not who changed it or when between the two collections.', 'NOT_LISTED_ON_COMPLETE_LISTING: deleted, archived, moved or no longer listed; both listings were complete.'];
  it.each(files.map(f => [f.slice(ROOT.length + 1), f] as const))('%s', (_n, f) => { const text = readFileSync(f, 'utf8'); const t = f.endsWith('.md') ? text : prose(text); expect(hits(f.endsWith('verify_evidence_pack.mjs') ? MIRRORED.reduce((a, m) => a.split(m).join(''), t) : t)).toEqual([]); });

  const SKIP = new Set(['id', 'kind', 'state', 'statusKind', 'evidenceId', 'contentHash', 'statusSymbol', 'asOfUtc']);
  const strings = (v: unknown, out: string[] = []): string[] => { if (typeof v === 'string') out.push(v); else if (Array.isArray(v)) v.forEach(x => strings(x, out)); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!SKIP.has(k)) strings(x, out); return out; };
  const textOf = (root: Node): string => { const out: string[] = []; const w = document.createTreeWalker(root, 4); for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n.textContent ?? ''); return out.join(' '); };
  const matrix = [
    dashboard(),
    dashboard({ datasets: { status: 'OK', data: datasets({ states: { accounts: 'FAILED', projects: 'PARTIAL', projectRoles: 'UNKNOWN' }, ageDays: 40 }) }, risks: { status: 'OK', data: risks({ snapshots: [evRef({ n: 1, legacy: true })], open: [0] }) } }),
    dashboard({ risks: { status: 'OK', data: risks({ snapshots: [evRef({ n: 1 }), evRef({ n: 2, context: 'SCHEDULED_APP' })], open: [4, 2] }) }, campaigns: { status: 'OK', data: campaigns({ more: true, active: null, overdue: null }) }, exceptions: { status: 'OK', data: exceptions(undefined, true) }, remediation: { status: 'OK', data: remediation(remediationRows(), true) } }),
    dashboard({ collection: { status: 'OK', data: collection({ consecutiveFailures: 4, lastFailureCode: 'RATE_LIMITED', lastFailureAtUtc: '2026-12-05T00:00:00.000Z' }) }, audit: { status: 'OK', data: audit({ chainLinksVerified: false }) } }),
    dashboard({ collection: { status: 'OK', data: collection({ scheduleEnabled: false }) }, audit: { status: 'OK', data: audit({ chainLinksVerified: null, exportable: false }) } }),
    dashboard({ access: { allow: false, reason: 'NOT_ADMINISTRATOR' } }),
    dashboard({ risks: { status: 'LOADING' }, campaigns: { status: 'DENIED', reason: 'ROLE_NOT_ASSIGNED' }, exceptions: { status: 'ERROR', code: 'KVS_READ_FAILED' } }),
    dashboard({ datasets: { status: 'OK', data: [] }, risks: { status: 'OK', data: risks({ snapshots: [], rows: 0 }) }, campaigns: { status: 'OK', data: campaigns({ rows: [], total: 0 }) }, exceptions: { status: 'OK', data: exceptions([]) }, remediation: { status: 'OK', data: remediation([]) } }),
  ];
  it('every string of every view-model state (loading, empty, partial, stale, denied, error, ready) passes', () => {
    let n = 0;
    for (const input of matrix) for (const s of strings(buildDashboardViewModel(input))) { n++; expect(hits(s), s.slice(0, 80)).toEqual([]); }
    expect(n).toBeGreaterThan(500);
  });
  it('every rendered DOM text passes (including summaries, notes, table cells and the evidence and limitation lists)', () => {
    for (const input of matrix) { document.body.innerHTML = ''; document.body.appendChild(renderGovernanceDashboard(buildDashboardViewModel(input), { onRequestPage: () => undefined })); expect(hits(textOf(document.body))).toEqual([]); }
  });
  it('every export status text passes, in every phase', () => {
    for (const phase of ['IDLE', 'OPENING', 'FETCHING', 'VERIFYING', 'COMPLETE', 'INCOMPLETE', 'REFUSED', 'DENIED'] as ExportPhase[]) for (const retryable of [true, false]) {
      const vm = exportViewModel({ phase, fetchedPages: 3, totalPages: 7, code: 'PAGE_HASH_MISMATCH', retryable });
      expect(hits(strings(vm).join('\n')), phase).toEqual([]);
      document.body.innerHTML = ''; document.body.appendChild(renderExportStatus(vm, { onStart: () => undefined, onResume: () => undefined, onDownload: () => undefined })); expect(hits(textOf(document.body)), phase).toEqual([]);
    }
  });
  it('the pack text generated by format 5 passes: README, integrity statement, coverage limitations and the report section, for complete and incomplete evidence', () => {
    expect(hits(readmeTextV5())).toEqual([]); expect(hits(INTEGRITY_STATEMENT)).toEqual([]);
    for (const coverage of [{}, { projects: 'PARTIAL' as const, accounts: 'UNKNOWN' as const, permissionSchemes: 'FAILED' as const }]) {
      const t = packInput(generateTenant('small'), { coverage, kinds: ['accounts', 'projects'], governance: { auditEvents: 2, auditTotal: 9 } });
      const r = buildPackV5(t.input, t.run.reader); if (!r.ok) throw new Error(r.errors.join());
      const ent = JSON.parse(r.value.files['enterprise.json'].toString());
      for (const l of ent.coverageLimitations) expect(hits(l.text), l.id).toEqual([]);
      expect(hits(ent.reviewScope.statement)).toEqual([]);
      expect(hits(r.value.files['README.txt'].toString())).toEqual([]);
      const pdfText = Array.from(r.value.files['report.pdf'].toString('latin1').matchAll(/\((.*)\) Tj/g)).map(m => m[1]).join(' ');
      expect(pdfText.length).toBeGreaterThan(200); expect(hits(pdfText)).toEqual([]);
    }
  });
});
