/**
 * R77 WS4 L07: Atlassian-native billing only. Guards the decision record (docs/enterprise/BILLING_DECISION_RECORD_L07.md) against the repository: no external egress and no licensing block in the production manifest,
 * no payment / invoice / licence-key / phone-home construct in runtime source, no remote invocation. Structure only; nothing here decides the Marketplace licensing switch or the edition mapping.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const APP = join(__dirname, '../..');
const SRC = join(APP, 'src');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' || n === 'build' || n === 'gadget-ui' ? [] : walk(p)) : /\.(ts|tsx|mts|js|mjs)$/.test(n) ? [p] : []; });
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const manifest = readFileSync(join(APP, 'manifest.yml'), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const doc = readFileSync(join(APP, 'docs/enterprise/BILLING_DECISION_RECORD_L07.md'), 'utf8');

describe('L07 decision record and the repository', () => {
  it('the record states the four positions, the alternatives, what is proven and what is not decided', () => {
    for (const h of ['## Decision', '## Context and alternatives considered', '## What the repository proves', '## What is NOT decided or proven here', '## Change control']) expect(doc, h).toContain(h);
    for (const p of ['no external billing system', 'no licence keys', 'no phone-home', 'no direct invoicing']) expect(doc, p).toContain(p);
    expect(doc).toMatch(/NOT an owner sign-off/); expect(doc).toMatch(/No hosted, customer or production evidence/);
    // every file the record cites exists
    for (const f of [...doc.matchAll(/`((?:tests|docs|src|tools)\/[^`\s]+\.(?:ts|md|json))`/g)].map((m) => m[1])) expect(() => statSync(join(APP, f)), f).not.toThrow();
  });
  it('the production manifest declares no external egress and no licensing block; the scopes are the three read/storage scopes', () => {
    expect(manifest).not.toMatch(/^\s*external\s*:/m); expect(manifest).not.toMatch(/^\s*(fetch|backend|client|images|styles|scripts|navigation|fonts|frames)\s*:/m);
    expect(manifest).not.toMatch(/^\s*licensing\s*:/m); expect(manifest).not.toMatch(/editionsEnabled/);
    expect(manifest).toMatch(/scopes:\s*\n\s*- read:jira-user\s*\n\s*- read:jira-work\s*\n\s*- storage:app\s*\n(?!\s*- )/);
  });
  it('runtime source has no payment, invoice, licence-key or phone-home construct and no remote invocation', () => {
    const BAD = /\b(licen[cs]e[_ -]?key|serial[_ -]?number|activation[_ -]?code|invoice|stripe|paddle|paypal|lemon ?squeezy|gumroad|phone[_ -]?home|checkout)\b|invokeRemote|requestRemote|\.asap\b/i;
    const hits: string[] = []; for (const p of walk(SRC)) { const t = strip(readFileSync(p, 'utf8')); const m = BAD.exec(t); if (m) hits.push(`${p.slice(SRC.length + 1)}: ${m[0]}`); }
    // the only mentions allowed are the scanner rule list that FORBIDS invokeRemote
    expect(hits.filter((h) => !h.startsWith('security/sourceScan.ts'))).toEqual([]);
  });
  it('no runtime fetch to an absolute URL (same-page admin export fetches use relative or location-derived URLs only)', () => {
    const hits: string[] = []; for (const p of walk(SRC)) { const t = strip(readFileSync(p, 'utf8')); for (const m of t.matchAll(/\bfetch\(\s*(['"`])(https?:\/\/[^'"`]+)\1/g)) hits.push(`${p.slice(SRC.length + 1)}: ${m[2]}`); }
    expect(hits).toEqual([]);
  });
  it('negative control: the detector would catch each forbidden construct', () => {
    const BAD = /\b(licen[cs]e[_ -]?key|serial[_ -]?number|activation[_ -]?code|invoice|stripe|paddle|paypal|lemon ?squeezy|gumroad|phone[_ -]?home|checkout)\b|invokeRemote|requestRemote|\.asap\b/i;
    for (const s of ['const licenseKey = 1', 'send invoice', "import stripe from 'stripe'", 'phone-home()', 'invokeRemote(x)', 'requestRemote(y)']) expect(BAD.test(s), s).toBe(true);
    expect(/\bfetch\(\s*(['"`])(https?:\/\/[^'"`]+)\1/.test("fetch('https://example.com/x')")).toBe(true);
  });
});
