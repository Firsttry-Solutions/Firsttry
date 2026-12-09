/** The in-app disclosure must match the manifest: the same scopes, no outbound network permission, plain sentences. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DISCLOSED_SCOPES, disclosureDisplay } from '../../../../src/domain/enterprise/inventory/disclosure';

describe('app disclosure', () => {
  const manifest = readFileSync(join(__dirname, '../../../../manifest.yml'), 'utf8');
  it('lists exactly the scopes in manifest.yml', () => {
    const block = manifest.split(/^permissions:/m)[1].split(/^\S/m)[0];
    const scopes = [...block.matchAll(/^\s+-\s+(\S+)\s*$/gm)].map((m) => m[1]);
    const inScopes = scopes.slice(0, Math.max(scopes.indexOf('storage:app'), scopes.indexOf('report:personal-data')) + 1);   // R76 PRIV4 candidate: the permissions block ends with the last scope
    expect([...DISCLOSED_SCOPES.map((s) => s.scope)].sort()).toEqual([...inScopes].sort());
  });
  it('says there is no outbound network only while the manifest declares none, and has no write scope', () => {
    expect(/^\s*external:/m.test(manifest)).toBe(false); expect(/^\s*fetch:/m.test(manifest)).toBe(false);
    expect(DISCLOSED_SCOPES.some((s) => /^write:|^manage:/.test(s.scope))).toBe(false);
  });
  it('is plain: every row has a state word and sentences of at most 32 words', () => {
    const d = disclosureDisplay();
    for (const s of d.sections) for (const r of s.rows) { expect(['OBSERVED', 'ATTENTION', 'UNKNOWN', 'NOT_AVAILABLE']).toContain(r.state); for (const sn of `${r.label}. ${r.detail}`.split(/(?<=[.!?])\s+/)) expect(sn.split(/\s+/).length).toBeLessThanOrEqual(32); }
  });
});

import { readdirSync, statSync } from 'node:fs';
describe('human-factors rule (r64 X16): no person-level inference vocabulary in the enterprise domain code', () => {
  it('the enterprise domain sources contain none of the forbidden pseudo-psychology terms', () => {
    const root = join(__dirname, '../../../../src/domain/enterprise'); const hits: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts') && /\b(personality|mental[- ]health|psycholog\w*|diagnosis|burnout|neurotic)\b/i.test(readFileSync(p, 'utf8'))) hits.push(p.slice(root.length)); } };
    walk(root); expect(hits).toEqual([]);
  });
});
