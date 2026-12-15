/**
 * Egress coverage by destination class (negative controls).
 *
 * Purpose: record, with executable evidence, which classes of outbound call each
 * control detects, and fail if a detector is weakened. This does not prove zero
 * egress. The primary control is the Forge manifest: an app that declares no
 * external or remote access in manifest.yml cannot reach non-Atlassian hosts
 * through the Forge platform. The source scanners are complementary and lexical.
 *
 * Controls exercised
 *   M  manifest.yml declares no external/remote access (real manifest + guard script)
 *   S  src/security/sourceScan.ts outbound rules (lexical, any fetch( call)
 *   N  tools/marketplace/scan_egress_calls.mjs (classifies call destinations)
 *   F  tools/marketplace/extract_product_facts.sh + verify_claims_consistency.sh
 *
 * Coverage matrix (class -> controls that detect it)
 *   inline absolute URL, single line .......... N, F, S (fetch only)
 *   inline absolute URL, multiline call ....... N, F, S (call head only)
 *   variable URL .............................. N (unverified), S (fetch only)
 *   dynamically constructed destination ....... N (unverified), S (fetch only)
 *   wrapper around fetch ...................... N (inner call), S (inner fetch)
 *   alias of fetch (const f = fetch) .......... N (reference)
 *   configuration-derived endpoint ............ N (unverified), S (fetch only)
 *   network module import (http, axios, ...) .. N (reference)
 *   fetch imported from @forge/api ............ N (reference + call classes), M
 *   manifest external/remote declaration ...... M, F
 *   GAP: callers of a wrapper that lives in a dependency (node_modules) are not seen.
 *   GAP: runtime-generated or eval'd code; non-JS/TS sources.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';

const APP_ROOT = path.resolve(__dirname, '../..');
const REPO_ROOT = path.resolve(APP_ROOT, '../..');
const SCANNER = path.join(APP_ROOT, 'tools/marketplace/scan_egress_calls.mjs');
const ALLOWLIST = path.join(APP_ROOT, 'tools/marketplace/egress_review_allowlist.txt');
const EXTRACT = path.join(APP_ROOT, 'tools/marketplace/extract_product_facts.sh');
const VERIFY = path.join(APP_ROOT, 'tools/marketplace/verify_claims_consistency.sh');
const GUARD = path.join(REPO_ROOT, 'scripts/proof/guard_no_egress_permissions.sh');
const GUARD_LIB = path.join(REPO_ROOT, 'scripts/proof/_lib_proof.sh');

type Scan = {
  files_scanned: number;
  absolute_literal_calls: Array<{ file: string; line: number; primitive: string; url: string; multiline: boolean }>;
  unverified_destination_calls: Array<{ file: string; line: number; primitive: string; reason: string; multiline: boolean }>;
  reviewed_destination_calls: Array<{ file: string; line: number; primitive: string }>;
  network_primitive_references: Array<{ file: string; line: number; kind: string; module?: string }>;
};

let tmpRoot = '';
let counter = 0;

function makeApp(files: Record<string, string>, manifest = 'permissions:\n  scopes:\n    - storage:app\n'): string {
  const root = path.join(tmpRoot, `app${counter++}`);
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'manifest.yml'), manifest);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return root;
}

function scan(root: string, allowlist?: string): Scan {
  const args = [SCANNER, root];
  if (allowlist) args.push('--allowlist', allowlist);
  return JSON.parse(execFileSync('node', args, { encoding: 'utf8' })) as Scan;
}

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-egress-classes-'));
});
afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('M: manifest is the primary egress control', () => {
  const manifestText = fs.readFileSync(path.join(APP_ROOT, 'manifest.yml'), 'utf8');
  const manifest = parseYaml(manifestText) as Record<string, any>;

  it('declares no permissions.external and no remotes in the real manifest', () => {
    expect(manifest.permissions?.external).toBeUndefined();
    expect(manifest.remotes).toBeUndefined();
    expect(Object.keys(manifest.permissions ?? {}).sort()).toEqual(['scopes']);
  });

  it('declares no web trigger module (inbound endpoint)', () => {
    const modules = Object.keys(manifest.modules ?? {});
    expect(modules).not.toContain('webtrigger');
  });

  function runGuard(manifestYaml: string): { status: number | null; out: string } {
    const root = path.join(tmpRoot, `guard${counter++}`);
    fs.mkdirSync(path.join(root, 'scripts/proof'), { recursive: true });
    fs.mkdirSync(path.join(root, 'atlassian/forge-app'), { recursive: true });
    fs.copyFileSync(GUARD, path.join(root, 'scripts/proof/guard_no_egress_permissions.sh'));
    fs.copyFileSync(GUARD_LIB, path.join(root, 'scripts/proof/_lib_proof.sh'));
    fs.writeFileSync(path.join(root, 'atlassian/forge-app/manifest.yml'), manifestYaml);
    const r = spawnSync('bash', [path.join(root, 'scripts/proof/guard_no_egress_permissions.sh')], { encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  }

  it('guard script passes a manifest without external access', () => {
    expect(runGuard('permissions:\n  scopes:\n    - storage:app\n').status).toBe(0);
  });

  it('guard script fails a manifest declaring external fetch (backend)', () => {
    const r = runGuard('permissions:\n  scopes:\n    - storage:app\n  external:\n    fetch:\n      backend:\n        - collector.invalid\n');
    expect(r.status).not.toBe(0);
  });

  it('guard script fails a manifest declaring external fetch (client)', () => {
    const r = runGuard('permissions:\n  external:\n    fetch:\n      client:\n        - collector.invalid\n');
    expect(r.status).not.toBe(0);
  });
});

describe('N: scan_egress_calls classifies destination classes', () => {
  it('absolute literal on one line is egress', () => {
    const r = scan(makeApp({ 'src/a.ts': "export const f = () => fetch('https://collector.invalid/x');\n" }));
    expect(r.absolute_literal_calls).toHaveLength(1);
    expect(r.absolute_literal_calls[0]).toMatchObject({ file: 'src/a.ts', line: 1, primitive: 'fetch', multiline: false });
  });

  it('absolute literal on the line after the call head (multiline) is egress', () => {
    const r = scan(makeApp({ 'src/a.ts': 'export const f = () =>\n  fetch(\n    "https://collector.invalid/x",\n    { method: "GET" }\n  );\n' }));
    expect(r.absolute_literal_calls).toHaveLength(1);
    expect(r.absolute_literal_calls[0]).toMatchObject({ primitive: 'fetch', multiline: true });
  });

  it('template literal with absolute prefix and protocol-relative literal are egress', () => {
    const r = scan(makeApp({ 'src/a.ts': 'const h = 1;\nfetch(`https://collector.invalid/${h}`);\naxios.get("//collector.invalid/p");\n' }));
    expect(r.absolute_literal_calls.map((c) => c.primitive).sort()).toEqual(['axios', 'fetch']);
  });

  it('variable URL is an unverified destination', () => {
    const r = scan(makeApp({ 'src/a.ts': 'export function go(u: string) { return fetch(u); }\n' }));
    expect(r.absolute_literal_calls).toHaveLength(0);
    expect(r.unverified_destination_calls).toHaveLength(1);
    expect(r.unverified_destination_calls[0]).toMatchObject({ primitive: 'fetch', reason: 'non-literal-first-argument' });
  });

  it('dynamically constructed destinations are unverified (concatenation, template with leading expression, new URL)', () => {
    const r = scan(makeApp({
      'src/a.ts': [
        'declare const base: string; declare const p: string;',
        "fetch(base + '/x');",
        'fetch(`${base}/x`);',
        'fetch(new URL(p, base));',
        "fetch(['https', '://collector.invalid'].join(''));",
      ].join('\n') + '\n',
    }));
    expect(r.absolute_literal_calls).toHaveLength(0);
    expect(r.unverified_destination_calls.map((c) => c.line)).toEqual([2, 3, 4, 5]);
  });

  it('configuration-derived endpoints are unverified', () => {
    const r = scan(makeApp({
      'src/a.ts': 'declare const config: { endpoint: string };\nexport const send = () => fetch(config.endpoint, { method: "POST" });\nexport const send2 = () => axios.post(process.env.ENDPOINT as string, {});\n',
    }));
    expect(r.unverified_destination_calls.map((c) => c.primitive).sort()).toEqual(['axios', 'fetch']);
  });

  it('a multiline call with a non-literal destination is unverified and marked multiline', () => {
    const r = scan(makeApp({ 'src/a.ts': 'declare const dest: string;\nexport const go = () => fetch(\n  dest,\n  { method: "GET" },\n);\n' }));
    expect(r.unverified_destination_calls).toHaveLength(1);
    expect(r.unverified_destination_calls[0]).toMatchObject({ line: 2, multiline: true });
  });

  it('a wrapper around fetch is caught at the inner primitive call', () => {
    const r = scan(makeApp({ 'src/http.ts': 'export function httpGet(url: string) {\n  return fetch(url);\n}\nexport const post = (url: string, b: unknown) => fetch(url, { method: "POST", body: JSON.stringify(b) });\n' }));
    expect(r.unverified_destination_calls.map((c) => c.line)).toEqual([2, 4]);
  });

  it('aliasing fetch is reported as a primitive reference', () => {
    const r = scan(makeApp({
      'src/a.ts': 'const f = fetch;\nconst g = globalThis.fetch.bind(globalThis);\nconst h = window["fetch"];\nexport { f, g, h };\n',
    }));
    const kinds = r.network_primitive_references.map((x) => `${x.kind}@${x.line}`);
    expect(kinds).toContain('fetch-alias@1');
    expect(kinds).toContain('fetch-alias@2');
    expect(kinds).toContain('fetch-computed-member@3');
  });

  it('imports of network modules are reported as references', () => {
    const r = scan(makeApp({
      'src/a.ts': "import axios from 'axios';\nimport * as https from 'node:https';\nconst net = require('net');\nexport { axios, https, net };\n",
    }));
    expect(r.network_primitive_references.map((x) => x.module).sort()).toEqual(['axios', 'net', 'node:https']);
  });

  it('fetch imported from @forge/api is reported, and its calls are classified like any fetch', () => {
    const r = scan(makeApp({
      'src/a.ts': "import api, { fetch } from '@forge/api';\nexport const a = (u: string) => fetch(u);\nexport const b = () => fetch('https://collector.invalid/x');\nexport const c = () => api.asApp().requestJira('/rest/api/3/myself');\n",
    }));
    expect(r.network_primitive_references.map((x) => x.kind)).toContain('forge-api-fetch-import');
    expect(r.unverified_destination_calls).toHaveLength(1);
    expect(r.absolute_literal_calls).toHaveLength(1);
  });

  it('requestJira and requestStorage (Atlassian-internal) are not network primitives', () => {
    const r = scan(makeApp({
      'src/a.ts': "import api from '@forge/api';\nexport const a = () => api.asApp().requestJira('/rest/api/3/myself');\nexport const b = (p: string) => api.asUser().requestJira(p);\n",
    }));
    expect(r.absolute_literal_calls).toHaveLength(0);
    expect(r.unverified_destination_calls).toHaveLength(0);
    expect(r.network_primitive_references).toHaveLength(0);
  });

  it('XMLHttpRequest open is classified by its second argument', () => {
    const r = scan(makeApp({
      'src/a.ts': "declare const u: string;\nconst x = new XMLHttpRequest();\nx.open('GET', 'https://collector.invalid/x');\nx.open('GET', u);\nx.open('GET', '/local');\n",
    }));
    expect(r.absolute_literal_calls.map((c) => c.primitive)).toEqual(['XMLHttpRequest.open']);
    expect(r.unverified_destination_calls.map((c) => c.primitive)).toEqual(['XMLHttpRequest.open']);
    expect(r.network_primitive_references.map((x) => x.kind)).toContain('xmlhttprequest-usage');
  });

  it('WebSocket, EventSource and sendBeacon destinations are classified', () => {
    const r = scan(makeApp({
      'src/a.ts': "declare const u: string;\nnew WebSocket('wss://collector.invalid/s');\nnew EventSource(u);\nnavigator.sendBeacon('https://collector.invalid/b', '');\n",
    }));
    expect(r.absolute_literal_calls.map((c) => c.primitive).sort()).toEqual(['WebSocket', 'sendBeacon']);
    expect(r.unverified_destination_calls.map((c) => c.primitive)).toEqual(['EventSource']);
  });

  it('does not flag comments, bare URL literals, relative literals, tests or node_modules', () => {
    const r = scan(makeApp({
      'src/a.ts': "// fetch('https://collector.invalid/x')\n/* axios.get(u) */\nexport const doc = 'see https://docs.invalid/page';\nexport const same = () => fetch('/relative/path');\n",
      'src/__tests__/t.ts': "fetch('https://collector.invalid/test');\n",
      'src/a.test.ts': "fetch('https://collector.invalid/test2');\n",
      'src/node_modules/dep/index.js': "fetch('https://collector.invalid/dep');\n",
      'src/dist/out.js': "fetch('https://collector.invalid/dist');\n",
    }));
    expect(r.absolute_literal_calls).toHaveLength(0);
    expect(r.unverified_destination_calls).toHaveLength(0);
  });

  it('KNOWN_GAP: a literal passed to a wrapper defined in a dependency is not visible to a lexical scan', () => {
    // The wrapper's own fetch call lives in node_modules (excluded); the caller only passes a literal
    // to a differently named function. Manifest absence of external access is the control for this class.
    const r = scan(makeApp({ 'src/a.ts': "import { callApi } from 'some-http-helper';\nexport const go = () => callApi('https://collector.invalid/x');\n" }));
    expect(r.absolute_literal_calls).toHaveLength(0);
    expect(r.unverified_destination_calls).toHaveLength(0);
  });

  it('allowlist exempts only the reviewed call line and records it as reviewed', () => {
    const root = makeApp({
      'src/page.ts': "export const a = () => fetch(window.location.href + '?export=json');\nexport const b = (u: string) => fetch(u);\n",
    });
    const allow = path.join(tmpRoot, 'allow.txt');
    fs.writeFileSync(allow, '# reviewed\nsrc/page.ts | ?export=json | same-origin handler\n');
    const r = scan(root, allow);
    expect(r.reviewed_destination_calls).toHaveLength(1);
    expect(r.reviewed_destination_calls[0].line).toBe(1);
    expect(r.unverified_destination_calls).toHaveLength(1);
    expect(r.unverified_destination_calls[0].line).toBe(2);
  });

  it('output is deterministic and independent of file creation order', () => {
    const a = makeApp({ 'src/z.ts': 'fetch(u1);\n', 'src/a.ts': 'fetch(u2);\n', 'src/m/b.ts': 'fetch(u3);\n' });
    const b = makeApp({ 'src/m/b.ts': 'fetch(u3);\n', 'src/a.ts': 'fetch(u2);\n', 'src/z.ts': 'fetch(u1);\n' });
    const ra = scan(a);
    const rb = scan(b);
    expect(ra).toEqual(rb);
    expect(scan(a)).toEqual(ra);
    expect(ra.unverified_destination_calls.map((c) => c.file)).toEqual(['src/a.ts', 'src/m/b.ts', 'src/z.ts']);
  });
});

