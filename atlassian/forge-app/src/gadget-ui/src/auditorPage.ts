/**
 * Auditor page entry (G20, R76G candidate: the `jira:globalPage` module, NOT deployed). Render and wiring only, for a person who is NOT a Jira administrator: "my access" (grant scope, evidence
 * classes, expiry), the read-only lists the grant covers, the scoped evidence-pack download when authorised, and a plain state for every refusal. Nothing here decides who may see what: every
 * state below is the server's answer to ft_auditorMyAccess_v1 (guard: feature switch, verified account, installation, FRESH grant read). Page visibility grants nothing. No timers, text only.
 */
import { mountAuditorWorkspace } from './governance/auditorAccess';
import type { InvokeFn } from './components/ExportAction';

/** True only for the Forge module that carries the auditor page (Custom UI context: `extension.type`). Anything else (gadget, admin page, unknown) keeps the administrator flow. */
export function isAuditorPageContext(ctx: unknown): boolean {
  const e = ctx && typeof ctx === 'object' ? (ctx as { extension?: unknown }).extension : null;
  return !!e && typeof e === 'object' && (e as { type?: unknown }).type === 'jira:globalPage';
}

export type AuditorPageState = 'AUTHORISED' | 'EXPIRED' | 'REVOKED' | 'NOT_AUTHORISED' | 'DISABLED' | 'UNAVAILABLE';
const str = (v: unknown, n = 400): string => (typeof v === 'string' ? v.slice(0, n) : '');
/** Maps the SERVER refusal to a display state; an unknown or malformed answer is NOT_AUTHORISED (fail closed: nothing about evidence is shown). */
export function auditorPageStateOf(r: any): AuditorPageState {
  if (r && r.ok === true) return 'AUTHORISED';
  switch (r && typeof r === 'object' ? str(r.debugCode, 60) : '') {
    case 'AUDITOR_GRANT_EXPIRED': return 'EXPIRED';
    case 'AUDITOR_GRANT_REVOKED': return 'REVOKED';
    case 'AUDITOR_ACCESS_DISABLED': return 'DISABLED';
    case 'AUDITOR_CHECK_FAILED': return 'UNAVAILABLE';
    default: return 'NOT_AUTHORISED';
  }
}
const FALLBACK: Readonly<Record<Exclude<AuditorPageState, 'AUTHORISED'>, string>> = {
  EXPIRED: 'Your auditor access has expired. Ask a Jira administrator to issue a new grant.',
  REVOKED: 'Your auditor access has been withdrawn. Ask a Jira administrator if you still need access.',
  NOT_AUTHORISED: 'You do not currently have auditor access to this site. Ask a Jira administrator to grant you access to the evidence you need to review.',
  DISABLED: 'Delegated auditor access is not enabled for this site.',
  UNAVAILABLE: 'Your access could not be checked right now. Reload the page and try again.',
};

/** Mounts the whole page body into `host`. */
export function mountAuditorPage(host: HTMLElement, invoke: InvokeFn, doc: Document = document): void {
  const h1 = doc.createElement('h1'); h1.textContent = 'FirstTry Evidence: auditor access'; h1.setAttribute('style', 'font-size:18px;margin:0 0 8px 0;');
  const intro = doc.createElement('p'); intro.setAttribute('style', 'font-size:13px;margin:0 0 8px 0;'); intro.textContent = 'This page shows the evidence a Jira administrator has delegated to you, read-only, until your access ends. It does not collect or change anything.';
  const body = doc.createElement('div'); body.setAttribute('data-ft-auditor-page', '1'); body.setAttribute('data-ft-state', 'LOADING');
  host.replaceChildren(h1, intro, body);
  const showRefusal = (r: any): void => {
    const state = auditorPageStateOf(r);
    const p = doc.createElement('section'); p.setAttribute('data-ft-auditor-refusal', state); p.setAttribute('role', 'alert'); p.setAttribute('style', 'margin:12px 0;border:1px solid #8993a4;border-radius:6px;padding:12px 14px;');
    const t = doc.createElement('p'); t.setAttribute('style', 'font-size:14px;font-weight:600;margin:0 0 4px 0;');
    const m = r && typeof r === 'object' && r.ok === false && str(r.reason) ? `${str(r.reason)} ${str(r.nextStep)}`.trim() : '';
    t.textContent = (state === 'NOT_AUTHORISED' || state === 'DISABLED') && !m ? FALLBACK[state as 'NOT_AUTHORISED'] : (m || FALLBACK[state as Exclude<AuditorPageState, 'AUTHORISED'>] || FALLBACK.NOT_AUTHORISED);
    p.appendChild(t);
    const b = doc.createElement('button'); b.type = 'button'; b.setAttribute('data-ft-auw-reload', '1'); b.textContent = 'Check my access again'; b.setAttribute('style', 'padding:6px 12px;border:1px solid #0052CC;background:#fff;color:#0052CC;border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;');
    b.addEventListener('click', () => { b.disabled = true; start(); });
    p.appendChild(b); body.setAttribute('data-ft-state', state); body.replaceChildren(p);
  };
  const start = (): void => {
    body.setAttribute('data-ft-state', 'LOADING');
    const mount = doc.createElement('div'); body.replaceChildren(mount);
    // The workspace marks itself READY when the server answered with a live grant; every refusal (expired, revoked, never granted, feature off, not verified) arrives here instead.
    mountAuditorWorkspace(mount, invoke, doc, (r) => showRefusal(r));
    const obs = new MutationObserver(() => { if (mount.querySelector('[data-ft-auditor-workspace]')) { body.setAttribute('data-ft-state', 'AUTHORISED'); obs.disconnect(); } });
    obs.observe(mount, { childList: true, subtree: true });
  };
  start();
}
