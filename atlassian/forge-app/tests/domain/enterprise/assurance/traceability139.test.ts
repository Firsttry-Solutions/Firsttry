/**
 * Doc gate for docs/enterprise/TRACEABILITY_139_ROWS.md (R68 anti-drift): all 139 rows of the r64 matrix are present exactly once, each has an allowed evidence class, a pointer and a gap,
 * every pointer names a file or directory that exists, every resolver key named exists in source, and the stated counts equal the table. Fails when a pointed-to file is renamed or removed.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = join(__dirname, '../../../..');
const DOC = readFileSync(join(ROOT, 'docs/enterprise/TRACEABILITY_139_ROWS.md'), 'utf8');
const GROUPS: Record<string, number> = { F: 18, C: 14, D: 11, S: 13, G: 20, P: 12, M: 7, L: 18, X: 16, Q: 10 };
const CLASSES = ['NOT_STARTED', 'PARTIAL', 'LOCAL_PROVEN', 'CI_PROVEN', 'BLOCKED', 'NOT_DELIVERED', 'HOSTED_UNVERIFIED'];
const rows = DOC.split('\n').filter((l) => /^\| [FCDSGPMLXQ]\d\d \|/.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
const srcText = (): string => { const out: string[] = []; const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (e === 'node_modules') continue; const s = statSync(p); if (s.isDirectory()) walk(p); else if (p.endsWith('.ts')) out.push(readFileSync(p, 'utf8')); } }; walk(join(ROOT, 'src')); return out.join('\n'); };

describe('TRACEABILITY_139_ROWS', () => {
  it('has all 139 rows exactly once, none dropped', () => {
    const want = Object.entries(GROUPS).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => `${g}${String(i + 1).padStart(2, '0')}`));
    expect(want.length).toBe(139); expect(rows.map((r) => r[0]).sort()).toEqual([...want].sort());
  });
  it('every row has an allowed class, at least one pointer and a gap', () => {
    for (const r of rows) { expect(r.length, r[0]).toBe(7); expect(CLASSES, r[0]).toContain(r[3]); expect(r[4].match(/`[^`]+`/g)?.length ?? 0, `${r[0]} pointer`).toBeGreaterThan(0); expect(r[6].length, `${r[0]} gap`).toBeGreaterThan(3);
      if (r[3] === 'LOCAL_PROVEN' || r[3] === 'CI_PROVEN') expect(/`(\.\.\/)*tests\//.test(r[4]) || /\.github\/workflows\//.test(r[4]) || /test `tests\//.test(r[5]), `${r[0]}: a proven row names a specific test`).toBe(true); }
  });
  it('every pointer names an existing file or directory (a renamed or removed file fails here)', () => {
    const missing: string[] = [];
    for (const r of rows) for (const m of [...(r[4].match(/`[^`]+`/g) ?? []), ...(r[5].match(/`[^`]+`/g) ?? [])]) { const p = m.slice(1, -1); if (/^ft_[A-Za-z0-9]+_v1$/.test(p)) continue; if (!existsSync(resolve(ROOT, p))) missing.push(`${r[0]}: ${p}`); }
    expect(missing).toEqual([]);
  });
  it('resolver evidence is real: each named key is registered in the named file, reachability (UI or API) matches the gadget source, and the named test refers to the key', () => {
    const gadget = (() => { const out: string[] = []; const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (e === 'node_modules' || e === 'dist') continue; if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) out.push(readFileSync(p, 'utf8')); } }; walk(join(ROOT, 'src/gadget-ui/src')); return out.join('\n'); })();
    let checked = 0;
    for (const r of rows) {
      if (r[5].startsWith('none')) continue;
      for (const seg of r[5].split('; `')) {
        const m = /^`?(ft_[A-Za-z0-9]+_v1)` registered `([^`]+)`; (UI|API); test `([^`]+)`$/.exec(seg.trim().startsWith('`') ? seg.trim() : '`' + seg.trim());
        expect(m, `${r[0]}: ${seg}`).not.toBeNull(); const [, key, reg, reach, test] = m!;
        expect(readFileSync(resolve(ROOT, reg), 'utf8').includes(key), `${r[0]}: ${key} registered in ${reg}`).toBe(true);
        expect(gadget.includes(key) ? 'UI' : 'API', `${r[0]}: reachability of ${key}`).toBe(reach);
        expect(readFileSync(resolve(ROOT, test), 'utf8').includes(key), `${r[0]}: ${test} refers to ${key}`).toBe(true); checked++;
      }
    }
    expect(checked).toBeGreaterThan(25);
  });
  it('the counts line equals the table', () => {
    const c: Record<string, number> = {}; for (const r of rows) c[r[3]] = (c[r[3]] ?? 0) + 1;
    const line = DOC.split('\n').find((l) => l.startsWith('COUNTS: '))!;
    expect(line).toBe(`COUNTS: ${CLASSES.map((k) => `${k} ${c[k] ?? 0}`).join(', ')}, TOTAL ${rows.length}`);
  });
});