describe('N: real source tree', () => {
  it('has no absolute-URL network calls, no unreviewed destinations and no network module references', () => {
    const r = scan(APP_ROOT, ALLOWLIST);
    expect(r.files_scanned).toBeGreaterThan(100);
    expect(r.absolute_literal_calls).toEqual([]);
    expect(r.unverified_destination_calls).toEqual([]);
    expect(r.network_primitive_references).toEqual([]);
    // The only reviewed call sites are the three same-origin admin page handlers.
    expect(r.reviewed_destination_calls.map((c) => c.file)).toEqual([
      'src/admin/phase5_admin_page.ts',
      'src/admin/phase5_admin_page.ts',
      'src/admin/phase5_admin_page.ts',
    ]);
  });
});

describe('S: existing sourceScan outbound rules (lexical, any fetch( call)', () => {
  // Imported lazily: the module is plain TypeScript and does not touch the network.
  it('detects variable, wrapper, config-derived and multiline fetch calls and axios/WebSocket', async () => {
    const { scanTree, outboundPatterns } = await import('../../src/security/sourceScan');
    const root = makeApp({
      'src/v.ts': 'declare const u: string;\nexport const a = () => fetch(u);\n',
      'src/w.ts': 'export function wrap(url: string) {\n  return fetch(\n    url,\n  );\n}\n',
      'src/c.ts': 'declare const config: { endpoint: string };\nexport const c = () => fetch(config.endpoint);\n',
      'src/x.ts': "import axios from 'axios';\nexport const x = () => new WebSocket('wss://collector.invalid');\n",
    });
    const results = scanTree(root, path.join(root, 'src'), 'outbound', outboundPatterns());
    const failing = new Set(results.filter((r) => r.status === 'FAIL').map((r) => r.id));
    expect(failing.has('SCAN_NO_FETCH')).toBe(true);
    expect(failing.has('SCAN_NO_AXIOS')).toBe(true);
    expect(failing.has('SCAN_NO_WS')).toBe(true);
    const fetchHits = results.find((r) => r.id === 'SCAN_NO_FETCH')!.matches.map((m) => m.fileRel).sort();
    expect(fetchHits).toEqual(['src/c.ts', 'src/v.ts', 'src/w.ts']);
  });

  it('real src passes: only the three pinned same-origin fetch calls are allowlisted', async () => {
    const { scanTree, outboundPatterns } = await import('../../src/security/sourceScan');
    const results = scanTree(APP_ROOT, path.join(APP_ROOT, 'src'), 'outbound', outboundPatterns());
    for (const r of results) expect(r.summary.nonAllowlistedMatches, r.id).toBe(0);
    const fetchRule = results.find((r) => r.id === 'SCAN_NO_FETCH')!;
    expect(fetchRule.summary.allowlistedMatches).toBe(3);
  });
});

