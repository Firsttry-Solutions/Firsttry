/**
 * Delegated auditor access, gadget side (G20, R76). RENDER AND WIRING ONLY: every sentence, state, scope and refusal arrives from the server (ft_auditor* resolvers); nothing here decides who may
 * see what, computes an expiry rule or filters evidence. Two self-hiding sections:
 *   - grant management (a Jira administrator): list, grant (account id, evidence classes, optional export, expiry), revoke. Hidden when the server refuses (a non-administrator).
 *   - auditor workspace (a person holding a grant, NO Jira administrator needed): own access, the read-only lists the grant covers and, only when export was authorised, the evidence pack download.
 * A server refusal is shown in the server's words; a malformed answer renders nothing rather than something invented. Text is set as text, never markup. No timers: everything loads once and again
 * only when the person asks. The scope shown is what the server says now; the client never asserts scope (the server re-reads the grant on every call).
 */
import { renderGovernanceDashboard } from '../enterprise/GovernanceDashboard';
import { runExport, webHasher, type InvokeFn } from '../components/ExportAction';

const CLASSES: ReadonlyArray<[string, string]> = [['SNAPSHOTS', 'Snapshots (risk list from stored snapshots)'], ['PACKS', 'Evidence packs (inventory)'], ['AUDIT_HISTORY', 'Audit history'], ['REMEDIATION_HISTORY', 'Remediation history']];
const CLASS_NAME: Readonly<Record<string, string>> = Object.fromEntries(CLASSES);
const LISTS: ReadonlyArray<{ cls: string; key: string; label: string }> = [
  { cls: 'SNAPSHOTS', key: 'ft_auditorSnapshots_v1', label: 'Open snapshots' }, { cls: 'AUDIT_HISTORY', key: 'ft_auditorAudit_v1', label: 'Open audit history' },
  { cls: 'AUDIT_HISTORY', key: 'ft_auditorDecisions_v1', label: 'Open decisions' }, { cls: 'REMEDIATION_HISTORY', key: 'ft_auditorRemediation_v1', label: 'Open remediation history' },
];
const str = (v: unknown, n = 300): string => (typeof v === 'string' ? v.slice(0, n) : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const el = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = doc.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e;
};
const BTN = 'padding:6px 12px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
const SECTION = 'margin:12px 0;border:1px solid #8993a4;border-radius:6px;padding:12px 14px;';
const say = (r: any, fallback: string): string => str(r && (r.nextStep ? `${str(r.reason)} ${str(r.nextStep)}` : r.reason || (Array.isArray(r.reasons) && r.reasons[0]) || r.message || r.code) || fallback, 400) || fallback;
const rid = (p: string): string => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export interface GrantHandlers {
  onGrant(input: { requestId: string; accountId: string; classes: string[]; exportAllowed: boolean; expiresAtUtc: string }): void;
  onRevoke(input: { requestId: string; grantId: string }): void;
  /** Narrow a live grant (no widening, same end date): the server decides; free in every licence state. */
  onReduce?(input: { requestId: string; grantId: string; exportAllowed: boolean }): void;
}
interface GrantView { grantId: string; state: string; classes: string[]; campaigns: string[]; exportAllowed: boolean; expiresAtUtc: string }
const grantsOf = (v: unknown): GrantView[] => arr(v).filter((g): g is Record<string, unknown> => !!g && typeof g === 'object').map((g) => ({
  grantId: str(g.grantId, 20), state: str(g.state, 20), classes: arr(g.classes).map((c) => str(c, 30)), campaigns: arr(g.campaigns).map((c) => str(c, 64)), exportAllowed: g.exportAllowed === true, expiresAtUtc: str(g.expiresAtUtc, 40),
}));

