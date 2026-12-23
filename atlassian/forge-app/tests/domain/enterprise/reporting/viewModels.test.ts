/**
 * Lane 4 (D): governance dashboard VIEW MODELS. Pure functions from server DTOs to display models. Properties under test: no composite score, every metric
 * carries its evidence reference (or says why it has none) and its limitations, trends only over comparable snapshots, and the five display states
 * (loading, empty, partial, stale, denied) plus error. Written before the implementation (recorded red: the module did not exist).
 */
import { describe, it, expect } from 'vitest';
import { buildDashboardViewModel, TILE_IDS, type DashboardViewModel, type TileViewModel, type DashboardInput } from '../../../../src/domain/enterprise/reporting/viewModels';
import { ASOF, audit, campaigns, campaignRows, collection, dashboard, datasets, day, evRef, exceptions, exceptionRows, remediation, remediationRows, risks } from '../../../support/reporting/dashboardFixtures.mts';

const tile = (vm: DashboardViewModel, id: string): TileViewModel => vm.tiles.find(t => t.id === id) as TileViewModel;
const walkKeys = (v: unknown, out: Set<string> = new Set()): Set<string> => { if (Array.isArray(v)) v.forEach(x => walkKeys(x, out)); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); walkKeys(x, out); } return out; };
const allText = (vm: DashboardViewModel) => JSON.stringify(vm);

describe('structure and invariants', () => {
  const vm = buildDashboardViewModel(dashboard());
  it('has one tile per governance topic in a fixed order', () => {
    expect(vm.tiles.map(t => t.id)).toEqual([...TILE_IDS]);
    expect(TILE_IDS).toEqual(['DATASET_COVERAGE', 'RISKS', 'CAMPAIGNS', 'REVIEW_PROGRESS', 'EXCEPTIONS', 'REMEDIATION', 'COLLECTION_HEALTH', 'AUDIT_EVIDENCE']);
    expect(vm.asOfUtc).toBe(ASOF);
  });
  it('has NO composite score: no field is named score, grade, rating, composite, overall or total score, and the banner says so in words', () => {
    const keys = [...walkKeys(vm)];
    for (const k of keys) expect(k, k).not.toMatch(/score|grade|rating|composite|overall|index|health(?!y)/i);
    expect(vm.banner).toMatch(/no combined rating/i);
  });
  it.each(Object.keys(dashboard()).filter(k => !['asOfUtc', 'access'].includes(k)))('every metric of every tile carries an evidence reference or says why there is none, and at least one limitation (%s present)', () => {
    for (const t of vm.tiles) for (const m of t.metrics) {
      expect(m.evidence.length > 0 || (m.evidenceUnavailable !== null && m.evidenceUnavailable.length > 5), `${t.id}/${m.id}`).toBe(true);
      expect(m.limitations.length, `${t.id}/${m.id}`).toBeGreaterThan(0);
    }
  });
  it('every tile states its status in words and a symbol, never by colour alone, and has limitations', () => {
    for (const t of vm.tiles) { expect(t.statusLabel.length, t.id).toBeGreaterThan(2); expect(t.statusSymbol.length, t.id).toBeGreaterThan(0); expect(t.limitations.length, t.id).toBeGreaterThan(0); }
  });
  it('is a pure function: the same input gives the same output and the input is not modified', () => {
    const input = dashboard(); const snap = JSON.stringify(input);
    expect(JSON.stringify(buildDashboardViewModel(input))).toBe(JSON.stringify(buildDashboardViewModel(input)));
    expect(JSON.stringify(input)).toBe(snap);
  });
});

