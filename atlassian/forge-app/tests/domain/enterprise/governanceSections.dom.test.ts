// @vitest-environment jsdom
/**
 * R76d reachability: the exceptions view, the management briefing reader and the verification policy panel (render-only, server-supplied text), the deletion receipt + signing key fingerprint, and the
 * wiring that calls only registered resolver keys. jsdom: XSS-as-text, aria-live, no timers, disabled-with-reason states, refusal rendering for a non-administrator / blind viewer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderExceptionsView } from '../../../src/gadget-ui/src/components/GovernanceExceptionsPanel';
import { renderBriefing } from '../../../src/gadget-ui/src/components/BriefingPanel';
import { renderVerificationPolicy } from '../../../src/gadget-ui/src/components/VerificationPolicyPanel';
import { mountGovernanceSections } from '../../../src/gadget-ui/src/governanceSections';
import { wirePrivacyErasure } from '../../../src/gadget-ui/src/privacyErasure';
import { buildDashboardViewModel } from '../../../src/domain/enterprise/reporting/viewModels';
import { dashboard, risks } from '../../support/reporting/dashboardFixtures.mts';
import { RESOLVER_OF_PAGE_KIND } from '../../../src/domain/enterprise/reporting/wire';
import { receiptFingerprintText } from '../../../src/gadget-ui/src/receiptDisplay';
import { renderL0Dashboard, mapL0SnapshotResponse } from '../../../src/gadget-ui/src/l0_snapshot_mapper';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';
import { PRODUCT_DEFAULT_POLICY, STRICTEST_POLICY, CONTROL_CLASSES, CONTROL_CLASSIFICATION } from '../../../src/domain/enterprise/verificationPolicy';

const SRC = ['components/GovernanceExceptionsPanel.ts', 'components/BriefingPanel.ts', 'components/VerificationPolicyPanel.ts', 'governanceSections.ts', 'receiptDisplay.ts'].map((f) => readFileSync(`src/gadget-ui/src/${f}`, 'utf8'));
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const EXC = {
  available: true, asOfUtc: '2026-12-08T10:00:00.000Z', statement: 'Items are ordered by fixed rules, not a score.', notShown: 3, deliveryAvailable: true,
  coverage: { state: 'PARTIAL', unknownScopes: ['projectRoles'], incomplete: true, text: 'Coverage is PARTIAL: 1 scope(s) were not evaluated and are NOT counted as passing.' },
  quiet: { unchangedNonCritical: 4, improved: 1, exceptionAccepted: 2, resolvedObserved: 5 }, passing: { count: 9, coverageStatement: '9 controls evaluated and passing.' },
  items: [
    { findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10000', severity: 'HIGH', state: 'WORSENED', group: 0, escalation: true, escalationReasons: ['SEVERITY_AT_OR_ABOVE_POLICY'], explanation: 'PUBLIC_PROJECT_ACCESS on project 10000, severity HIGH: <img src=x onerror=alert(1)>', changedSince: 'CHANGED', occurrences: 2, firstSeenUtc: 'a', notCovered: ['Covers only the permission data read.'], delivery: { state: 'DELIVERY_FAILED', attempts: 2, failureCode: 'CHANNEL_DOWN', nextRetryAtUtc: '2026-12-08T11:00:00.000Z', acknowledgedAtUtc: null } },
    { findingId: 'ANY_LOGGED_IN', projectId: '10001', severity: 'MEDIUM', state: 'NEW', group: 5, escalation: false, escalationReasons: [], explanation: 'ANY_LOGGED_IN on project 10001, severity MEDIUM: First observed.', changedSince: 'NEW', occurrences: 1, firstSeenUtc: 'b', notCovered: [], delivery: null },
    { findingId: 'X', projectId: '1', severity: 'bad sev!', state: 'NEW', explanation: 'dropped' },
  ],
};
describe('exceptions view panel', () => {
  it('renders severity order, derived escalation, delivery state, coverage and incomplete disclosure, the capped-list count; hostile text stays text; malformed items are dropped', () => {
    const r = renderExceptionsView(EXC, { onRefresh: () => undefined })!; document.body.appendChild(r.root);
    const lis = [...r.root.querySelectorAll('li')]; expect(lis.map((l) => l.getAttribute('data-ft-severity'))).toEqual(['HIGH', 'MEDIUM']);
    expect(lis[0].textContent).toMatch(/ESCALATED/); expect(lis[0].textContent).toMatch(/Reason\(s\): SEVERITY_AT_OR_ABOVE_POLICY/); expect(lis[0].querySelector('[data-ft-delivery]')!.textContent).toMatch(/Delivery failed, 2 attempt\(s\), failure code CHANNEL_DOWN, next retry/);
    expect(lis[1].querySelector('[data-ft-delivery]')!.textContent).toMatch(/No notification was raised/);
    expect(r.root.querySelector('[data-ft-exv-coverage]')!.getAttribute('data-ft-exv-coverage')).toBe('INCOMPLETE'); expect(r.root.textContent).toMatch(/Incomplete: Coverage is PARTIAL/);
    expect(r.root.querySelector('[data-ft-exv-notshown]')!.textContent).toMatch(/3 more open item/); expect(r.root.textContent).toMatch(/4 unchanged, 1 improved, 2 under an accepted exception, 5 observed resolved/);
    expect(r.root.querySelector('img')).toBeNull(); expect(r.status.getAttribute('aria-live')).toBe('polite');
  });
  it('no ledger is said plainly (never an all-clear); an empty list states its coverage limit; malformed data renders nothing; reload reports through the live status', () => {
    let n = 0; const none = renderExceptionsView({ available: false, text: 'No exceptions ledger has been stored yet.' }, { onRefresh: () => { n++; } })!; expect(none.root.textContent).toMatch(/No exceptions ledger has been stored yet/); expect(none.root.textContent).not.toMatch(/passing|all clear/i);
    none.root.querySelector('button')!.click(); expect(n).toBe(1); expect(none.status.textContent).toMatch(/Reloading/);
    const empty = renderExceptionsView({ ...EXC, items: [], notShown: 0, coverage: { state: 'COMPLETE', unknownScopes: [], incomplete: false, text: 'Coverage of the latest run is COMPLETE for the controls FirstTry evaluates.' } }, { onRefresh: () => undefined })!; expect(empty.root.textContent).toMatch(/No open exception needs attention.*limited to the coverage stated above/);
    for (const bad of [null, undefined, {}, { available: 'yes' }, 'x']) expect(renderExceptionsView(bad, { onRefresh: () => undefined })).toBeNull();
  });
});

describe('exceptions view panel: bounded summary and paged detail (R76h)', () => {
  const SUM = { actionable: 19998, escalated: 2, byGroup: { '3': 19998 }, bySeverity: { HIGH: 13332, MEDIUM: 6666 }, byState: { NEW: 19998 }, byFinding: { PUBLIC_PROJECT_ACCESS: 6666, ANYONE_BROWSE: 13332 }, topProjects: [{ projectId: '100000', count: 3 }], projectsDistinct: 6666, otherProjectsActionable: 19995 };
  const item = (n: number, sev = 'HIGH') => ({ ref: `F:${n}`, findingId: 'F', projectId: String(n), severity: sev, state: 'NEW', group: 3, escalation: false, escalationReasons: [], explanation: `F on project ${n}`, changedSince: 'NEW', occurrences: 1, firstSeenUtc: 'a', notCovered: [], delivery: null });
  const page = (from: number, n: number, more: boolean) => ({ available: true, pageStatus: 'OK', items: Array.from({ length: n }, (_, i) => item(from + i)), nextCursor: more ? `c${from + n}` : null, complete: !more });
  const HEAD = { ...EXC, items: [item(1)], notShown: 19997, summary: SUM, paging: { detailAvailable: true, maxLimit: 200, defaultLimit: 100 } };
  it('shows counts by severity, type and project, and pages the complete detail on request: cursor passed through, items appended, completion stated, never a timer', async () => {
    const reqs: any[] = []; const replies = [page(1, 100, true), page(101, 40, false)];
    const r = renderExceptionsView(HEAD, { onRefresh: () => undefined, onPage: async (q) => { reqs.push(q); return replies.shift(); } })!; document.body.appendChild(r.root);
    const sum = r.root.querySelector('[data-ft-exv-summary]')!.textContent!; expect(sum).toMatch(/Open items needing attention: 19998, 2 escalated/); expect(sum).toMatch(/By severity: HIGH 13332, MEDIUM 6666/); expect(sum).toMatch(/By type: ANYONE_BROWSE 13332, PUBLIC_PROJECT_ACCESS 6666/); expect(sum).toMatch(/100000 \(3\).*19995 more item\(s\).*6666 projects/);
    expect(r.root.querySelector('[data-ft-exv-notshown]')!.textContent).toMatch(/Show every open item/);
    const more = r.root.querySelector<HTMLButtonElement>('[data-ft-exv-more]')!; more.click(); await flush();
    expect(reqs[0]).toEqual({ cursor: null, limit: 100, scope: 'ACTIONABLE', filter: {} }); expect(r.root.querySelectorAll('[data-ft-exv-detail] li').length).toBe(100); expect(r.root.querySelector('[data-ft-exv-detail-status]')!.textContent).toMatch(/Showing 100 item\(s\) so far; more remain/);
    more.click(); await flush(); expect(reqs[1].cursor).toBe('c101'); expect(r.root.querySelectorAll('[data-ft-exv-detail] li').length).toBe(140); expect(r.root.querySelector('[data-ft-exv-detail-status]')!.textContent).toMatch(/All matching open items are shown \(140\)/); expect(more.textContent).toBe('All items shown');
    more.click(); await flush(); expect(reqs.length).toBe(2);
  });
  it('a severity filter restarts the list server-side; a changed snapshot and a failed page are said in words and the list is not mixed; hostile page text stays text', async () => {
    const reqs: any[] = []; const replies: any[] = [page(1, 100, true), { available: true, pageStatus: 'SNAPSHOT_CHANGED', text: 'The ledger was replaced by a newer evaluation while you were paging.' }, null, { ...page(500, 1, false), items: [{ ...item(500), explanation: '<img src=x onerror=alert(1)>' }] }];
    const r = renderExceptionsView(HEAD, { onRefresh: () => undefined, onPage: async (q) => { reqs.push(q); return replies.shift(); } })!; document.body.appendChild(r.root);
    const more = r.root.querySelector<HTMLButtonElement>('[data-ft-exv-more]')!, sel = r.root.querySelector<HTMLSelectElement>('[data-ft-exv-filter]')!; expect([...sel.options].map((o) => o.value)).toEqual(['', 'HIGH', 'MEDIUM']);
    more.click(); await flush(); expect(r.root.querySelectorAll('[data-ft-exv-detail] li').length).toBe(100);
    more.click(); await flush(); expect(reqs[1].cursor).toBe('c101'); expect(r.root.querySelectorAll('[data-ft-exv-detail] li').length).toBe(0); expect(r.status.textContent).toMatch(/replaced by a newer evaluation/);
    sel.value = 'MEDIUM'; sel.dispatchEvent(new Event('change')); more.click(); await flush(); expect(reqs[2]).toEqual({ cursor: null, limit: 100, scope: 'ACTIONABLE', filter: { severity: 'MEDIUM' } }); expect(r.status.textContent).toMatch(/could not be loaded/); expect(r.root.querySelectorAll('[data-ft-exv-detail] li').length).toBe(0);
    more.click(); await flush(); expect(r.root.querySelector('[data-ft-exv-detail] img')).toBeNull(); expect(r.root.querySelector('[data-ft-exv-detail]')!.textContent).toMatch(/<img src=x/);
  });
  it('without a page handler or when the capped list is already complete there is no browse control; the old payload (no summary) still renders', () => {
    expect(renderExceptionsView(HEAD, { onRefresh: () => undefined })!.root.querySelector('[data-ft-exv-browse]')).toBeNull();
    expect(renderExceptionsView({ ...HEAD, paging: { detailAvailable: false } }, { onRefresh: () => undefined, onPage: async () => null })!.root.querySelector('[data-ft-exv-browse]')).toBeNull();
    const old = renderExceptionsView(EXC, { onRefresh: () => undefined })!; expect(old.root.querySelector('[data-ft-exv-summary]')).toBeNull(); expect(old.root.querySelectorAll('li').length).toBe(2);
  });
});

const BRF = { status: 'OK', briefing: { briefingId: 'brf-admin-i000003', version: 4, generatedAtUtc: '2026-12-07T00:00:00.000Z', contentHash: 'a'.repeat(64), omittedForViewer: 2, audience: 'ADMIN', sections: [
  { id: 'WHAT_MATTERS_NOW', title: 'What matters now', status: 'OK', notAvailableText: null, notShown: 1, statements: [{ text: 'Project 10000 is open to anyone <b>x</b>', evidence: [{ recordId: 'snap-1', contentHash: 'b'.repeat(64) }] }], notCovered: ['Only stored evidence is covered.'] },
  { id: 'UNRESOLVED', title: 'Unresolved', status: 'NOT_AVAILABLE', notAvailableText: 'NOT AVAILABLE: governance records are not read here.', notShown: 0, statements: [], notCovered: ['n/a'] }] } };
describe('briefing panel', () => {
  it('shows sections as the server re-authorised them, the omission count, evidence references, not-covered text and a download; markup stays text', () => {
    const got: string[] = []; const r = renderBriefing(BRF, { onDownload: (id) => got.push(id), onRefresh: () => undefined })!;
    expect(r.root.querySelector('b')).toBeNull(); expect(r.root.textContent).toMatch(/Project 10000 is open to anyone <b>x<\/b> \[evidence: snap-1@bbbbbbbbbbbb\]/);
    expect(r.root.querySelector('[data-ft-brf-omitted]')!.textContent).toMatch(/2 statement\(s\).*not shown because your current access/); expect(r.root.textContent).toMatch(/NOT AVAILABLE: governance records/); expect(r.root.textContent).toMatch(/1 more not shown/);
    expect([...r.root.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Download briefing (zip)', 'Reload briefing']);
    r.root.querySelector('button')!.click(); expect(got).toEqual(['brf-admin-i000003']); expect(r.status.getAttribute('aria-live')).toBe('polite');
  });
  it('NOT_FOUND / DENIED / INTEGRITY_FAILURE show only the server sentence and no download; a forged id or malformed data renders nothing of the briefing', () => {
    for (const status of ['NOT_FOUND', 'DENIED', 'INTEGRITY_FAILURE']) { const r = renderBriefing({ status, text: `sentence ${status}` }, { onDownload: () => undefined, onRefresh: () => undefined })!; expect(r.root.textContent).toContain(`sentence ${status}`); expect([...r.root.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Reload briefing']); }
    const forged = renderBriefing({ ...BRF, briefing: { ...BRF.briefing, briefingId: '../etc' } }, { onDownload: () => undefined, onRefresh: () => undefined })!; expect(forged.root.textContent).not.toMatch(/Project 10000/);
    expect(renderBriefing(null, { onDownload: () => undefined, onRefresh: () => undefined })).toBeNull();
  });
});

const POLICY = (o: Record<string, unknown> = {}) => ({ statement: 'This is a FirstTry verification policy.', summary: 'The default verification policy is in force.', effective: { source: 'DEFAULT', policyId: 'ft.verification-policy', version: null, params: PRODUCT_DEFAULT_POLICY, fallbackReason: null, ...o }, productDefault: PRODUCT_DEFAULT_POLICY, strictestFallback: STRICTEST_POLICY, floors: {}, classification: CONTROL_CLASSES.map((c) => ({ controlClass: c, requirement: CONTROL_CLASSIFICATION[c] })) });
describe('verification policy panel', () => {
  it('discloses DEFAULT / CUSTOMER / FALLBACK_STRICTEST; the floors (CRITICAL, mandatory classes) are checked/unchecked-disabled with the reason; save sends exactly the edit with expectedVersion', () => {
    const saved: any[] = []; const r = renderVerificationPolicy(POLICY(), { onSave: (v, p) => saved.push([v, p]) })!; document.body.appendChild(r.root);
    expect(r.root.querySelector('[data-ft-vp-source]')!.textContent).toMatch(/default policy \(no customer version saved\)/);
    const cb = (id: string) => r.root.querySelector<HTMLInputElement>(`#${id}`)!;
    expect(cb('ft-vp-h-CRITICAL').checked && cb('ft-vp-h-CRITICAL').disabled).toBe(true); expect(cb('ft-vp-i-CRITICAL').disabled).toBe(true); expect(document.getElementById('ft-vp-h-CRITICAL-d')!.textContent).toMatch(/CRITICAL always needs a person/);
    for (const c of CONTROL_CLASSES) { const b = cb(`ft-vp-m-${c}`); expect(b.disabled, c).toBe(CONTROL_CLASSIFICATION[c] === 'MANDATORY_INDEPENDENT'); }
    cb('ft-vp-h-MEDIUM').checked = true; cb('ft-vp-i-MEDIUM').checked = true; cb('ft-vp-m-ACCESS_HYGIENE').checked = true; (r.root.querySelector('#ft-vp-ids') as HTMLInputElement).value = 'DIRECT_USER_GRANTS, ANY_LOGGED_IN';
    r.root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(saved).toEqual([[0, { humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'], independentPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'], independentFindingIds: ['DIRECT_USER_GRANTS', 'ANY_LOGGED_IN'], machineAllowedControlClasses: ['ACCESS_HYGIENE'] }]]);
    expect(r.root.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true); expect(r.status.textContent).toBe('Saving...'); expect(r.status.getAttribute('aria-live')).toBe('polite');
    const fb = renderVerificationPolicy(POLICY({ source: 'FALLBACK_STRICTEST', fallbackReason: 'STORED_POLICY_UNREADABLE' }), { onSave: () => undefined })!; expect(fb.root.textContent).toMatch(/Strictest fallback.*Reason: STORED_POLICY_UNREADABLE/);
    const cu = renderVerificationPolicy(POLICY({ source: 'CUSTOMER', version: 3 }), { onSave: () => undefined })!; expect(cu.root.textContent).toMatch(/Your saved policy, version 3/);
  });
  it('a bad finding id is refused locally with a message and nothing is sent; hostile summary stays text; malformed data renders nothing', () => {
    const saved: unknown[] = []; const r = renderVerificationPolicy({ ...POLICY(), summary: '<script>x</script>' }, { onSave: (...a) => saved.push(a) })!; expect(r.root.querySelector('script')).toBeNull();
    (r.root.querySelector('#ft-vp-ids') as HTMLInputElement).value = 'bad id!'; r.root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(saved).toEqual([]); expect(r.status.textContent).toMatch(/may contain only letters/);
    for (const bad of [null, {}, { effective: { source: 'NOPE', params: {} } }]) expect(renderVerificationPolicy(bad, { onSave: () => undefined })).toBeNull();
  });
});

describe('wiring (mountGovernanceSections)', () => {
  beforeEach(() => { document.body.innerHTML = ''; (URL as any).createObjectURL = vi.fn(() => 'blob:x'); (URL as any).revokeObjectURL = vi.fn(); });
  it('calls only registered resolver keys, loads once with no timers, shows a refusal in the server words for a non-administrator, and malformed answers render nothing', async () => {
    const calls: string[] = []; const host = document.createElement('div'); document.body.appendChild(host);
    mountGovernanceSections(host, async (k) => { calls.push(k); return { ok: false, status: 'FORBIDDEN', reason: 'Jira administrator permission is required for this action.', nextStep: 'Ask a Jira administrator.' }; }); await flush();
    expect(calls.sort()).toEqual(['ft_auditorGrantList_v1', 'ft_auditorMyAccess_v1', 'ft_getBriefing_v1', 'ft_getExceptionsView_v1', 'ft_getGovernanceDashboard_v1', 'ft_getVerificationPolicy_v1']);   // G20: the two self-hiding auditor sections load once each
    for (const id of ['ft-governance-dashboard-mount', 'ft-exceptions-mount', 'ft-briefing-mount', 'ft-verification-policy-mount']) { const t = document.getElementById(id)!.textContent; expect(t).toMatch(/Jira administrator permission is required/); expect(document.getElementById(id)!.querySelector('[role=alert]')).not.toBeNull(); }
    const host2 = document.createElement('div'); mountGovernanceSections(host2, async () => ({ ok: true, data: { nonsense: 1 } })); await flush(); expect(host2.textContent).toMatch(/answer was not understood/);
    const host3 = document.createElement('div'); mountGovernanceSections(host3, async () => { throw new Error('network'); }); await flush(); expect(host3.textContent).toMatch(/could not be loaded/);
    const reg = new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers))); const keys = SRC.flatMap((s) => [...s.matchAll(/'(ft_[A-Za-z]+_v\d+)'/g)].map((m) => m[1])); expect(new Set(keys).size).toBe(12);
    for (const k of new Set(keys)) expect(reg.has(k), k).toBe(true);
    for (const s of SRC) { expect(/setTimeout|setInterval|requestAnimationFrame/.test(s)).toBe(false); expect(/innerHTML|insertAdjacentHTML|outerHTML|eval\(|new Function|style="[^"]*"\s*\+/.test(s)).toBe(false); }
  });
  it('governance dashboard: the server tiles are rendered without the synthetic-fixture note, the provenance/retention/export sentences are shown, paging is not offered; a malformed answer renders nothing', async () => {
    const vm = buildDashboardViewModel(dashboard());
    const host = document.createElement('div'); document.body.appendChild(host);
    mountGovernanceSections(host, async (k) => k === 'ft_getGovernanceDashboard_v1' ? { ok: true, data: { viewModel: vm, provenance: { text: 'Evidence figures come from the stored evidence of this site.' }, retention: { text: 'Retention text.' }, exportAvailability: { text: 'The newest committed run can be exported in the enterprise pack format.' } } } : { ok: false, reason: 'n/a' }); await flush();
    const d = host.querySelector('#ft-governance-dashboard-mount')!; expect(d.querySelector('#ft-ent-dashboard')).not.toBeNull(); expect(d.textContent).not.toMatch(/Synthetic fixture/); expect(d.querySelectorAll('section[id^="ft-ent-tile-"]').length).toBe(8);
    expect(d.textContent).toMatch(/Paging is not available in this view|Showing/); expect(d.textContent).toMatch(/Evidence figures come from the stored evidence.*Retention text\..*exported in the enterprise pack format/s); expect(d.querySelector('[aria-live=polite]')).not.toBeNull();
    const bad = document.createElement('div'); mountGovernanceSections(bad, async (k) => k === 'ft_getGovernanceDashboard_v1' ? { ok: true, data: { nonsense: 1 } } : { ok: false, reason: 'n/a' }); await flush(); expect(bad.querySelector('#ft-governance-dashboard-mount')!.textContent).toMatch(/not understood/);
  });
  it('policy save: a refusal is shown in the server words and the button is usable again; success reloads the new version', async () => {
    let version: number | null = null; const sets: any[] = []; const host = document.createElement('div'); document.body.appendChild(host);
    mountGovernanceSections(host, async (k, p) => {
      if (k === 'ft_getVerificationPolicy_v1') return { ok: true, data: POLICY({ source: version === null ? 'DEFAULT' : 'CUSTOMER', version }) };
      if (k === 'ft_setVerificationPolicy_v1') { sets.push(p); return sets.length === 1 ? { ok: false, status: 'IDENTITY_PERSISTENCE_NOT_APPROVED', reason: 'A person must be recorded for this change.', nextStep: 'Enable identity recording first.' } : (version = 1, { ok: true, data: { status: 'APPLIED', version: 1 } }); }
      return { ok: false, reason: 'n/a' };
    }); await flush();
    const submit = () => { host.querySelector('#ft-verification-policy-mount form')!.dispatchEvent(new Event('submit', { cancelable: true })); return flush(); };
    await submit(); const st = () => host.querySelector('#ft-verification-policy-mount [data-ft-vp-status]')!.textContent; expect(st()).toMatch(/A person must be recorded for this change\. Enable identity recording first/);
    expect(host.querySelector<HTMLButtonElement>('#ft-verification-policy-mount button[type=submit]')!.disabled).toBe(false); expect(sets[0].expectedVersion).toBe(0);
    await submit(); expect(st()).toMatch(/Policy saved as version 1/); expect(host.querySelector('[data-ft-vp-source]')!.textContent).toMatch(/Your saved policy, version 1/);
  });
  it('briefing download: base64 zip is turned into a file download and the sha256 is reported; a refusal at download time is shown in words', async () => {
    const host = document.createElement('div'); document.body.appendChild(host); let deny = false;
    mountGovernanceSections(host, async (k) => k === 'ft_getBriefing_v1' ? { ok: true, data: BRF } : k === 'ft_downloadBriefing_v1' ? (deny ? { ok: true, data: { status: 'DENIED', text: 'Your current access does not include this briefing.' } } : { ok: true, data: { status: 'OK', filename: 'brf-admin-i000003.zip', zipBase64: btoa('PK'), sha256: 'c'.repeat(64), omittedForViewer: 1 } }) : { ok: false, reason: 'n/a' }); await flush();
    const dl = () => host.querySelector<HTMLButtonElement>('#ft-briefing-mount button')!; dl().click(); await flush();
    expect((URL as any).createObjectURL).toHaveBeenCalled(); expect(host.querySelector('[data-ft-brf-status]')!.textContent).toMatch(/Briefing downloaded \(brf-admin-i000003\.zip, SHA-256 cccccccccccccccc.*1 statement\(s\) were left out/);
    deny = true; (URL as any).createObjectURL.mockClear(); dl().click(); await flush(); expect((URL as any).createObjectURL).not.toHaveBeenCalled(); expect(host.querySelector('[data-ft-brf-status]')!.textContent).toMatch(/does not include this briefing/);
  });
});

describe('deletion receipt and signing key fingerprint', () => {
  it('the dashboard renders the receipt controls hidden with an aria-live status, the fingerprint text is grouped for out-of-band comparison, an unsigned receipt says so', () => {
    document.body.innerHTML = ''; document.body.appendChild(renderL0Dashboard(mapL0SnapshotResponse({})));
    expect((document.getElementById('ft-delete-receipt-btn') as HTMLElement).hidden).toBe(true); expect((document.getElementById('ft-delete-fingerprint') as HTMLElement).hidden).toBe(true); expect(document.getElementById('ft-delete-status')!.getAttribute('aria-live')).toBe('polite'); expect(document.getElementById('ft-erase-fingerprint')).not.toBeNull();
    const fp = '0123456789abcdef'.repeat(4); const t = receiptFingerprintText({ signature: { fingerprint: fp } });
    expect(t).toContain('01234567 89abcdef 01234567 89abcdef'); expect(t).toMatch(/Compare it out of band.*does not prove who made it/);
    for (const unsigned of [{}, null, { signature: { fingerprint: 'zz' } }, { signature: {} }]) expect(receiptFingerprintText(unsigned)).toMatch(/not signed/);
  });
  it('identity erasure: the completed answer shows the fingerprint of a signed receipt and the download still works', async () => {
    document.body.innerHTML = ''; document.body.appendChild(renderL0Dashboard(mapL0SnapshotResponse({}))); (URL as any).createObjectURL = vi.fn(() => 'blob:x'); (URL as any).revokeObjectURL = vi.fn();
    const fp = 'ab'.repeat(32); const receipt = { schema: 'ft.deletion-receipt.v1', operation: 'IDENTITY_ERASURE', signature: { fingerprint: fp } };
    wirePrivacyErasure(async (k) => k === 'ft_privacyEraseStatus_v1' ? { ok: true, data: { open: false } } : k === 'ft_privacyErasePreview_v1' ? { ok: true, data: { status: 'PREVIEW', confirmationToken: 'a'.repeat(32), counts: {}, populationComplete: true, confirmWord: 'ERASE', expiresInMinutes: 10 } } : { ok: true, data: { status: 'COMPLETED', outcome: 'VERIFIED', receipt } });
    const click = async (id: string) => { (document.getElementById(id) as HTMLElement).click(); await flush(); };
    await click('ft-erase-preview-btn'); (document.getElementById('ft-erase-confirm-input') as HTMLInputElement).value = 'ERASE'; await click('ft-erase-confirm-btn');
    expect(document.getElementById('ft-erase-fingerprint')!.textContent).toContain('abababab abababab abababab abababab'); expect((document.getElementById('ft-erase-fingerprint') as HTMLElement).hidden).toBe(false);
    await click('ft-erase-receipt-btn'); expect((URL as any).createObjectURL).toHaveBeenCalled();
  });
  it('LOADING, EMPTY, ERROR, PARTIAL, UNAUTHORISED and UNAVAILABLE are distinct (state attribute, lead word, role); an error never renders as an empty list; Try again retries', async () => {
    const host = document.createElement('div'); document.body.appendChild(host); let fail = true;
    mountGovernanceSections(host, async (k) => { if (k === 'ft_getExceptionsView_v1') { if (fail) throw new Error('network'); return { ok: true, data: { ...EXC, items: [], notShown: 0, coverage: { state: 'COMPLETE', unknownScopes: [], incomplete: false, text: 'ok' } } }; } if (k === 'ft_getBriefing_v1') return { ok: false, status: 'FORBIDDEN', reason: 'Jira administrator permission is required for this action.' }; return new Promise(() => undefined); });
    const st = (id: string) => host.querySelector(`#${id} [data-ft-state]`)!;
    expect(st('ft-verification-policy-mount').getAttribute('data-ft-state')).toBe('LOADING'); expect(st('ft-verification-policy-mount').getAttribute('role')).toBe('status'); expect(st('ft-verification-policy-mount').textContent).toMatch(/^Loading: /);
    await flush();
    expect(st('ft-exceptions-mount').getAttribute('data-ft-state')).toBe('ERROR'); expect(st('ft-exceptions-mount').getAttribute('role')).toBe('alert'); expect(host.querySelector('#ft-exceptions-mount li')).toBeNull(); expect(host.querySelector('#ft-exceptions-mount')!.textContent).not.toMatch(/No open exception/);
    expect(st('ft-briefing-mount').getAttribute('data-ft-state')).toBe('UNAUTHORISED_OR_REFUSED'); expect(st('ft-briefing-mount').textContent).toMatch(/^Not available to you: /); expect(host.querySelector('#ft-briefing-mount button')).toBeNull();
    fail = false; host.querySelector<HTMLButtonElement>('#ft-exceptions-mount button')!.click(); await flush();
    expect(host.querySelector('#ft-exceptions-mount [data-ft-exceptions]')!.getAttribute('data-ft-state')).toBe('EMPTY');
    expect(renderExceptionsView({ ...EXC }, { onRefresh: () => undefined })!.root.getAttribute('data-ft-state')).toBe('PARTIAL'); expect(renderExceptionsView({ available: false, text: 't' }, { onRefresh: () => undefined })!.root.getAttribute('data-ft-state')).toBe('UNAVAILABLE');
    expect(renderBriefing({ status: 'NOT_FOUND', text: 'x' }, { onDownload: () => undefined, onRefresh: () => undefined })!.root.getAttribute('data-ft-briefing')).toBe('NOT_FOUND');
  });
  it('dashboard paging: the next page replaces only that tile through the list resolver; a refusal leaves the tile as it was and says so in the live status; the page keys equal the wire contract', async () => {
    const vm = buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ rows: 12 }) } as never })); const tile = vm.tiles.find((t: any) => t.pager && t.pager.nextCursor)!; const calls: any[] = [];
    const host = document.createElement('div'); document.body.appendChild(host); let deny = false;
    mountGovernanceSections(host, async (k, p) => { if (k === 'ft_getGovernanceDashboard_v1') return { ok: true, data: { viewModel: vm } }; if (/^ft_listGovernance/.test(k)) { calls.push([k, p]); return deny ? { ok: false, status: 'LICENSE_REQUIRED', reason: 'A licence is required for this list.' } : { ok: true, data: { tiles: [{ ...tile, pager: { ...tile.pager, nextCursor: null } }] } }; } return { ok: false, reason: 'n/a' }; }); await flush();
    const next = () => host.querySelector<HTMLButtonElement>(`#ft-ent-tile-${tile.id} nav button`)!;
    deny = true; next().click(); await flush(); expect(host.querySelector('#ft-ent-live')!.textContent).toMatch(/licence is required/); expect(next()).not.toBeNull();
    deny = false; next().click(); await flush(); expect(calls.at(-1)).toEqual([expect.stringMatching(/^ft_listGovernance/), { cursor: tile.pager!.nextCursor }]); expect(host.querySelector(`#ft-ent-tile-${tile.id} nav button`)).toBeNull(); expect(host.querySelector('#ft-ent-live')!.textContent).toMatch(/Next page shown/);
    const src = SRC[3]; const map = Object.fromEntries([...src.matchAll(/(\w+): '(ft_listGovernance\w+_v1)'/g)].map((m) => [m[1], m[2]])); expect(map).toEqual(RESOLVER_OF_PAGE_KIND);
  });
});
