import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Guard: no shipped source or tool may hash with the array-replacer form again (it drops nested keys). Allowed: the single legacy verifier helper in canonicalV2.ts and this test's own pattern.
const ROOTS = ['src', 'tools', 'scripts'];
const walk = (d: string, o: string[] = []): string[] => { for (const n of fs.readdirSync(d)) { if (['node_modules', 'gadget-ui', '__tests__'].includes(n)) continue; const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p, o); else if (/\.(ts|mjs|js|cjs|sh)$/.test(n) && !/\.test\./.test(n)) o.push(p); } return o; };
const PATTERN = /JSON\.stringify\([^;\n]*,\s*Object\.keys\([^)]*\)\.sort\(\)/;
describe('no array-replacer hashing remains outside the labelled legacy verifier', () => {
  it('scan', () => {
    const hits: string[] = [];
    for (const r of ROOTS) for (const f of walk(r)) { const t = fs.readFileSync(f, 'utf8'); t.split('\n').forEach((l, i) => { if (PATTERN.test(l) && !/^\s*(\*|\/\/)/.test(l)) hits.push(`${f}:${i + 1}`); }); }
    // the one permitted use: legacy verification helper; and the evidence-file writers that serialise FLAT objects of primitives for display (not hashes)
    const allowed = ['src/shared/canonicalV2.ts', 'scripts/proof/install_state_from_env.sh', 'scripts/proof/bootstrap_auth_state_headed.sh'];
    expect(hits.filter((h) => !allowed.some((a) => h.startsWith(a)))).toEqual([]);
  });
});
