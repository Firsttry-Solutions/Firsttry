/**
 * Theme handling (light/dark). Uses the supported Forge Custom UI API view.theme.enable(), which sets data-color-mode on <html> and loads the Atlassian token CSS (--ds-*). Outside Jira (or when
 * the bridge call is unavailable) it falls back to the browser colour scheme so the same stylesheet still renders both modes. No timers, no polling: one call at start, one media-query listener.
 */
export type ColorMode = 'light' | 'dark';
export interface ThemeDeps { view?: { theme?: { enable?: () => Promise<void> } } | null; doc?: Document; matchMedia?: ((q: string) => { matches: boolean; addEventListener?: (t: string, f: () => void) => void }) | null }

export function modeFromMedia(mm: ThemeDeps['matchMedia']): ColorMode {
  try { return mm && mm('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { return 'light'; }
}
export function currentMode(doc: Document = document): ColorMode {
  return doc.documentElement.getAttribute('data-color-mode') === 'dark' ? 'dark' : 'light';
}
/** Returns which source set the mode: 'forge' (view.theme.enable resolved), 'media' (browser preference) or 'default'. Never throws. */
export async function initTheme(deps: ThemeDeps = {}): Promise<'forge' | 'media' | 'default'> {
  const doc = deps.doc ?? document;
  const mm = deps.matchMedia !== undefined ? deps.matchMedia : (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null);
  const root = doc.documentElement;
  const apply = (m: ColorMode): void => { if (!root.hasAttribute('data-color-mode')) root.setAttribute('data-color-mode', m); };
  // Fallback first so the first paint is themed; Forge then overwrites data-color-mode with the host's choice.
  apply(modeFromMedia(mm)); const fallback = mm ? 'media' : 'default';
  try {
    const en = deps.view?.theme?.enable;
    if (typeof en === 'function') { await en.call(deps.view!.theme); return 'forge'; }
  } catch { /* host refused theming: keep the fallback, nothing else depends on it */ }
  try { const q = mm ? mm('(prefers-color-scheme: dark)') : null; if (q && typeof q.addEventListener === 'function') q.addEventListener('change', () => { root.setAttribute('data-color-mode', modeFromMedia(mm)); }); } catch { /* ignore */ }
  return fallback;
}