describe('states: loading, empty, partial, stale, denied, error', () => {
  it('LOADING sections show a loading tile with no numbers', () => {
    const vm = buildDashboardViewModel(dashboard({ risks: { status: 'LOADING' }, audit: { status: 'LOADING' } }));
    for (const id of ['RISKS', 'AUDIT_EVIDENCE']) { const t = tile(vm, id); expect(t.state).toBe('LOADING'); expect(t.metrics).toEqual([]); expect(t.table).toBeNull(); expect(t.statusLabel).toMatch(/loading/i); }
  });
  it('DENIED access hides every value: all tiles are denied, carry no metrics or rows and do not echo the reason details', () => {
    const vm = buildDashboardViewModel(dashboard({ access: { allow: false, reason: 'NOT_ADMINISTRATOR' } }));
    for (const t of vm.tiles) { expect(t.state).toBe('DENIED'); expect(t.metrics).toEqual([]); expect(t.table).toBeNull(); expect(t.pager).toBeNull(); expect(t.statusLabel).toMatch(/not permitted/i); }
    expect(allText(vm)).not.toContain('snap1');
    const sec = buildDashboardViewModel(dashboard({ campaigns: { status: 'DENIED', reason: 'ROLE_NOT_ASSIGNED' } }));
    expect(tile(sec, 'CAMPAIGNS').state).toBe('DENIED'); expect(tile(sec, 'REVIEW_PROGRESS').state).toBe('DENIED'); expect(tile(sec, 'RISKS').state).not.toBe('DENIED');
  });
  it('ERROR sections say they could not be loaded and show only a sanitised code', () => {
    const vm = buildDashboardViewModel(dashboard({ exceptions: { status: 'ERROR', code: 'KVS_READ_FAILED' }, remediation: { status: 'ERROR', code: 'bad code <script>' } }));
    expect(tile(vm, 'EXCEPTIONS')).toMatchObject({ state: 'ERROR', metrics: [] }); expect(tile(vm, 'EXCEPTIONS').summary).toContain('KVS_READ_FAILED');
    expect(tile(vm, 'REMEDIATION').summary).not.toContain('<script>'); expect(tile(vm, 'REMEDIATION').summary).toContain('UNKNOWN');
  });
  it('EMPTY: no datasets, no snapshots, no campaigns, no exceptions, no remediation, schedule off, no audit history each say so instead of showing zeros as good news', () => {
    const vm = buildDashboardViewModel(dashboard({
      datasets: { status: 'OK', data: [] }, risks: { status: 'OK', data: risks({ snapshots: [], rows: 0 }) }, campaigns: { status: 'OK', data: campaigns({ rows: [], total: 0, active: 0, overdue: 0 }) },
      exceptions: { status: 'OK', data: exceptions([]) }, remediation: { status: 'OK', data: remediation([]) }, collection: { status: 'OK', data: collection({ scheduleEnabled: false, lastSuccessAtUtc: null, recentRuns: [], evidence: null }) },
      audit: { status: 'OK', data: audit({ available: false, oldestEventAtUtc: null, newestEventAtUtc: null, totalEvents: 0 }) },
    }));
    for (const t of vm.tiles) { expect(t.state, t.id).toBe('EMPTY'); expect(t.statusKind, t.id).not.toBe('ok'); expect(t.summary, t.id).toMatch(/no |not /i); }
    expect(tile(vm, 'COLLECTION_HEALTH').summary).toMatch(/not enabled/i);
  });
  it('PARTIAL: incomplete dataset coverage is partial and names the dataset; a count of zero risks on incomplete coverage is never phrased as no risk', () => {
    const states = { projects: 'PARTIAL', permissionSchemes: 'UNKNOWN' } as const;
    const e = evRef({ n: 5, states });
    const vm = buildDashboardViewModel(dashboard({ datasets: { status: 'OK', data: datasets({ states }) }, risks: { status: 'OK', data: risks({ snapshots: [e], open: [0], rows: 0 }) } }));
    const d = tile(vm, 'DATASET_COVERAGE'); expect(d.state).toBe('PARTIAL'); expect(d.statusKind).toBe('attention');
    expect(d.table!.rows.filter(r => /partly|not established/i.test(r.statusLabel ?? '')).map(r => r.id).sort()).toEqual(['permissionSchemes', 'projects']);
    const r = tile(vm, 'RISKS'); expect(r.state).toBe('PARTIAL');
    expect(r.summary).toMatch(/parts that were read/i); expect(r.summary).not.toMatch(/no risks?\b(?! were found in the parts)/i);
    expect(r.notice).toMatch(/not complete/i);
  });
  it('LEGACY evidence is partial with the legacy statement and is not presented as complete', () => {
    const vm = buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ snapshots: [evRef({ legacy: true, n: 3 })], open: [2] }) } }));
    const r = tile(vm, 'RISKS'); expect(r.state).toBe('PARTIAL'); expect(allText({ ...vm, tiles: [r] } as any)).toMatch(/legacy/i);
  });
  it('STALE: evidence older than its freshness window is stale; a future or missing timestamp is unknown, not fresh', () => {
    const stale = buildDashboardViewModel(dashboard({ datasets: { status: 'OK', data: datasets({ ageDays: 30, maxAgeDays: 7 }) } }));
    expect(tile(stale, 'DATASET_COVERAGE')).toMatchObject({ state: 'STALE', statusKind: 'attention' });
    expect(tile(stale, 'DATASET_COVERAGE').table!.rows.every(r => /out of date/i.test(r.cells.join(' ')))).toBe(true);
    const odd = datasets(); odd[0] = { ...odd[0], collectedAtUtc: day(5) }; odd[1] = { ...odd[1], collectedAtUtc: null }; odd[2] = { ...odd[2], collectedAtUtc: 'not a date' };
    const t = tile(buildDashboardViewModel(dashboard({ datasets: { status: 'OK', data: odd } })), 'DATASET_COVERAGE');
    expect(t.table!.rows.slice(0, 3).every(r => /age unknown/i.test(r.cells.join(' ')))).toBe(true); expect(t.state).not.toBe('READY');
    const old = buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ staleAfterDays: 3, snapshots: [evRef({ n: 1, at: day(-10) })], open: [1] }) } }));
    expect(tile(old, 'RISKS').state).toBe('STALE');
  });
  it('READY only when coverage is complete and evidence is current', () => {
    const t = tile(buildDashboardViewModel(dashboard()), 'DATASET_COVERAGE');
    expect(t.state).toBe('READY'); expect(t.table!.rows).toHaveLength(5);
    expect(t.metrics.find(m => m.id === 'complete')!.value).toBe('5 of 5');
  });
  it('a dataset the response does not mention is shown as not collected (not established), never as complete', () => {
    const t = tile(buildDashboardViewModel(dashboard({ datasets: { status: 'OK', data: datasets({ skip: ['projectRoles'] }) } })), 'DATASET_COVERAGE');
    const row = t.table!.rows.find(r => r.id === 'projectRoles')!; expect(row.statusLabel).toMatch(/not established/i); expect(t.state).toBe('PARTIAL');
  });
});

