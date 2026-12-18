/**
 * Test utility (Lane 5): finds material of ANOTHER installation (identifiers, project keys, cloud ids) inside a dump of one installation's storage.
 * `store` maps storage key to stored value. Markers are plain strings; a marker found in a key or in any nested string value (or key) is reported once per location.
 */
export interface Leak { where: 'key' | 'value'; path: string; marker: string }

export function findForeignMaterial(store: Record<string, unknown>, markers: readonly string[]): Leak[] {
  const leaks: Leak[] = [];
  const hit = (text: string): string | null => markers.find((m) => m.length > 0 && text.includes(m)) ?? null;
  const visit = (v: unknown, path: string): void => {
    if (typeof v === 'string') { const m = hit(v); if (m) leaks.push({ where: 'value', path, marker: m }); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => visit(x, `${path}.${i}`)); return; }
    if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        const m = hit(k);
        if (m) leaks.push({ where: 'value', path: `${path}.${k}`, marker: m });
        visit(x, `${path}.${k}`);
      }
    }
  };
  for (const [k, v] of Object.entries(store)) {
    const m = hit(k);
    if (m) leaks.push({ where: 'key', path: k, marker: m });
    visit(v, k);
  }
  return leaks;
}
