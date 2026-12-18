/**
 * Governance sections of the administrator gadget (R76d): exceptions view, management briefing reader, verification policy. Wiring only: every call goes through the injected invoke (the gadget's
 * safeInvoke), every sentence shown is the server's, and a refusal (non-administrator, lapsed licence, identity not approved) is shown in the server's words. No timers: a section loads once and
 * again only when the administrator asks. A section whose server answer is malformed renders nothing rather than something invented.
 */
import { renderExceptionsView } from './components/GovernanceExceptionsPanel';
import { renderBriefing } from './components/BriefingPanel';
import { renderGovernanceDashboard } from './enterprise/GovernanceDashboard';
import { mountAuditorAccess } from './governance/auditorAccess';
import { renderVerificationPolicy, type PolicyParams } from './components/VerificationPolicyPanel';

export type GovInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
export const govText = (r: any, fallback: string): string => String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.message && r.message !== r.code ? r.message : r.reason || (r.reasons && r.reasons[0]) || r.code))) || fallback).slice(0, 400);
const denied = (r: any): boolean => !!r && r.ok === false;

export function mountGovernanceSections(host: HTMLElement, invoke: GovInvoke, doc: Document = document): void {
  const mk = (id: string): HTMLElement => { const d = doc.createElement('div'); d.id = id; host.appendChild(d); return d; };
  const dbHost = mk('ft-governance-dashboard-mount'), exHost = mk('ft-exceptions-mount'), brHost = mk('ft-briefing-mount'), vpHost = mk('ft-verification-policy-mount');
  // Distinct states: LOADING (status), UNAUTHORISED (a server refusal: alert), ERROR (could not load: alert, with a retry), never an empty list. Each carries data-ft-state and its own lead word.
  const LEAD: Readonly<Record<string, string>> = { LOADING: 'Loading: ', UNAUTHORISED_OR_REFUSED: 'Not available to you: ', ERROR: 'Error: ' };
  const note = (h: HTMLElement, text: string, state: 'LOADING' | 'UNAUTHORISED_OR_REFUSED' | 'ERROR' = 'ERROR', retry?: () => void): void => {
    const p = doc.createElement('p'); p.setAttribute('role', state === 'LOADING' ? 'status' : 'alert'); p.setAttribute('aria-live', state === 'LOADING' ? 'polite' : 'assertive'); p.setAttribute('data-ft-state', state); p.setAttribute('style', 'font-size:12px;margin:8px 0;'); p.textContent = `${LEAD[state]}${text}`;
    h.replaceChildren(p);
    if (retry && state === 'ERROR') { const b = doc.createElement('button'); b.type = 'button'; b.textContent = 'Try again'; b.addEventListener('click', () => { note(h, 'Loading...', 'LOADING'); retry(); }); h.appendChild(b); }
  };

  const refuse = (h: HTMLElement, r: any, fallback: string, retry: () => void): void => {
    const transient = !r || r.status === 'ERROR' || r.retryable === true || r.code === 'LEDGER_UNAVAILABLE';
    if (transient) note(h, govText(r, fallback), 'ERROR', retry); else note(h, govText(r, fallback), 'UNAUTHORISED_OR_REFUSED');
  };
  // The governance dashboard (tiles, no composite score): the server builds every tile and sentence. Paging asks the server's list resolver for the next page and replaces only that tile (a refusal or failure is
  // shown in the live status and the tile stays as it was; it never turns into an empty list).
  const PAGE_KEYS: Readonly<Record<string, string>> = { RISKS: 'ft_listGovernanceRisks_v1', CAMPAIGNS: 'ft_listGovernanceCampaigns_v1', DECISIONS: 'ft_listGovernanceDecisions_v1', EXCEPTIONS: 'ft_listGovernanceExceptions_v1', REMEDIATION: 'ft_listGovernanceRemediation_v1', AUDIT_HISTORY: 'ft_listGovernanceAudit_v1' };
  const loadDashboard = async (): Promise<void> => {
    const r = await invoke('ft_getGovernanceDashboard_v1', {});
    const d = r && r.ok && r.data ? r.data : null;
    if (!d || !d.viewModel || !Array.isArray(d.viewModel.tiles) || typeof d.viewModel.banner !== 'string') { if (r && r.ok === false) refuse(dbHost, r, 'The governance dashboard could not be loaded.', () => { void loadDashboard().catch(() => note(dbHost, 'The governance dashboard could not be loaded.', 'ERROR', () => { void loadDashboard(); })); }); else note(dbHost, 'The governance dashboard answer was not understood.', 'ERROR', () => { void loadDashboard(); }); return; }
    const vm = d.viewModel;
    const draw = (): void => {
      const wrap = doc.createElement('div'); wrap.setAttribute('data-ft-state', 'READY');
      wrap.appendChild(renderGovernanceDashboard(vm, { onRequestPage: (e) => { void page(e.tileId, e.kind, e.cursor).catch(() => say('The next page could not be loaded. The list is unchanged; try again.')); } }, { syntheticFixture: false }));
      const line = (t: unknown): void => { if (typeof t === 'string' && t) { const p = doc.createElement('p'); p.setAttribute('style', 'font-size:12px;margin:4px 0;'); p.textContent = t.slice(0, 500); wrap.appendChild(p); } };
      line(d.provenance && d.provenance.text); line(d.retention && d.retention.text); line(d.exportAvailability && d.exportAvailability.text);
      dbHost.replaceChildren(wrap);
    };
    const say = (t: string): void => { const live = doc.getElementById('ft-ent-live'); if (live) live.textContent = t; };
    const page = async (tileId: string, kind: string, cursor: string): Promise<void> => {
      const key = PAGE_KEYS[kind]; if (!key) { say('This list cannot be paged.'); return; }
      const res = await invoke(key, { cursor });
      const tiles = res && res.ok && res.data && Array.isArray(res.data.tiles) ? res.data.tiles as Array<{ id: string }> : null;
      if (!tiles) { say(govText(res && res.ok === false ? res : null, 'The next page could not be loaded. The list is unchanged.')); return; }
      vm.tiles = vm.tiles.map((t: { id: string }) => tiles.find((n) => n.id === t.id) ?? t); draw(); say('Next page shown.');
      void tileId;
    };
    draw();
  };
  const loadExceptions = async (): Promise<void> => {
    const r = await invoke('ft_getExceptionsView_v1', {});
    if (denied(r) || !r) { refuse(exHost, r, 'The exceptions view could not be loaded.', () => { void loadExceptions(); }); return; }
    const v = renderExceptionsView(r.data, { onRefresh: () => { void loadExceptions().catch(() => note(exHost, 'The exceptions view could not be loaded.', 'ERROR', () => { void loadExceptions(); })); }, onPage: async (pg) => { const x = await invoke('ft_getExceptionsView_v1', { page: pg }); return x && x.ok && x.data ? x.data : null; } });
    if (v) exHost.replaceChildren(v.root); else note(exHost, 'The exceptions answer was not understood.', 'ERROR', () => { void loadExceptions(); });
  };
  const download = async (briefingId: string, status: HTMLElement): Promise<void> => {
    const r = await invoke('ft_downloadBriefing_v1', { briefingId });
    if (!(r && r.ok && r.data && r.data.status === 'OK' && typeof r.data.zipBase64 === 'string')) { status.textContent = govText(r && r.ok && r.data ? { message: r.data.text } : r, 'The briefing could not be downloaded.'); return; }
    const bin = atob(r.data.zipBase64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: 'application/zip' }));
    const a = doc.createElement('a'); a.href = url; a.download = String(r.data.filename || 'firsttry-briefing.zip'); doc.body.appendChild(a); a.click(); doc.body.removeChild(a); URL.revokeObjectURL(url);
    status.textContent = `Briefing downloaded (${String(r.data.filename)}, SHA-256 ${String(r.data.sha256).slice(0, 16)}...). It contains only what your access shows today${Number(r.data.omittedForViewer) > 0 ? `; ${Number(r.data.omittedForViewer)} statement(s) were left out` : ''}.`;
  };
  const loadBriefing = async (): Promise<void> => {
    const r = await invoke('ft_getBriefing_v1', {});
    if (denied(r) || !r) { refuse(brHost, r, 'The briefing could not be loaded.', () => { void loadBriefing(); }); return; }
    const v: { root: HTMLElement; status: HTMLElement } | null = renderBriefing(r.data, {
      onRefresh: () => { void loadBriefing().catch(() => note(brHost, 'The briefing could not be loaded.', 'ERROR', () => { void loadBriefing(); })); },
      onDownload: (id) => { void download(id, v!.status).catch(() => { v!.status.textContent = 'The briefing could not be downloaded.'; }); },
    });
    if (v) brHost.replaceChildren(v.root); else note(brHost, 'The briefing answer was not understood.', 'ERROR', () => { void loadBriefing(); });
  };
  const fail = (text: string): void => { const st = vpHost.querySelector<HTMLElement>('[data-ft-vp-status]'); const sb = vpHost.querySelector<HTMLButtonElement>('button[type=submit]'); if (st) st.textContent = text; if (sb) sb.disabled = false; };
  const loadPolicy = async (message = ''): Promise<void> => {
    const r = await invoke('ft_getVerificationPolicy_v1', {});
    if (denied(r) || !r) { refuse(vpHost, r, 'The verification policy could not be loaded.', () => { void loadPolicy(); }); return; }
    const v = renderVerificationPolicy(r.data, {
      onSave: (expectedVersion: number, params: PolicyParams) => {
        void (async () => {
          const s = await invoke('ft_setVerificationPolicy_v1', { expectedVersion, params });
          if (s && s.ok && s.data) await loadPolicy(s.data.status === 'REPLAY' ? 'The same policy was already saved; nothing changed.' : `Policy saved as version ${Number(s.data.version)}. Corrections already recorded keep the policy they were judged under; new ones follow this one.`);
          else fail(govText(s, 'The policy could not be saved. Nothing was changed.'));
        })().catch(() => fail('The policy could not be saved. Nothing was changed.'));
      },
    });
    if (!v) { note(vpHost, 'The verification policy answer was not understood.', 'ERROR', () => { void loadPolicy(); }); return; }
    if (message) v.status.textContent = message;
    vpHost.replaceChildren(v.root);
  };
  // G20: delegated auditor access (grant management for an administrator, the read-only workspace for a grant holder); both sections hide themselves when the server refuses.
  mountAuditorAccess(host, invoke, doc);
  for (const h of [dbHost, exHost, brHost, vpHost]) note(h, 'Loading...', 'LOADING');
  void loadDashboard().catch(() => note(dbHost, 'The governance dashboard could not be loaded.', 'ERROR', () => { void loadDashboard(); }));
  void loadExceptions().catch(() => note(exHost, 'The exceptions view could not be loaded.', 'ERROR', () => { void loadExceptions(); }));
  void loadBriefing().catch(() => note(brHost, 'The briefing could not be loaded.', 'ERROR', () => { void loadBriefing(); }));
  void loadPolicy().catch(() => note(vpHost, 'The verification policy could not be loaded.', 'ERROR', () => { void loadPolicy(); }));
}