describe('risks: open, persistent, distribution, trend over comparable snapshots only', () => {
  it('reports open, persistent, not-verifiable and the severity distribution of the latest snapshot with its evidence reference', () => {
    const t = tile(buildDashboardViewModel(dashboard()), 'RISKS');
    expect(t.metrics.find(m => m.id === 'open')!.value).toBe('6'); expect(t.metrics.find(m => m.id === 'persistent')!.value).toBe('5');
    expect(t.metrics.find(m => m.id === 'distribution')!.value).toMatch(/High 1.*Medium 2.*Low 1.*Informational 1/);
    expect(t.metrics.find(m => m.id === 'open')!.evidence[0]).toMatchObject({ evidenceId: 'snap3' });
    expect(t.table!.rows[0].cells[0]).toBe('High');
  });
  it('trend: comparable pairs show the change in words; a pair that is not comparable is shown as not comparable with the reason and never as a trend', () => {
    const snaps = [evRef({ n: 1, at: day(-21) }), evRef({ n: 2, at: day(-14) }), evRef({ n: 3, at: day(-7), states: { projects: 'PARTIAL' } }), evRef({ n: 4, at: day(-1) })];
    const t = tile(buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ snapshots: snaps, open: [3, 5, 1, 2] }) } })), 'RISKS');
    const rows = t.trend!.rows;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ comparable: true }); expect(rows[0].change).toBe('2 more open'); 
    expect(rows[1]).toMatchObject({ comparable: false, change: 'Not compared' }); expect(rows[1].detail).toMatch(/coverage is not sufficient/i);
    expect(rows[2]).toMatchObject({ comparable: false });
    expect(t.metrics.find(m => m.id === 'trend')!.value).toBe('1 comparable comparison of 3');
    expect(allText({ ...buildDashboardViewModel(dashboard()), tiles: [t] } as any)).not.toMatch(/improv|worsen|trend (up|down)/i);
  });
  it('a pair collected in different contexts (admin versus scheduled) is not comparable even when both are complete', () => {
    const snaps = [evRef({ n: 1, at: day(-3), context: 'ADMIN_INITIATED' }), evRef({ n: 2, at: day(-1), context: 'SCHEDULED_APP' })];
    const t = tile(buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ snapshots: snaps, open: [2, 1] }) } })), 'RISKS');
    expect(t.trend!.rows[0]).toMatchObject({ comparable: false }); expect(t.trend!.rows[0].detail).toMatch(/different collection context/i);
  });
  it('shows account of a truncated risk list as a page with a pager, not as the full list', () => {
    const t = tile(buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ rows: 20 }) } })), 'RISKS');
    expect(t.pager).toMatchObject({ kind: 'RISKS', nextCursor: 'cursor-x', total: 20 }); expect(t.limitations.join(' ')).toMatch(/first page|page/i);
  });
  it('status labels never say a risk is gone without qualification', () => {
    const t = tile(buildDashboardViewModel(dashboard()), 'RISKS');
    const labels = t.table!.rows.map(r => r.statusLabel);
    expect(labels).toContain('Open'); expect(labels).toContain('Acceptance expired: open again');
    expect(labels.some(l => /^Resolved \(checked against evidence/.test(l ?? ''))).toBe(true);
  });
});

