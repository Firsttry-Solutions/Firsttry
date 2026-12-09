/**
 * Diagnostics must never carry the iframe/static-resource URL path or query: Forge embeds installation context there.
 * safeHref keeps the origin only; safeAssetName keeps the origin and the final file name only (enough to identify a bundle).
 */
export function safeHref(raw?: string): string {
  try {
    const u = new URL(raw ?? (typeof window !== 'undefined' ? window.location.href : ''));
    return u.origin;
  } catch {
    return 'UNAVAILABLE';
  }
}

export function safeAssetName(raw?: string | null): string {
  if (!raw) return 'UNAVAILABLE';
  try {
    const u = new URL(raw);
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    return /^[A-Za-z0-9._-]{1,80}$/.test(last) ? `${u.origin}/…/${last}` : `${u.origin}/…`;
  } catch {
    return 'UNAVAILABLE';
  }
}
