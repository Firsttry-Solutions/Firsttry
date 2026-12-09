/**
 * WIRED (R76d) ONLY by src/gadget-ui/src/governanceSections.ts, which passes the server-built view model of ft_getGovernanceDashboard_v1 and syntheticFixture:false. Every other component in this folder is still
 * SYNTHETIC-FIXTURE-DRIVEN. NOT WIRED. NOT A DELIVERED PRODUCT FEATURE. Hosted rendering in a real Jira iframe and the hosted accessibility review are UNVERIFIED.
 *
 * Renders a DashboardViewModel (src/domain/enterprise/reporting/viewModels.ts) as semantic, keyboard-operable HTML. It contains NO business logic, NO permission
 * logic and NO state-transition logic: every label, count, state and symbol arrives in the view model, and the only interaction (requesting the next page of a
 * list) is handed to an injected handler. This module is NOT imported by main.ts and is NOT part of the shipped gadget bundle; nothing here is a feature a
 * customer can use. It exists so the accessibility properties can be tested before any wiring decision.
 *
 * Accessibility: headings h2 then h3; each tile is a section labelled by its heading; status is a text label plus a symbol (aria-hidden), never colour alone;
 * metrics are a description list; lists are real tables with caption, column headers and row headers; evidence and limitations sit in native details/summary
 * (keyboard operable); paging is a native button inside a labelled nav; a polite live region announces paging; no positive tabindex, no click handlers on
 * non-interactive elements, text set with textContent only.
 */
import type { DashboardViewModel, TileViewModel, MetricViewModel, EvidenceCitation } from '../../../domain/enterprise/reporting/viewModels';
import type { PageKind } from '../../../domain/enterprise/reporting/pagination';
import { STYLE, h } from './dom';

export interface PageRequestEvent { tileId: string; kind: PageKind; cursor: string }
export interface DashboardHandlers { onRequestPage?: (e: PageRequestEvent) => void }
export interface RenderOptions { /** Default true: the view says it is a synthetic fixture view. Wiring would remove this deliberately, in a reviewed change. */ syntheticFixture?: boolean }

const shortHash = (s: string) => `${s.slice(0, 12)}…`;
const citation = (c: EvidenceCitation): string => `${c.evidenceId}${c.collectedAtUtc ? `, collected ${c.collectedAtUtc}` : ''}${c.coverageLabel ? `, ${c.coverageLabel}` : ''}, hash ${shortHash(c.contentHash)}`;

function status(t: TileViewModel): HTMLElement {
  return h('p', { style: 'margin:4px 0;font-weight:600;font-size:13px;' }, [h('span', { 'aria-hidden': 'true' }, [`${t.statusSymbol} `]), h('span', {}, [t.statusLabel])]);
}

function metricList(tile: TileViewModel): HTMLElement | null {
  if (tile.metrics.length === 0) return null;
  const dl = h('dl', { style: 'margin:8px 0;font-size:13px;' });
  for (const m of tile.metrics) {
    dl.appendChild(h('dt', { style: 'font-weight:600;margin-top:6px;' }, [m.label]));
    dl.appendChild(h('dd', { style: 'margin:0 0 0 0;' }, [m.value, ...(m.detail ? [h('br'), h('span', { style: STYLE.muted }, [m.detail])] : [])]));
  }
  return dl;
}

function evidenceDetails(tile: TileViewModel): HTMLElement {
  const d = h('details', { style: 'margin-top:8px;font-size:12px;' });
  d.appendChild(h('summary', { style: 'cursor:pointer;font-weight:600;' }, [`Evidence and limitations: ${tile.title}`]));
  const ev = h('div', {}, [h('p', { style: 'margin:6px 0 2px 0;font-weight:600;' }, ['Evidence cited'])]);
  if (tile.evidence.length === 0) ev.appendChild(h('p', { style: 'margin:0;' }, ['This tile cites no evidence snapshot.']));
  else { const ul = h('ul', { style: 'margin:0;padding-left:18px;' }); tile.evidence.forEach(c => ul.appendChild(h('li', {}, [citation(c)]))); ev.appendChild(ul); }
  d.appendChild(ev);
  const perMetric = tile.metrics.filter((m: MetricViewModel) => m.evidenceUnavailable);
  if (perMetric.length > 0) { const ul = h('ul', { style: 'margin:0;padding-left:18px;' }); perMetric.forEach(m => ul.appendChild(h('li', {}, [`${m.label}: ${m.evidenceUnavailable}`]))); d.appendChild(h('p', { style: 'margin:6px 0 2px 0;font-weight:600;' }, ['Values without an evidence snapshot'])); d.appendChild(ul); }
  d.appendChild(h('p', { style: 'margin:6px 0 2px 0;font-weight:600;' }, ['Limitations']));
  const lim = h('ul', { style: 'margin:0;padding-left:18px;' }); [...new Set([...tile.limitations, ...tile.metrics.flatMap(m => m.limitations)])].forEach(l => lim.appendChild(h('li', {}, [l]))); d.appendChild(lim);
  return d;
}