describe('campaigns, review progress, exceptions, remediation, collection, audit', () => {
  it('campaigns: active and overdue from the server totals; an overdue active campaign is flagged in words', () => {
    const t = tile(buildDashboardViewModel(dashboard()), 'CAMPAIGNS');
    expect(t.metrics.find(m => m.id === 'active')!.value).toBe('2'); expect(t.metrics.find(m => m.id === 'overdue')!.value).toBe('1');
    const row = t.table!.rows.find(r => r.id === 'cmp_a')!; expect(row.statusLabel).toMatch(/overdue/i); expect(t.table!.rows.find(r => r.id === 'cmp_c')!.statusLabel).toMatch(/completed/i);
  });
  it('campaigns: with a truncated page and no server totals the counts are partial and say they cover this page only', () => {
    const t = tile(buildDashboardViewModel(dashboard({ campaigns: { status: 'OK', data: campaigns({ more: true, total: 80, active: null, overdue: null }) } })), 'CAMPAIGNS');
    expect(t.state).toBe('PARTIAL'); expect(t.metrics.find(m => m.id === 'overdue')!.detail).toMatch(/this page only/i); expect(t.pager).toMatchObject({ nextCursor: 'cursor-c', total: 80, shown: 3 });
  });
  it('review progress: counts of items decided and approved, no percentage; partial when more campaigns exist than shown', () => {
    const t = tile(buildDashboardViewModel(dashboard()), 'REVIEW_PROGRESS');
    expect(t.metrics.find(m => m.id === 'decided')!.value).toBe('16 of 27'); expect(t.metrics.find(m => m.id === 'approved')!.value).toBe('12 of 27');
    expect(allText({ ...buildDashboardViewModel(dashboard()), tiles: [t] } as any)).not.toMatch(/%|percent/i);
    const p = tile(buildDashboardViewModel(dashboard({ campaigns: { status: 'OK', data: campaigns({ more: true, total: 40 }) } })), 'REVIEW_PROGRESS');
    expect(p.state).toBe('PARTIAL'); expect(p.limitations.join(' ')).toMatch(/campaigns on this page only/i);
  });
  it('exceptions: expiry is computed against the as-of time; an expired acceptance is shown as open again even if the DTO called it active', () => {
    const t = tile(buildDashboardViewModel(dashboard()), 'EXCEPTIONS');
    expect(t.metrics.find(m => m.id === 'expired')!.value).toBe('1'); expect(t.metrics.find(m => m.id === 'expiring')!.value).toBe('1'); expect(t.metrics.find(m => m.id === 'active')!.value).toBe('2');
    expect(t.table!.rows.find(r => r.id === 'exc_1')!.statusLabel).toMatch(/expired: risk is open again/i);
    expect(t.table!.rows.find(r => r.id === 'exc_2')!.statusLabel).toMatch(/expires in 5 days/i);
    const edge = exceptionRows(); edge[1] = { ...edge[1], expiresAtUtc: ASOF };
    expect(tile(buildDashboardViewModel(dashboard({ exceptions: { status: 'OK', data: exceptions(edge) } })), 'EXCEPTIONS').table!.rows.find(r => r.id === 'exc_2')!.statusLabel).toMatch(/expired/i);
  });
  it('remediation: a result is shown as resolved only with sufficient, current evidence; otherwise it is shown as not verifiable, whatever the DTO says', () => {
    const t = tile(buildDashboardViewModel(dashboard()), 'REMEDIATION');
    const label = (id: string) => t.table!.rows.find(r => r.id === id)!.statusLabel as string;
    expect(label('rem_1')).toMatch(/planned/i);
    expect(label('rem_2')).toMatch(/^Resolved \(checked against snapshot snap\d+; coverage limits apply\)/);
    expect(label('rem_3')).toMatch(/cannot be verified/i); expect(label('rem_3')).not.toMatch(/^resolved/i);
    expect(label('rem_4')).toMatch(/not visible to the app \(not resolved\)/i);
    expect(label('rem_5')).toMatch(/still present/i);
    expect(t.metrics.find(m => m.id === 'checked_resolved')!.value).toBe('1'); expect(t.metrics.find(m => m.id === 'not_verifiable')!.value).toBe('1');
    // S1b: a recorded VERIFIED result is qualified at read time where its original verification basis cannot be established (never rewritten, never shown as independent assurance)
    const hist = remediationRows(); hist[1] = { ...hist[1], verification: { state: 'RESOLVED_VERIFIED', evidence: evRef({ n: 8, at: day(-1) }) } };   // single-value (legacy) evidence
    const histT = tile(buildDashboardViewModel(dashboard({ remediation: { status: 'OK', data: remediation(hist) } })), 'REMEDIATION');
    expect(histT.table!.rows.find(r => r.id === 'rem_2')!.statusLabel as string).toMatch(/original verification basis could not be established/i);
    expect(histT.metrics.find(m => m.id === 'checked_resolved')!.value).toBe('0');
    const adm = remediationRows(); adm[1] = { ...adm[1], verification: { state: 'RESOLVED_VERIFIED', evidence: evRef({ n: 9, at: day(-1), hashKind: 'CONTENT_HASH' }) } };   // administrator-run, part not attested
    const admT = tile(buildDashboardViewModel(dashboard({ remediation: { status: 'OK', data: remediation(adm) } })), 'REMEDIATION');
    expect(admT.table!.rows.find(r => r.id === 'rem_2')!.statusLabel as string).toMatch(/not independent assurance/i);
    expect(admT.metrics.find(m => m.id === 'checked_resolved')!.value).toBe('0');
    const stale = remediationRows(); stale[1] = { ...stale[1], verification: { state: 'RESOLVED_VERIFIED', evidence: evRef({ n: 7, at: day(-90) }) } };
    expect((tile(buildDashboardViewModel(dashboard({ remediation: { status: 'OK', data: remediation(stale) } })), 'REMEDIATION').table!.rows.find(r => r.id === 'rem_2')!.statusLabel as string)).toMatch(/cannot be verified.*too old/i);
  });
  it('collection health: last success, failures since, staleness against the expected interval, and a disabled schedule', () => {
    const ok = tile(buildDashboardViewModel(dashboard()), 'COLLECTION_HEALTH'); expect(ok.state).toBe('READY'); expect(ok.metrics.find(m => m.id === 'lastSuccess')!.evidence[0].evidenceId).toBe('snap1');
    const failing = tile(buildDashboardViewModel(dashboard({ collection: { status: 'OK', data: collection({ consecutiveFailures: 3, lastFailureAtUtc: day(0, -2), lastFailureCode: 'RATE_LIMITED' }) } })), 'COLLECTION_HEALTH');
    expect(failing.statusKind).toBe('attention'); expect(failing.summary).toMatch(/3 consecutive failures/); expect(failing.summary).toContain('RATE_LIMITED');
    const stale = tile(buildDashboardViewModel(dashboard({ collection: { status: 'OK', data: collection({ lastSuccessAtUtc: day(-9) }) } })), 'COLLECTION_HEALTH'); expect(stale.state).toBe('STALE'); expect(stale.statusLabel).toMatch(/overdue|out of date/i);
    const never = tile(buildDashboardViewModel(dashboard({ collection: { status: 'OK', data: collection({ lastSuccessAtUtc: null, evidence: null }) } })), 'COLLECTION_HEALTH'); expect(never.summary).toMatch(/no successful scheduled collection/i);
    expect(never.metrics.every(m => m.evidence.length > 0 || m.evidenceUnavailable)).toBe(true);
  });
  it('audit evidence: availability, period, event count, chain links (links only), export availability; each says what it does not show', () => {
    const t = tile(buildDashboardViewModel(dashboard()), 'AUDIT_EVIDENCE');
    expect(t.metrics.find(m => m.id === 'period')!.value).toMatch(/2026/); expect(t.metrics.find(m => m.id === 'events')!.value).toBe('1,234');
    expect(t.metrics.find(m => m.id === 'chain')!.value).toMatch(/links only/i);
    const failed = tile(buildDashboardViewModel(dashboard({ audit: { status: 'OK', data: audit({ chainLinksVerified: false }) } })), 'AUDIT_EVIDENCE'); expect(failed.statusKind).toBe('attention'); expect(failed.metrics.find(m => m.id === 'chain')!.value).toMatch(/failed/i);
    const unknown = tile(buildDashboardViewModel(dashboard({ audit: { status: 'OK', data: audit({ chainLinksVerified: null }) } })), 'AUDIT_EVIDENCE'); expect(unknown.metrics.find(m => m.id === 'chain')!.value).toMatch(/not verified/i);
  });
  it('malformed DTO values never throw and never render as good news', () => {
    const bad: any = dashboard({ campaigns: { status: 'OK', data: { page: { items: [{ campaignId: 'x' }], nextCursor: null, total: 1, truncated: false }, activeTotal: -4, overdueTotal: 'many' } as any }, audit: { status: 'OK', data: { available: true } as any } });
    expect(() => buildDashboardViewModel(bad)).not.toThrow();
    const vm = buildDashboardViewModel(bad); expect(tile(vm, 'CAMPAIGNS').state).not.toBe('READY'); expect(tile(vm, 'AUDIT_EVIDENCE').state).not.toBe('READY');
    expect(() => buildDashboardViewModel({} as any)).not.toThrow(); expect(buildDashboardViewModel({} as any).tiles.every(t => t.state === 'ERROR' || t.state === 'DENIED')).toBe(true);
  });
});
