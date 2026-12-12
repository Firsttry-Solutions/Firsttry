/**
 * Dedicated startup path of the auditor page (G20; only reachable where the non-production `auditor-global-page` variant declares a jira:globalPage module). The shipped dashboard boot calls the
 * administrator dashboard first and mounts the governance sections only after it renders, so a person who is not an administrator would never reach the auditor workspace (and would be shown the
 * dashboard summary). On the auditor page NONE of that runs: only the existing auditor component is mounted and every call is re-authorised by the server. Where the platform context does not say
 * "global page" (every shipped module) or cannot be read, this returns false and the normal boot continues unchanged (fail to the shipped behaviour, never to an auditor view).
 */
import { mountAuditorAccess } from './auditorAccess';
import type { InvokeFn } from '../components/ExportAction';

export const AUDITOR_PAGE_MODULE_KEY = 'firsttry-auditor-page';
interface ViewLike { getContext(): Promise<unknown> }

export async function isAuditorEntry(view: ViewLike): Promise<boolean> {
  try {
    const c = (await view.getContext()) as { moduleKey?: unknown; extension?: { type?: unknown; moduleKey?: unknown } } | null;
    const ext = c && c.extension; if (!ext || ext.type !== 'jira:globalPage') return false;
    const key = typeof c!.moduleKey === 'string' ? c!.moduleKey : typeof ext.moduleKey === 'string' ? ext.moduleKey : '';
    return key === AUDITOR_PAGE_MODULE_KEY || key.endsWith(`/${AUDITOR_PAGE_MODULE_KEY}`);
  } catch { return false; }   // an unreadable context is "not the auditor page": the shipped boot runs, which grants nothing
}

/** Mounts the auditor page when this is the auditor entry; resolves true when it did (the caller then skips the dashboard boot). */
export async function bootAuditorEntryIfApplicable(view: ViewLike, invoke: InvokeFn, doc: Document = document): Promise<boolean> {
  if (!(await isAuditorEntry(view))) return false;
  doc.getElementById('ft-boot-loading')?.remove();
  const main = doc.createElement('main'); main.setAttribute('data-ft-auditor-entry', '1');
  const h = doc.createElement('h1'); h.textContent = 'FirstTry Auditor'; h.setAttribute('style', 'font-size:18px;margin:12px 0;');
  const p = doc.createElement('p'); p.setAttribute('style', 'font-size:13px;margin:4px 0;');
  p.textContent = 'Read-only evidence for people an administrator has granted access. If nothing appears below, no access is available to you.';
  const host = doc.createElement('div'); main.append(h, p, host); doc.body.appendChild(main);
  mountAuditorAccess(host, invoke, doc);
  return true;
}