function table(tile: TileViewModel): HTMLElement | null {
  if (!tile.table) return null;
  const wrap = h('div', { style: 'overflow-x:auto;margin-top:8px;' });
  const t = h('table', { style: STYLE.table });
  t.appendChild(h('caption', { style: 'text-align:left;font-weight:600;padding:4px 0;' }, [tile.table.caption]));
  const head = h('tr'); [...tile.table.columns, 'Status'].forEach(c => head.appendChild(h('th', { scope: 'col', style: STYLE.cell }, [c])));
  t.appendChild(h('thead', {}, [head]));
  const body = h('tbody');
  for (const r of tile.table.rows) {
    const tr = h('tr');
    r.cells.forEach((c, i) => tr.appendChild(i === 0 ? h('th', { scope: 'row', style: STYLE.cell + 'font-weight:600;' }, [c]) : h('td', { style: STYLE.cell }, [c])));
    tr.appendChild(h('td', { style: STYLE.cell }, [r.statusLabel ?? '']));
    body.appendChild(tr);
  }
  t.appendChild(body); wrap.appendChild(t);
  return wrap;
}

function trend(tile: TileViewModel): HTMLElement | null {
  if (!tile.trend) return null;
  const t = h('table', { style: STYLE.table + 'margin-top:8px;' });
  t.appendChild(h('caption', { style: 'text-align:left;font-weight:600;padding:4px 0;' }, [tile.trend.caption]));
  const head = h('tr'); ['Between', 'Change', 'Note'].forEach(c => head.appendChild(h('th', { scope: 'col', style: STYLE.cell }, [c])));
  t.appendChild(h('thead', {}, [head]));
  const body = h('tbody');
  for (const r of tile.trend.rows) { const tr = h('tr'); tr.appendChild(h('th', { scope: 'row', style: STYLE.cell }, [r.label])); tr.appendChild(h('td', { style: STYLE.cell }, [r.change])); tr.appendChild(h('td', { style: STYLE.cell }, [r.detail ?? ''])); body.appendChild(tr); }
  t.appendChild(body);
  return h('div', { style: 'overflow-x:auto;' }, [t]);
}

function pager(tile: TileViewModel, liveId: string, handlers: DashboardHandlers): HTMLElement | null {
  const p = tile.pager;
  if (!p) return null;
  const nav = h('nav', { 'aria-label': `Pages of ${tile.title}`, style: 'margin-top:8px;font-size:12px;' });
  nav.appendChild(h('p', { style: 'margin:0 0 4px 0;' }, [p.total === null ? `Showing ${p.shown} items.` : `Showing ${p.shown} of ${p.total} items.`]));
  if (p.nextCursor !== null) {
    if (handlers.onRequestPage) {
      const cursor = p.nextCursor;
      const b = h('button', { type: 'button', style: STYLE.button, 'aria-label': `Show the next page of ${tile.title}` }, ['Next page']);
      b.addEventListener('click', () => { const live = document.getElementById(liveId); if (live) live.textContent = `Loading the next page of ${tile.title}.`; handlers.onRequestPage!({ tileId: tile.id, kind: p.kind, cursor }); });
      nav.appendChild(b);
    } else nav.appendChild(h('p', { style: 'margin:0;' }, ['More items exist. Paging is not available in this view.']));
  }
  return nav;
}

function renderTile(tile: TileViewModel, liveId: string, handlers: DashboardHandlers): HTMLElement {
  const hid = `ft-ent-h-${tile.id}`;
  const s = h('section', { id: `ft-ent-tile-${tile.id}`, 'aria-labelledby': hid, 'aria-busy': tile.busy ? 'true' : undefined, 'data-state': tile.state, style: tile.emphasis ? STYLE.tileAttention : STYLE.tile });
  s.appendChild(h('h3', { id: hid, style: 'font-size:14px;margin:0 0 4px 0;' }, [tile.title]));
  s.appendChild(status(tile));
  if (tile.summary) s.appendChild(h('p', { style: 'margin:4px 0;font-size:13px;' }, [tile.summary]));
  if (tile.notice) s.appendChild(h('p', { style: 'margin:6px 0;font-size:13px;font-weight:600;' }, [h('span', {}, ['Note: ']), tile.notice]));
  for (const part of [metricList(tile), trend(tile), table(tile), pager(tile, liveId, handlers)]) if (part) s.appendChild(part);
  if (tile.showEvidence) s.appendChild(evidenceDetails(tile));
  return s;
}

export function renderGovernanceDashboard(vm: DashboardViewModel, handlers: DashboardHandlers = {}, opts: RenderOptions = {}): HTMLElement {
  const root = h('section', { id: 'ft-ent-dashboard', 'aria-labelledby': 'ft-ent-dashboard-h', style: STYLE.section });
  root.appendChild(h('h2', { id: 'ft-ent-dashboard-h', style: 'font-size:16px;margin:0 0 6px 0;' }, ['Governance dashboard']));
  if (opts.syntheticFixture !== false) root.appendChild(h('p', { role: 'note', style: 'margin:0 0 6px 0;font-size:12px;font-weight:600;' }, ['Synthetic fixture view. Not a delivered feature.']));
  root.appendChild(h('p', { style: 'margin:0 0 4px 0;font-size:13px;' }, [vm.banner]));
  root.appendChild(h('p', { style: STYLE.muted + 'margin:0 0 8px 0;' }, [`As of ${vm.asOfUtc}`]));
  const liveId = 'ft-ent-live';
  root.appendChild(h('p', { id: liveId, role: 'status', 'aria-live': 'polite', style: 'margin:0 0 8px 0;font-size:12px;min-height:1em;' }));
  const grid = h('div', { style: STYLE.grid });
  for (const t of vm.tiles) grid.appendChild(renderTile(t, liveId, handlers));
  root.appendChild(grid);
  return root;
}
