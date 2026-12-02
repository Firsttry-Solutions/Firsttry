/** Location for diagnostics with the query string and fragment removed: Forge iframe URLs carry encoded installation context there. */
export function safeHref(raw?: string): string {
  try {
    const u = new URL(raw ?? (typeof window !== 'undefined' ? window.location.href : ''));
    return `${u.origin}${u.pathname}`;
  } catch {
    return 'UNAVAILABLE';
  }
}
