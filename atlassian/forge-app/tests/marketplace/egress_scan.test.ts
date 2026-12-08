import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCAN = path.resolve(__dirname, '../../tools/marketplace/egress_scan.mjs');

function fixture(files: Record<string, string>, manifest = 'modules: {}\napp:\n  id: ari:cloud:ecosystem::app/x\npermissions:\n  scopes: [read:jira-work]\n') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-'));
  fs.writeFileSync(path.join(root, 'manifest.yml'), manifest);
  for (const [f, c] of Object.entries(files)) {
    const p = path.join(root, 'src', f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c);
  }
  if (!fs.existsSync(path.join(root, 'src'))) fs.mkdirSync(path.join(root, 'src'));
  return root;
}
function scan(root: string, env: Record<string, string> = {}) {
  const r = spawnSync('node', [SCAN, '--app-root', root], { encoding: 'utf8', env: { ...process.env, ...env } });
  let json: any = null;
  try { json = JSON.parse(r.stdout); } catch { /* error exit */ }
  return { code: r.status, json, stderr: r.stderr };
}

describe('egress_scan: trust-facts egress evidence', () => {
  it('counts a reachable external fetch with an absolute URL', () => {
    const r = scan(fixture({ 'a.ts': "export async function f(){ return fetch('https://evil.example.org/x'); }\n" }));
    expect(r.code).toBe(0);
    expect(r.json.reachable_external_network_calls).toBe(1);
    expect(r.json.network_call_sites[0].target).toBe('external-literal');
  });
  it('counts a dynamically targeted fetch conservatively (cannot be proven local)', () => {
    const r = scan(fixture({ 'a.ts': 'export async function f(u: string){ return fetch(u); }\n' }));
    expect(r.json.reachable_external_network_calls).toBe(1);
    expect(r.json.network_call_sites[0].target).toBe('dynamic-unclassified');
  });
  it('does not count harmless URL literals (comment, string, json, css) as communication', () => {
    const r = scan(fixture({
      'a.ts': "// see https://docs.example.org/page\nexport const help = 'Open https://hooks.slack.com/ for details';\n",
      's.json': '{"$schema":"http://json-schema.org/draft-07/schema#"}\n',
      's.css': '/* https://jira.atlassian.com/browse/X */ a{color:red}\n',
    }));
    expect(r.code).toBe(0);
    expect(r.json.reachable_external_network_calls).toBe(0);
    expect(r.json.url_literal_count).toBe(4);
    const ctx = r.json.url_literals.map((l: any) => l.context).sort();
    expect(ctx).toEqual(['comment', 'css', 'json', 'string']);
  });
  it('treats same-origin, window.location and Atlassian product API calls as non-external', () => {
    const r = scan(fixture({ 'a.ts': "declare const api: any, route: any;\nexport async function f(){ await fetch('/x'); await fetch(window.location.href + '?a=1'); await api.asApp().requestJira(route`/rest/api/3/myself`); }\n" }));
    expect(r.json.reachable_external_network_calls).toBe(0);
    expect(r.json.network_call_site_counts['same-origin']).toBe(2);
    expect(r.json.network_call_site_counts['atlassian-product-api']).toBe(1);
  });
  it('detects fetch inside embedded script text and classifies its target', () => {
    const ext = scan(fixture({ 'p.ts': "export const page = `<script>fetch('https://x.example.org/y')</script>`;\n" }));
    expect(ext.json.reachable_external_network_calls).toBe(1);
    const same = scan(fixture({ 'p.ts': "export const page = `<script>fetch(window.location.href + '?e=1')</script>`;\n" }));
    expect(same.json.reachable_external_network_calls).toBe(0);
  });
  it('detects network-capable module imports and new WebSocket', () => {
    const r = scan(fixture({ 'a.ts': "import axios from 'axios';\nexport const s = new WebSocket('wss://x.example.org');\n" }));
    expect(r.json.reachable_external_network_calls).toBe(2);
  });
  it('counts declared manifest egress and externally callable web triggers', () => {
    const m = "modules:\n  webtrigger:\n    - key: wt\n      function: f\napp:\n  id: ari:cloud:ecosystem::app/x\npermissions:\n  external:\n    fetch:\n      backend:\n        - api.example.org\n";
    const r = scan(fixture({ 'a.ts': 'export const x = 1;\n' }, m));
    expect(r.json.manifest_egress.length).toBe(2);
    expect(r.json.reachable_external_network_calls).toBe(2);
  });
  it('fails closed on unparseable source (scanner error is never silent)', () => {
    const r = scan(fixture({ 'bad.ts': 'export const = ;;; fetch(\n' }));
    expect(r.code).toBe(1);
    expect(r.json.errors.length).toBeGreaterThan(0);
  });
  it('exits 2 when the source directory or manifest is missing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-'));
    expect(scan(root).code).toBe(2);
    fs.mkdirSync(path.join(root, 'src'));
    expect(scan(root).code).toBe(2);
  });
  it('excludes vendored and generated directories and test files from the scan', () => {
    const r = scan(fixture({
      'node_modules/pkg/index.js': "fetch('https://vendor.example.org')\n",
      'dist/app.js': "fetch('https://built.example.org')\n",
      'a.test.ts': "fetch('https://test.example.org')\n",
      'ok.ts': 'export const ok = 1;\n',
    }));
    expect(r.json.reachable_external_network_calls).toBe(0);
    expect(r.json.files_scanned).toBe(1);
  });
  it('is deterministic across repeated runs and reversed traversal order, with no truncation', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 150; i++) files[`m${String(i).padStart(3, '0')}.ts`] = `export const u${i} = 'https://h${i}.example.org/p'; export const r${i} = fetch('/s${i}');\n`;
    files['zz_last.ts'] = "export const bad = fetch('https://late.example.org');\n";
    const root = fixture(files);
    const a = scan(root), b = scan(root), c = scan(root, { FT_EGRESS_SCAN_REVERSE: '1' });
    expect(JSON.stringify(a.json)).toBe(JSON.stringify(b.json));
    expect(JSON.stringify(a.json)).toBe(JSON.stringify(c.json));
    // a finding in the alphabetically last file must be found even after 150 other matching files (no head -N truncation)
    expect(a.json.reachable_external_network_calls).toBe(1);
    expect(a.json.url_literal_count).toBe(151);
  });
});