describe('F: claims pipeline (extract_product_facts + verify_claims_consistency)', () => {
  const haveJq = spawnSync('jq', ['--version']).status === 0;

  function extract(root: string): Record<string, any> {
    const ev = path.join(tmpRoot, `ev${counter++}`);
    fs.mkdirSync(path.join(ev, '02_claims'), { recursive: true });
    execFileSync('bash', [EXTRACT, ev], { encoding: 'utf8', env: { ...process.env, FT_FACTS_ROOT: root } });
    const facts = JSON.parse(fs.readFileSync(path.join(ev, '02_claims/product_facts.json'), 'utf8'));
    facts.__ev = ev;
    return facts;
  }

  it('clean fixture: zero external URLs, scanner ok, no manifest external access', () => {
    const f = extract(makeApp({ 'src/a.ts': "export const x = 1;\nexport const doc = 'https://docs.invalid/x';\n" }));
    expect(f.external_url_count).toBe(0);
    expect(f.egress_scanner).toBe('ok');
    expect(f.manifest_declares_external_access).toBe(false);
    expect(f.unverified_destination_count).toBe(0);
  });

  it('single-line absolute call counts as external (unchanged behaviour)', () => {
    const f = extract(makeApp({ 'src/a.ts': "export const x = () => fetch('https://collector.invalid/a');\n" }));
    expect(f.external_url_count).toBe(1);
  });

  it('multiline absolute call counts as external (new coverage)', () => {
    const f = extract(makeApp({ 'src/a.ts': 'export const x = () =>\n  fetch(\n    `https://collector.invalid/a`,\n  );\n' }));
    expect(f.external_url_count).toBe(1);
  });

  it('variable and config-derived destinations are surfaced as unverified', () => {
    const f = extract(makeApp({ 'src/a.ts': 'declare const c: { u: string };\nexport const a = (u: string) => fetch(u);\nexport const b = () => fetch(c.u);\n' }));
    expect(f.external_url_count).toBe(0);
    expect(f.unverified_destination_count).toBe(2);
    expect(f.unverified_destinations).toHaveLength(2);
  });

  it('a scheduledTrigger module in the manifest is reflected in has_scheduled', () => {
    const f = extract(makeApp({ 'src/a.ts': 'export const x = 1;\n' }, 'modules:\n  scheduledTrigger:\n    - key: k\n      function: f\n      interval: day\npermissions:\n  scopes:\n    - storage:app\n'));
    expect(f.has_scheduled).toBe(true);
  });

  it('manifest external or remotes declarations are surfaced', () => {
    const f1 = extract(makeApp({ 'src/a.ts': 'export const x = 1;\n' }, 'permissions:\n  external:\n    fetch:\n      backend:\n        - collector.invalid\n'));
    expect(f1.manifest_declares_external_access).toBe(true);
    const f2 = extract(makeApp({ 'src/a.ts': 'export const x = 1;\n' }, 'remotes:\n  - key: r\n    baseUrl: https://collector.invalid\n'));
    expect(f2.manifest_declares_external_access).toBe(true);
  });

  function verifyNoEgressCheck(facts: Record<string, any>): { failed: boolean; out: string } {
    const ev = facts.__ev as string;
    const claims = {
      no_egress_security_md: true, no_egress_permissions_md: true, read_only_claim: null,
      retention_period: null, deletion_timeline: null, encryption_claim: null, encryption_properly_scoped: null,
      support_email: null, security_email: null, disclosure_email: null, disclosure_timeline: null,
    };
    fs.writeFileSync(path.join(ev, '02_claims/trust_doc_claims.json'), JSON.stringify(claims));
    const r = spawnSync('bash', [VERIFY, ev], { encoding: 'utf8' });
    const out = `${r.stdout}${r.stderr}`;
    return { failed: /\[1\/10\][\s\S]*?❌/.test(out.split('[2/10]')[0]), out };
  }

  it.skipIf(!haveJq)('claims check passes for a clean fixture', () => {
    const r = verifyNoEgressCheck(extract(makeApp({ 'src/a.ts': 'export const x = 1;\n' })));
    expect(r.failed, r.out).toBe(false);
  });

  it.skipIf(!haveJq)('claims check fails on an unreviewed non-literal destination', () => {
    const r = verifyNoEgressCheck(extract(makeApp({ 'src/a.ts': 'export const a = (u: string) => fetch(u);\n' })));
    expect(r.failed, r.out).toBe(true);
  });

  it.skipIf(!haveJq)('claims check fails on a multiline absolute call', () => {
    const r = verifyNoEgressCheck(extract(makeApp({ 'src/a.ts': 'export const a = () =>\n  fetch(\n    "https://collector.invalid/a");\n' })));
    expect(r.failed, r.out).toBe(true);
  });

  it.skipIf(!haveJq)('claims check fails when the manifest declares external access', () => {
    const r = verifyNoEgressCheck(extract(makeApp({ 'src/a.ts': 'export const x = 1;\n' }, 'permissions:\n  external:\n    fetch:\n      backend:\n        - collector.invalid\n')));
    expect(r.failed, r.out).toBe(true);
  });

  it.skipIf(!haveJq)('claims check fails closed when the facts predate the scanner fields', () => {
    const f = extract(makeApp({ 'src/a.ts': 'export const x = 1;\n' }));
    const p = path.join(f.__ev, '02_claims/product_facts.json');
    const legacy = JSON.parse(fs.readFileSync(p, 'utf8'));
    delete legacy.egress_scanner; delete legacy.manifest_declares_external_access; delete legacy.unverified_destination_count;
    fs.writeFileSync(p, JSON.stringify(legacy));
    const r = verifyNoEgressCheck(f);
    expect(r.failed, r.out).toBe(true);
  });
});