export function renderAuditorGrants(data: unknown, h: GrantHandlers, doc: Document = document): { root: HTMLElement; status: HTMLElement } | null {
  const d = data && typeof data === 'object' ? data as Record<string, unknown> : null;
  if (!d || typeof d.enabled !== 'boolean' || typeof d.available !== 'boolean') return null;
  const root = el(doc, 'section', { 'aria-labelledby': 'ft-aud-title', 'data-ft-auditor-grants': '1', style: SECTION });
  root.appendChild(el(doc, 'h3', { id: 'ft-aud-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Delegated auditor access'));
  const status = el(doc, 'p', { role: 'status', 'aria-live': 'polite', 'data-ft-aud-status': '1', style: 'font-size:12px;margin:4px 0;' });
  root.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;' }, 'Lets one person who is not a Jira administrator review the evidence you choose, read-only, until the date you set (at most 90 days). Export of an evidence pack is a separate, explicit permission and needs every evidence class. The grant is recorded under a pseudonym; recording identities must be enabled for this site. Access can be withdrawn at any time.'));
  if (!d.available) { root.append(el(doc, 'p', { style: 'font-size:13px;' }, 'Delegated auditor access is not available on this site right now.'), status); return { root, status }; }
  if (!d.enabled) root.appendChild(el(doc, 'p', { 'data-ft-aud-off': '1', style: 'font-size:13px;font-weight:600;' }, 'Delegated auditor access is switched off for this site. Existing grants are listed so you can withdraw them; new grants cannot be made.'));
  else {
    const form = el(doc, 'form', { 'data-ft-aud-form': '1', style: 'margin:8px 0;' });
    const acct = el(doc, 'input', { type: 'text', id: 'ft-aud-acct', name: 'accountId', required: 'required', maxlength: '128', autocomplete: 'off', style: 'padding:4px;min-width:260px;' });
    form.append(el(doc, 'label', { for: 'ft-aud-acct', style: 'display:block;font-size:13px;font-weight:600;' }, 'Atlassian account id of the auditor'), acct);
    const fs = el(doc, 'fieldset', { style: 'margin:8px 0;border:0;padding:0;' }); fs.appendChild(el(doc, 'legend', { style: 'font-size:13px;font-weight:600;' }, 'Evidence the auditor may read'));
    const boxes = new Map<string, HTMLInputElement>();
    for (const [c, label] of CLASSES) { const id = `ft-aud-c-${c}`; const b = el(doc, 'input', { type: 'checkbox', id, value: c }); boxes.set(c, b); const l = el(doc, 'label', { for: id, style: 'display:block;font-size:13px;' }); l.append(b, ` ${label}`); fs.appendChild(l); }
    const exp = el(doc, 'input', { type: 'checkbox', id: 'ft-aud-export' }); const expL = el(doc, 'label', { for: 'ft-aud-export', style: 'display:block;font-size:13px;margin-top:6px;' }); expL.append(exp, ' Also allow downloading the evidence pack (needs all four classes; the pack shows everything stored, not only the lists above)'); fs.appendChild(expL);
    const days = el(doc, 'input', { type: 'number', id: 'ft-aud-days', min: '1', max: '90', value: '30', required: 'required', style: 'width:70px;padding:4px;' });
    const dl = el(doc, 'label', { for: 'ft-aud-days', style: 'display:block;font-size:13px;margin:6px 0;' }); dl.append('Access ends after ', days, ' days (1 to 90)');
    const submit = el(doc, 'button', { type: 'submit', style: BTN }, 'Grant auditor access');
    form.append(fs, dl, submit);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const classes = [...boxes].filter(([, b]) => b.checked).map(([c]) => c); const n = Number(days.value);
      if (!acct.value.trim() || classes.length === 0 || !Number.isInteger(n) || n < 1 || n > 90) { status.textContent = 'Enter the account id, choose at least one evidence class and a number of days from 1 to 90.'; return; }
      status.textContent = 'Granting...'; submit.disabled = true;
      h.onGrant({ requestId: rid('ui-grant'), accountId: acct.value.trim(), classes, exportAllowed: exp.checked, expiresAtUtc: new Date(Date.now() + n * 86_400_000).toISOString() });
    });
    root.appendChild(form);
  }
  const grants = grantsOf(d.grants); root.setAttribute('data-ft-state', grants.length === 0 ? 'EMPTY' : 'READY');
  if (grants.length === 0) root.appendChild(el(doc, 'p', { style: 'font-size:13px;' }, 'No auditor access has been granted on this site.'));
  else {
    const t = el(doc, 'table', { 'data-ft-aud-table': '1', style: 'font-size:12px;border-collapse:collapse;width:100%;' }); t.appendChild(el(doc, 'caption', { style: 'text-align:left;font-weight:600;' }, 'Grants on this site (history is kept)'));
    const hr = el(doc, 'tr'); for (const c of ['Grant', 'State', 'Evidence', 'Export', 'Ends', '']) hr.appendChild(el(doc, 'th', { scope: 'col', style: 'text-align:left;padding:2px 6px;' }, c)); t.appendChild(hr);
    for (const g of grants) {
      const tr = el(doc, 'tr', { 'data-ft-grant': g.grantId, 'data-ft-grant-state': g.state });
      for (const v of [g.grantId, g.state, g.classes.map((c) => CLASS_NAME[c] ? c : '?').join(', ') + (g.campaigns.length ? ` (campaigns: ${g.campaigns.join(', ')})` : ''), g.exportAllowed ? 'Allowed' : 'Read-only', g.expiresAtUtc]) tr.appendChild(el(doc, 'td', { style: 'padding:2px 6px;' }, v));
      const td = el(doc, 'td', { style: 'padding:2px 6px;' });
      if (g.state === 'ACTIVE' || g.state === 'SCHEDULED') { const b = el(doc, 'button', { type: 'button', style: BTN }, 'Revoke'); b.setAttribute('aria-label', `Revoke grant ${g.grantId}`); b.addEventListener('click', () => { status.textContent = 'Revoking...'; b.disabled = true; h.onRevoke({ requestId: rid('ui-revoke'), grantId: g.grantId }); }); td.appendChild(b);
        if (g.exportAllowed && h.onReduce) { const r = el(doc, 'button', { type: 'button', style: BTN, 'data-ft-reduce': g.grantId }, 'Remove export'); r.setAttribute('aria-label', `Remove export permission from grant ${g.grantId}`); r.addEventListener('click', () => { status.textContent = 'Narrowing access...'; r.disabled = true; h.onReduce!({ requestId: rid('ui-reduce'), grantId: g.grantId, exportAllowed: false }); }); td.appendChild(r); } }
      tr.appendChild(td); t.appendChild(tr);
    }
    root.appendChild(t);
  }
  root.appendChild(status);
  return { root, status };
}

