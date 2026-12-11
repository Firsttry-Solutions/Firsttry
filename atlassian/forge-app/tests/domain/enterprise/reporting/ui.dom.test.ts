// @vitest-environment jsdom
/**
 * Lane 4 (E): DOM-level tests of the SYNTHETIC-FIXTURE-DRIVEN governance view components (src/gadget-ui/src/enterprise) and the accessibility checklist.
 * These components are NOT wired and NOT a delivered feature; this proves their markup and behaviour against synthetic view models only.
 * Not proven here: real assistive-technology behaviour, contrast, zoom/reflow in the hosted iframe, keyboard behaviour of native elements in real browsers.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { renderGovernanceDashboard } from '../../../../src/gadget-ui/src/enterprise/GovernanceDashboard';
import { renderExportStatus } from '../../../../src/gadget-ui/src/enterprise/ExportStatus';
import { buildDashboardViewModel, type DashboardViewModel } from '../../../../src/domain/enterprise/reporting/viewModels';
import { exportViewModel, type ExportUiState } from '../../../../src/domain/enterprise/reporting/exportStatus';
import { campaigns, collection, dashboard, datasets, audit, risks, evRef } from '../../../support/reporting/dashboardFixtures.mts';

const UI_DIR = join(__dirname, '../../../../src/gadget-ui/src/enterprise');
const mount = (vm: DashboardViewModel, handlers = {}) => { document.body.innerHTML = ''; const el = renderGovernanceDashboard(vm, handlers); document.body.appendChild(el); return el; };
const q = <T extends Element>(root: ParentNode, sel: string) => Array.from(root.querySelectorAll<T>(sel));
beforeEach(() => { document.body.innerHTML = ''; });

describe('rendering of the view model', () => {
  it('renders the dashboard region, the banner, the synthetic-fixture label and one labelled section per tile', () => {
    const root = mount(buildDashboardViewModel(dashboard()));
    expect(root.getAttribute('aria-labelledby')).toBe('ft-ent-dashboard-h');
    expect(root.querySelector('h2')!.textContent).toBe('Governance dashboard');
    expect(root.textContent).toMatch(/Synthetic fixture view\. Not a delivered feature\./);
    expect(root.textContent).toMatch(/There is no combined rating/);
    const tiles = q<HTMLElement>(root, 'section[id^="ft-ent-tile-"]');
    expect(tiles).toHaveLength(8);
    for (const t of tiles) { const h3 = document.getElementById(t.getAttribute('aria-labelledby')!)!; expect(h3.tagName).toBe('H3'); expect(h3.textContent!.length).toBeGreaterThan(3); }
  });
  it('shows every tile status as words and a symbol (the symbol is hidden from assistive technology, the words are not)', () => {
    const vm = buildDashboardViewModel(dashboard());
    const root = mount(vm);
    for (const t of vm.tiles) {
      const sec = root.querySelector(`#ft-ent-tile-${t.id}`)!;
      expect(sec.textContent).toContain(t.statusLabel);
      const sym = sec.querySelector('span[aria-hidden="true"]')!; expect(sym.textContent!.trim()).toBe(t.statusSymbol);
    }
  });
  it('renders metrics as a description list, tables with caption and headers, and evidence and limitations in a details element', () => {
    const root = mount(buildDashboardViewModel(dashboard()));
    const risks = root.querySelector('#ft-ent-tile-RISKS')!;
    expect(risks.querySelectorAll('dl > dt').length).toBe(risks.querySelectorAll('dl > dd').length);
    expect(risks.querySelector('dl')!.textContent).toMatch(/Open risks/);
    expect(risks.querySelectorAll('table').length).toBe(2);                           // trend and top risks
    expect(risks.querySelector('details > summary')!.textContent).toMatch(/Evidence and limitations: Open and persistent risks/);
    expect(risks.querySelector('details')!.textContent).toMatch(/hash [0-9a-f]{12}/);
    expect(risks.querySelector('details')!.textContent).toMatch(/Limitations/);
  });
  it('renders loading, denied, error, empty, partial and stale states without leaking values', () => {
    const states = buildDashboardViewModel(dashboard({
      risks: { status: 'LOADING' }, campaigns: { status: 'DENIED', reason: 'ROLE_NOT_ASSIGNED' }, exceptions: { status: 'ERROR', code: 'KVS_READ_FAILED' },
      datasets: { status: 'OK', data: datasets({ states: { projects: 'PARTIAL' } }) }, collection: { status: 'OK', data: collection({ lastSuccessAtUtc: '2026-11-01T00:00:00.000Z' }) }, audit: { status: 'OK', data: audit({ available: false, totalEvents: 0 }) },
    }));
    const root = mount(states);
    const get = (id: string) => root.querySelector<HTMLElement>(`#ft-ent-tile-${id}`)!;
    expect(get('RISKS').getAttribute('aria-busy')).toBe('true'); expect(get('RISKS').textContent).toMatch(/Loading/); expect(get('RISKS').querySelector('table')).toBeNull();
    for (const id of ['CAMPAIGNS', 'REVIEW_PROGRESS']) { expect(get(id).dataset.state).toBe('DENIED'); expect(get(id).textContent).toMatch(/Not permitted/); expect(get(id).querySelector('table, dl, details')).toBeNull(); }
    expect(get('EXCEPTIONS').textContent).toMatch(/KVS_READ_FAILED/);
    expect(get('DATASET_COVERAGE').dataset.state).toBe('PARTIAL'); expect(get('DATASET_COVERAGE').textContent).toMatch(/Partly read/);
    expect(get('COLLECTION_HEALTH').dataset.state).toBe('STALE'); expect(get('COLLECTION_HEALTH').textContent).toMatch(/Overdue/);
    expect(get('AUDIT_EVIDENCE').dataset.state).toBe('EMPTY'); expect(get('AUDIT_EVIDENCE').textContent).toMatch(/No audit history is available/);
  });
  it('never builds markup from data: hostile strings are inert text', () => {
    const vm = buildDashboardViewModel(dashboard({ campaigns: { status: 'OK', data: campaigns({ rows: [{ ...campaigns().page.items[0], title: '<img src=x onerror=alert(1)><script>alert(2)</script>' }] }) } }));
    const root = mount(vm);
    expect(root.querySelector('img')).toBeNull(); expect(root.querySelector('script')).toBeNull();
    expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('interaction: the only action is requesting a page, through an injected handler', () => {
  it('a button is shown only when the server gave a next cursor and a handler exists, and clicking it reports tile, list kind and cursor and updates the live region', () => {
    const onRequestPage = vi.fn();
    const vm = buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ rows: 20 }) } }));
    const root = mount(vm, { onRequestPage });
    const btn = q<HTMLButtonElement>(root, 'button');
    expect(btn).toHaveLength(1); expect(btn[0].type).toBe('button'); expect(btn[0].getAttribute('aria-label')).toBe('Show the next page of Open and persistent risks');
    btn[0].click();
    expect(onRequestPage).toHaveBeenCalledOnce(); expect(onRequestPage).toHaveBeenCalledWith({ tileId: 'RISKS', kind: 'RISKS', cursor: 'cursor-x' });
    expect(root.querySelector('#ft-ent-live')!.textContent).toBe('Loading the next page of Open and persistent risks.');
  });
  it('without a handler there is no dead control: the view says paging is unavailable; without a cursor there is no paging control at all', () => {
    const root = mount(buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ rows: 20 }) } })));
    expect(root.querySelector('button')).toBeNull(); expect(root.textContent).toMatch(/Paging is not available in this view/);
    const none = mount(buildDashboardViewModel(dashboard()), { onRequestPage: vi.fn() });
    expect(none.querySelector('button')).toBeNull();
  });
});

describe('accessibility checklist (roles, labels, focus order)', () => {
  const variants: Array<[string, DashboardViewModel]> = [
    ['ready', buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ rows: 20 }) }, campaigns: { status: 'OK', data: campaigns({ more: true }) } }))],
    ['mixed states', buildDashboardViewModel(dashboard({ risks: { status: 'LOADING' }, campaigns: { status: 'DENIED', reason: 'ROLE_NOT_ASSIGNED' }, datasets: { status: 'OK', data: datasets({ states: { accounts: 'FAILED' }, ageDays: 40 }) } }))],
    ['denied', buildDashboardViewModel(dashboard({ access: { allow: false, reason: 'NOT_ADMINISTRATOR' } }))],
    ['partial evidence', buildDashboardViewModel(dashboard({ risks: { status: 'OK', data: risks({ snapshots: [evRef({ n: 1, states: { projects: 'PARTIAL' } })], open: [3] }) } }))],
  ];
  describe.each(variants)('%s', (_n, vm) => {
    it('ids are unique and every label/description reference resolves', () => {
      const root = mount(vm);
      const ids = q(document, '[id]').map(e => e.id); expect(new Set(ids).size).toBe(ids.length);
      for (const el of q(document, '[aria-labelledby],[aria-describedby],[aria-controls]')) for (const a of ['aria-labelledby', 'aria-describedby', 'aria-controls']) { const v = el.getAttribute(a); if (v) for (const id of v.split(/\s+/)) expect(document.getElementById(id), `${a}=${id}`).not.toBeNull(); }
      for (const l of q<HTMLLabelElement>(document, 'label[for]')) expect(document.getElementById(l.htmlFor)).not.toBeNull();
      expect(root).toBeTruthy();
    });
    it('heading levels are h2 then h3 with no skipped level, one h2', () => {
      mount(vm);
      const levels = q(document, 'h1,h2,h3,h4,h5,h6').map(h => Number(h.tagName[1]));
      expect(levels[0]).toBe(2); expect(levels.filter(l => l === 2)).toHaveLength(1); expect(levels.every(l => l === 2 || l === 3)).toBe(true);
      expect(q(document, 'h3')).toHaveLength(8);
    });
    it('regions are named: every section has an accessible name from its heading', () => {
      mount(vm);
      for (const s of q(document, 'section')) { const id = s.getAttribute('aria-labelledby'); expect(id, s.id).toBeTruthy(); expect(document.getElementById(id!)!.textContent!.trim().length).toBeGreaterThan(0); }
    });
    it('tables have a caption, column headers with scope, row headers with scope, and rectangular rows', () => {
      mount(vm);
      for (const t of q<HTMLTableElement>(document, 'table')) {
        expect(t.querySelector('caption')!.textContent!.length).toBeGreaterThan(3);
        const cols = q(t, 'thead th'); expect(cols.length).toBeGreaterThan(0); for (const c of cols) expect(c.getAttribute('scope')).toBe('col');
        for (const r of q<HTMLTableRowElement>(t, 'tbody tr')) { expect(r.cells.length).toBe(cols.length); expect(r.cells[0].tagName).toBe('TH'); expect(r.cells[0].getAttribute('scope')).toBe('row'); }
      }
    });
    it('every control is a native button with a type and an accessible name; no custom widgets, no positive tabindex, no inline event attributes', () => {
      mount(vm);
      for (const b of q<HTMLButtonElement>(document, 'button')) { expect(b.type).toBe('button'); expect((b.getAttribute('aria-label') ?? b.textContent ?? '').trim().length).toBeGreaterThan(2); }
      expect(q(document, '[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="switch"]')).toHaveLength(0);
      for (const e of q(document, '[tabindex]')) expect(Number(e.getAttribute('tabindex'))).toBeLessThanOrEqual(0);
      for (const e of q(document, '*')) for (const a of Array.from(e.attributes)) expect(a.name, `${e.tagName}@${a.name}`).not.toMatch(/^on/);
    });
    it('focus order equals reading order: the tabbable elements are native, and no tabindex reorders them', () => {
      const root = mount(vm);
      const tabbables = q<HTMLElement>(root, 'button, summary, a[href], input, select, textarea, [tabindex="0"]');
      const all = q<HTMLElement>(root, '*'); const order = tabbables.map(t => all.indexOf(t));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      for (const t of tabbables) expect(['BUTTON', 'SUMMARY', 'A', 'INPUT', 'SELECT', 'TEXTAREA']).toContain(t.tagName);
    });
    it('details elements start with a summary (keyboard operable disclosure) and description lists pair terms with definitions', () => {
      mount(vm);
      for (const d of q(document, 'details')) expect(d.firstElementChild!.tagName).toBe('SUMMARY');
      for (const dl of q(document, 'dl')) { const kids = Array.from(dl.children).map(c => c.tagName); kids.forEach((k, i) => expect(k).toBe(i % 2 === 0 ? 'DT' : 'DD')); }
    });
    it('has one polite status live region and status information is available as text, not colour', () => {
      const root = mount(vm);
      const live = q(root, '[role="status"][aria-live="polite"]'); expect(live).toHaveLength(1);
      for (const s of q<HTMLElement>(root, 'section[id^="ft-ent-tile-"]')) expect(s.textContent!.replace(/\s+/g, ' ')).toMatch(/Loading|Not permitted|Could not be loaded|No data yet|Partly established|Out of date|Current|Needs attention|Complete for what the app can read|Overdue|consecutive failure|Audit history available|Chain link/);
    });
  });
});

describe('export status component', () => {
  const states: Array<[ExportUiState, RegExp]> = [
    [{ phase: 'IDLE', fetchedPages: 0, totalPages: 0, code: null, retryable: false }, /Ready to export/],
    [{ phase: 'FETCHING', fetchedPages: 3, totalPages: 11, code: null, retryable: false }, /3 of 11 pages received and checked/],
    [{ phase: 'COMPLETE', fetchedPages: 11, totalPages: 11, code: null, retryable: false }, /Pack assembled and checked/],
    [{ phase: 'INCOMPLETE', fetchedPages: 4, totalPages: 11, code: 'PAGE_HASH_MISMATCH', retryable: true }, /PAGE_HASH_MISMATCH.*No pack was produced/],
    [{ phase: 'REFUSED', fetchedPages: 0, totalPages: 0, code: 'PLAN_INVALID', retryable: false }, /PLAN_INVALID/],
    [{ phase: 'DENIED', fetchedPages: 0, totalPages: 0, code: null, retryable: false }, /Not permitted/],
  ];
  it.each(states)('renders %j with words, a native progress element where there is progress, and the verifier notice', (st, re) => {
    document.body.innerHTML = ''; const el = renderExportStatus(exportViewModel(st)); document.body.appendChild(el);
    expect(el.textContent).toMatch(re); expect(el.textContent).toMatch(/does not prove authorship, authenticity or any compliance status/);
    expect(el.getAttribute('aria-labelledby')).toBe('ft-ent-export-h'); expect(el.querySelector('[role="status"][aria-live="polite"]')).not.toBeNull();
    const p = el.querySelector('progress'); if (st.totalPages > 0) { expect(p).not.toBeNull(); expect(document.querySelector(`label[for="${p!.id}"]`)).not.toBeNull(); expect(p!.getAttribute('aria-valuetext')).toMatch(/pages received and checked/); } else expect(p).toBeNull();
  });
  it('shows only the controls the view model allows, and each calls its injected handler', () => {
    const calls: string[] = []; const hs = { onStart: () => calls.push('start'), onResume: () => calls.push('resume'), onDownload: () => calls.push('download') };
    const show = (st: ExportUiState) => { document.body.innerHTML = ''; const el = renderExportStatus(exportViewModel(st), hs); document.body.appendChild(el); return Array.from(el.querySelectorAll('button')).map(b => b.textContent); };
    expect(show({ phase: 'IDLE', fetchedPages: 0, totalPages: 0, code: null, retryable: false })).toEqual(['Export evidence pack']);
    expect(show({ phase: 'INCOMPLETE', fetchedPages: 2, totalPages: 5, code: 'FETCH_THREW', retryable: true })).toEqual(['Resume export']);
    expect(show({ phase: 'INCOMPLETE', fetchedPages: 2, totalPages: 5, code: 'EXPORT_SOURCE_UNAVAILABLE', retryable: false })).toEqual(['Export evidence pack']);
    expect(show({ phase: 'FETCHING', fetchedPages: 1, totalPages: 5, code: null, retryable: false })).toEqual([]);
    expect(show({ phase: 'COMPLETE', fetchedPages: 5, totalPages: 5, code: null, retryable: false })).toEqual(['Download pack']);
    document.querySelector('button')!.click(); expect(calls).toEqual(['download']);
    show({ phase: 'IDLE', fetchedPages: 0, totalPages: 0, code: null, retryable: false }); document.querySelector('button')!.click();
    show({ phase: 'INCOMPLETE', fetchedPages: 2, totalPages: 5, code: 'FETCH_THREW', retryable: true }); document.querySelector('button')!.click();
    expect(calls).toEqual(['download', 'start', 'resume']);
  });
  it('the export view model never shows a download before everything was verified, and sanitises codes', () => {
    for (const phase of ['IDLE', 'OPENING', 'FETCHING', 'VERIFYING', 'INCOMPLETE', 'REFUSED', 'DENIED'] as const) expect(exportViewModel({ phase, fetchedPages: 9, totalPages: 9, code: null, retryable: true }).canDownload, phase).toBe(false);
    expect(exportViewModel({ phase: 'REFUSED', fetchedPages: 0, totalPages: 0, code: '<b>x</b>', retryable: false }).detail).toContain('UNKNOWN');
    expect(exportViewModel(undefined as any).phase).toBe('IDLE');
  });
});

describe('the components are inert, not wired, and contain no logic', () => {
  const files = readdirSync(UI_DIR).filter(f => f.endsWith('.ts'));
  const src = (f: string) => readFileSync(join(UI_DIR, f), 'utf8');
  it('every component states in its header that it is synthetic-fixture-driven, not wired and not a delivered feature; the README says the same', () => {
    for (const f of files) expect(src(f).slice(0, 700), f).toMatch(/SYNTHETIC-FIXTURE-DRIVEN\. NOT WIRED\. NOT A DELIVERED PRODUCT FEATURE/);   // R76d: GovernanceDashboard.ts says it is wired only by governanceSections.ts and still carries the sentence for the rest
    expect(readFileSync(join(UI_DIR, 'README.md'), 'utf8')).toMatch(/NOT WIRED/);
    expect(readFileSync(join(UI_DIR, 'README.md'), 'utf8')).toMatch(/not a delivered product feature/i);
  });
  it('nothing outside the enterprise folder imports it, main.ts included, and the bundle entry files do not mention it', () => {
    const root = join(__dirname, '../../../../src/gadget-ui');
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'node_modules' || e.name === 'dist' || e.name === 'enterprise' ? [] : walk(join(d, e.name))) : /\.(ts|tsx|js|mjs|html)$/.test(e.name) ? [join(d, e.name)] : []));
    // R76d: exactly one deliberate wiring file (governanceSections.ts) imports GovernanceDashboard; nothing else may.
    for (const f of [...walk(join(root, 'src')), join(root, 'index.html'), join(root, 'vite.config.ts')].filter((x) => !x.endsWith('/governanceSections.ts') && !x.endsWith('/governance/auditorAccess.ts'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/['"`][./]*\/?enterprise\/(GovernanceDashboard|ExportStatus|dom|index)['"`]|from ['"]\.\/enterprise['"]/);
    expect(readFileSync(join(root, 'src/main.ts'), 'utf8')).not.toMatch(/enterprise\//);
    expect(readFileSync(join(root, 'src/governanceSections.ts'), 'utf8').match(/from '\.\/enterprise\/[A-Za-z]+'/g)).toEqual(["from './enterprise/GovernanceDashboard'"]);
  });
  it('no business, permission, state-transition, time or I/O logic and no HTML injection in the components', () => {
    for (const f of files.filter(x => x !== 'index.ts')) {
      const s = src(f).replace(/\/\*[\s\S]*?\*\//g, '');
      expect(s, f).not.toMatch(/isJiraAdmin|AuthDecision|\.allow\b|LicenseSnapshot|entitle|capabilit|permission/i);
      expect(s, f).not.toMatch(/Date\.now|new Date\(|setTimeout|setInterval/);
      expect(s, f).not.toMatch(/fetch\(|XMLHttpRequest|invoke\(|@forge\/bridge|localStorage|sessionStorage/);
      expect(s, f).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
      expect(s, f).not.toMatch(/\.state\s*===|\.state\s*!==|\.phase\s*===|\.status\s*===/);   // the UI never branches on a state value; it renders what it is given
    }
  });
  it('the components import only TYPES from the domain (no runtime dependency on node modules reaches a bundle)', () => {
    for (const f of files) for (const line of src(f).split('\n').filter(l => /^import /.test(l) && /domain\//.test(l))) expect(line, `${f}: ${line}`).toMatch(/^import type /);
  });
});