export interface WorkspaceHandlers { onOpen(key: string): void; onExport(): void; onReload(): void }
export function renderAuditorWorkspace(data: unknown, h: WorkspaceHandlers, doc: Document = document): { root: HTMLElement; status: HTMLElement; out: HTMLElement } | null {
  const d = data && typeof data === 'object' ? data as Record<string, unknown> : null; if (!d || !Array.isArray(d.grants)) return null;
  const grants = grantsOf(d.grants); if (grants.length === 0) return null;
  const root = el(doc, 'section', { 'aria-labelledby': 'ft-auw-title', 'data-ft-auditor-workspace': '1', 'data-ft-state': 'READY', style: SECTION });
  root.appendChild(el(doc, 'h3', { id: 'ft-auw-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Auditor access'));
  const status = el(doc, 'p', { role: 'status', 'aria-live': 'polite', 'data-ft-auw-status': '1', style: 'font-size:12px;margin:4px 0;' });
  const out = el(doc, 'div', { 'data-ft-auw-out': '1' });
  const classes = new Set(grants.flatMap((g) => g.classes)); const canExport = grants.some((g) => g.exportAllowed);
  for (const g of grants) root.appendChild(el(doc, 'p', { style: 'font-size:13px;margin:2px 0;' }, `Your access is read-only${g.exportAllowed ? ', with evidence pack download authorised' : ''}, covers ${g.classes.join(', ')}${g.campaigns.length ? ` for the campaign(s) ${g.campaigns.join(', ')}` : ''} and ends ${g.expiresAtUtc}. A Jira administrator can withdraw it earlier.`));
  for (const l of LISTS) if (classes.has(l.cls)) { const b = el(doc, 'button', { type: 'button', 'data-ft-auw-key': l.key, style: BTN }, l.label); b.addEventListener('click', () => { status.textContent = 'Loading...'; h.onOpen(l.key); }); root.appendChild(b); }
  if (classes.has('PACKS')) { const b = el(doc, 'button', { type: 'button', 'data-ft-auw-key': 'ft_auditorPacks_v1', style: BTN }, 'Open evidence pack inventory'); b.addEventListener('click', () => { status.textContent = 'Loading...'; h.onOpen('ft_auditorPacks_v1'); }); root.appendChild(b); }
  if (canExport) { const b = el(doc, 'button', { type: 'button', 'data-ft-auw-export': '1', style: BTN }, 'Download evidence pack'); b.addEventListener('click', () => { status.textContent = 'Preparing the evidence pack...'; h.onExport(); }); root.appendChild(b); }
  const rb = el(doc, 'button', { type: 'button', 'data-ft-auw-reload': '1', style: BTN }, 'Refresh my access'); rb.addEventListener('click', () => { status.textContent = 'Checking your access...'; h.onReload(); }); root.appendChild(rb);
  root.append(out, status);
  return { root, status, out };
}

/** Wires the two sections into `host`. `invoke` is the gadget's own (it carries the server context; this file never sends a scope). */
export function mountAuditorAccess(host: HTMLElement, invoke: InvokeFn, doc: Document = document): void {
  const gHost = el(doc, 'div', { id: 'ft-auditor-grants-mount' }), wHost = el(doc, 'div', { id: 'ft-auditor-workspace-mount' }); host.append(gHost, wHost);
  const loadGrants = async (message = ''): Promise<void> => {
    const r = await invoke('ft_auditorGrantList_v1', {});
    if (!r || r.ok !== true) { gHost.replaceChildren(); return; }   // not an administrator (or unavailable): this section is simply not shown
    const v = renderAuditorGrants(r.data, {
      onGrant: (i) => { void (async () => { const s = await invoke('ft_auditorGrant_v1', i); if (s && s.ok) await loadGrants(s.data && s.data.status === 'REPLAY' ? 'The same grant was already recorded; nothing changed.' : 'Auditor access granted.'); else fail(say(s, 'The grant could not be made. Nothing was changed.')); })().catch(() => fail('The grant could not be made. Nothing was changed.')); },
      onRevoke: (i) => { void (async () => { const s = await invoke('ft_auditorRevoke_v1', i); if (s && s.ok) await loadGrants('Auditor access withdrawn.'); else fail(say(s, 'The access could not be withdrawn. Nothing was changed.')); })().catch(() => fail('The access could not be withdrawn. Nothing was changed.')); },
      onReduce: (i) => { void (async () => { const s = await invoke('ft_auditorScopeReduce_v1', i); if (s && s.ok) await loadGrants('Auditor access narrowed. A new grant id now applies; the old one is closed.'); else fail(say(s, 'The access could not be narrowed. Nothing was changed.')); })().catch(() => fail('The access could not be narrowed. Nothing was changed.')); },
    }, doc);
    if (!v) { gHost.replaceChildren(); return; }
    if (message) v.status.textContent = message;
    gHost.replaceChildren(v.root);
  };
  const fail = (t: string): void => { const st = gHost.querySelector<HTMLElement>('[data-ft-aud-status]'); if (st) st.textContent = t; gHost.querySelectorAll('button').forEach((b) => { (b as HTMLButtonElement).disabled = false; }); };
  void loadGrants().catch(() => gHost.replaceChildren());
  mountAuditorWorkspace(wHost, invoke, doc);
}

/** The auditor workspace section alone (also the whole body of the auditor page). `onRefused` receives the server's refusal when there is no live grant; without it the section just stays empty. */
export function mountAuditorWorkspace(wHost: HTMLElement, invoke: InvokeFn, doc: Document = document, onRefused?: (refusal: any) => void): void {
  const loadWorkspace = async (): Promise<void> => {
    const r = await invoke('ft_auditorMyAccess_v1', {});
    if (!r || r.ok !== true) { if (onRefused) onRefused(r); else wHost.replaceChildren(); return; }   // no live grant (or the feature is off): the admin gadget shows nothing; the auditor page shows the server's reason
    let w: ReturnType<typeof renderAuditorWorkspace> = null;
    const refusedAfter = (s: any): void => { if (s && s.ok === false && ['AUDITOR_GRANT_EXPIRED', 'AUDITOR_GRANT_REVOKED', 'AUDITOR_ACCESS_REQUIRED', 'AUDITOR_ACCESS_DISABLED'].includes(String(s.debugCode))) void loadWorkspace(); };   // the grant is gone: re-ask the server so the page shows the true state
    w = renderAuditorWorkspace(r.data, {
      onReload: () => { void loadWorkspace(); },
      onOpen: (key) => { void (async () => {
        const s = await invoke(key, {});
        if (!(s && s.ok && s.data)) { w!.status.textContent = say(s, 'This could not be loaded.'); refusedAfter(s); return; }
        if (Array.isArray(s.data.tiles)) { w!.out.replaceChildren(renderGovernanceDashboard({ asOfUtc: str(s.generatedAtUtc, 40), banner: 'Read-only view of stored evidence.', tiles: s.data.tiles }, {}, { syntheticFixture: false })); w!.status.textContent = 'Shown below.'; }
        else { const p = el(doc, 'p', { 'data-ft-auw-pack': '1', style: 'font-size:13px;' }, s.data.exportableRunRef ? `A committed evidence pack is available (run ${str(s.data.exportableRunRef, 64)}).${s.data.exportAllowed ? '' : ' Your access is read-only: downloading it needs separate authorisation from a Jira administrator.'}` : 'No committed evidence pack exists yet.'); w!.out.replaceChildren(p); w!.status.textContent = 'Shown below.'; }
      })().catch(() => { w!.status.textContent = 'This could not be loaded.'; }); },
      onExport: () => { void (async () => {
        const inv = await invoke('ft_auditorPacks_v1', {});
        const runRef = inv && inv.ok && inv.data ? inv.data.exportableRunRef : null;
        if (typeof runRef !== 'string') { w!.status.textContent = say(inv && inv.ok === false ? inv : { reason: 'There is no committed evidence pack to download.' }, 'There is no committed evidence pack to download.'); refusedAfter(inv); return; }
        const o = await runExport({ invoke, runRef, hasher: webHasher((globalThis as any).crypto.subtle), keys: { open: 'ft_auditorExportOpen_v1', page: 'ft_auditorExportPage_v1' }, onProgress: (t) => { w!.status.textContent = t; } });
        if (!o.ok) { w!.status.textContent = o.message; void invoke('ft_auditorMyAccess_v1', {}).then((m) => { if (!m || m.ok !== true) void loadWorkspace(); }); return; }   // an aborted export (revoked, expired or narrowed mid-way): re-ask the server so the page shows the true state
        const url = URL.createObjectURL(new Blob([o.bytes as unknown as BlobPart], { type: 'application/zip' }));
        const a = el(doc, 'a', { href: url, download: o.filename }); doc.body.appendChild(a); a.click(); doc.body.removeChild(a); URL.revokeObjectURL(url);
        w!.status.textContent = `Evidence pack downloaded (${o.filename}, SHA-256 ${o.sha256.slice(0, 16)}...). It can be verified offline with the FirstTry verifier.`;
      })().catch(() => { w!.status.textContent = 'The evidence pack could not be downloaded.'; }); },
    }, doc);
    if (w) wHost.replaceChildren(w.root); else wHost.replaceChildren();
  };
  void loadWorkspace().catch(() => { if (onRefused) onRefused(null); else wHost.replaceChildren(); });
}
