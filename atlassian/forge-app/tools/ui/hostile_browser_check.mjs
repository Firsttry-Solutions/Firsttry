#!/usr/bin/env node
// Real-browser check (Chromium): the same hostile values are fed to the legacy dashboard panels (FT_L0_MODE = false) in two builds of the page and the result is compared.
//   OLD = the gadget UI source as it was before the typed display sink (git revision given with --old, default HEAD~1 of the commit that introduced safe_dom: pass it explicitly)
//   NEW = the working tree
// Each hostile value carries a script that sets window.__pwn when it runs (<img onerror>), plus an id that must not appear. Expectation: OLD runs at least one payload (so the check can see an attack),
// NEW runs none and creates no element, handler or id from a value. Run: node tools/ui/hostile_browser_check.mjs --old <rev>; exit 0 only when both expectations hold.
// Needs: Chromium (playwright), the gadget UI's own node_modules (npm ci in src/gadget-ui). It does not touch the network and writes only under the temp directory.
/* global window, document */
import { mkdtempSync, mkdirSync, cpSync, symlinkSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import http from 'node:http';
import { createRequire } from 'node:module';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2); const argv = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const OLD_REV = argv('--old', ''); if (!OLD_REV) { console.error('usage: --old <git revision of the page before the typed sink>'); process.exit(2); }
const run = (c, a, o = {}) => execFileSync(c, a, { encoding: 'utf8', maxBuffer: 1 << 28, ...o });
const TMP = mkdtempSync(join(tmpdir(), 'ft-hostile-'));
const MOCK = join(APP, 'tests', 'support', 'browser', 'bridge_mock.mts');

// -- two source trees: OLD from git, NEW from the working tree; the generated, git-ignored files are copied from the working tree; FT_L0_MODE is switched off in both (legacy panels)
function makeTree(name, rev) {
  const root = join(TMP, name); mkdirSync(root, { recursive: true });
  if (rev) { const tar = join(TMP, `${name}.tar`); run('git', ['-C', APP, 'archive', '--format=tar', '-o', tar, rev, '--', 'src']); run('tar', ['-xf', tar, '-C', root]); }
  else cpSync(join(APP, 'src'), join(root, 'src'), { recursive: true, filter: (s) => !/node_modules|[\\/]dist([\\/]|$)/.test(s) });
  for (const f of run('git', ['-C', APP, 'ls-files', '--others', '--ignored', '--exclude-standard', 'src']).split('\n').filter(Boolean)) if (!/node_modules|[\\/]dist[\\/]/.test(f)) { mkdirSync(dirname(join(root, f)), { recursive: true }); cpSync(join(APP, f), join(root, f)); }
  symlinkSync(join(APP, 'src', 'gadget-ui', 'node_modules'), join(root, 'src', 'gadget-ui', 'node_modules'));
  const main = join(root, 'src', 'gadget-ui', 'src', 'main.ts'); let t = readFileSync(main, 'utf8');
  if (!t.includes('const FT_L0_MODE = true;')) throw new Error(`${name}: FT_L0_MODE line not found`);
  writeFileSync(main, t.replace('const FT_L0_MODE = true;', 'const FT_L0_MODE = false;'));
  return root;
}
async function build(root, name) {
  const gadget = join(root, 'src', 'gadget-ui'); const req = createRequire(join(gadget, 'package.json')); const vite = await import(pathToFileURL(req.resolve('vite')).href);
  const out = join(TMP, `${name}-dist`); const here = process.cwd(); process.chdir(gadget);   // the config's entry ('./index.html') is relative to the working directory
  // The shipped index.html is the L0 layout and has none of the legacy panels' containers (so the legacy path cannot even show anything there). To exercise the legacy code the containers it writes to are
  // added as plain <div id=...> to a copy of the page (every id the legacy code passes to setHTML / setText / getElementById that the page lacks).
  await vite.build({ root: gadget, configFile: join(gadget, 'vite.config.ts'), logLevel: 'error', resolve: { alias: [{ find: '@forge/bridge', replacement: MOCK }] }, build: { outDir: out, emptyOutDir: true } }); process.chdir(here);
  const idx = join(out, 'index.html'); let page = readFileSync(idx, 'utf8'); const src = readFileSync(join(gadget, 'src', 'main.ts'), 'utf8');
  const ids = [...new Set([...src.matchAll(/(?:setHTML|setText|getElementById)\(\s*'([A-Za-z0-9_-]+)'/g)].map((m) => m[1]))].filter((id) => !page.includes(`id="${id}"`));
  console.error(`[${name}] containers added: ${ids.length}; page has body end: ${page.includes("</body>")}`); page = page.replace("</body>", `${ids.map((id) => `<div id="${id}"></div>`).join('')}</body>`); writeFileSync(idx, page);
  return out;
}
const serve = (dir) => new Promise((ok) => { const s = http.createServer((q, r) => { const p = join(dir, decodeURIComponent(q.url.split('?')[0]).replace(/^\/+/, '') || 'index.html'); try { const b = readFileSync(statSync(p).isDirectory() ? join(p, 'index.html') : p); r.setHeader('content-type', p.endsWith('.js') ? 'text/javascript' : p.endsWith('.css') ? 'text/css' : 'text/html'); r.end(b); } catch { r.statusCode = 404; r.end(); } }).listen(0, '127.0.0.1', () => ok(s)); });

// -- hostile values: each runs window.__pwn.push(<tag>) if it is ever parsed as markup
const H = (tag) => `<img src=x onerror="(window.__pwn=window.__pwn||[]).push('${tag}')"><b id="INJ-${tag}">x</b>`;
const SCENARIOS = {
  invokeFailure: { resolvers: { ft_getDashboardState_v1: '__HANG__', getStatusSnapshot: new Error(H('invoke-error')) }, expectTargets: ['invoke-error'] },
  panels: { resolvers: { ft_getDashboardState_v1: '__HANG__', getStatusSnapshot: { envelopeKind: 'FT_DASH_ENVELOPE_V1', status: 'OK', tenantAri: 'ari:x', backendBuild: 'b',
    configVisibility: { metrics: { customFieldCount: H('cv-value') }, issues: [{ metric: 'customFieldCount', reason: H('cv-reason') }] },
    perfSignals: { scheduler: { lastFailureReason: H('perf-reason'), lastDurationMs: 5 }, jiraApi: { requestCount: 1, errorCount: 0, latency: {}, rateLimit: {} } },
    phase4Timeline: { events: [{ id: 'e1', detectedAt: '2026-01-01T00:00:00Z', changeType: H('p4-type'), settingKey: H('p4-key'), description: H('p4-desc'), previousValue: H('p4-prev'), currentValue: H('p4-cur') }], totalEventCount: 1 },
    coverageIncluded: [H('cov-in')], coverageExcluded: [H('cov-ex')], knownDataGaps: [H('cov-gap')], completenessStatus: H('cov-status'), retentionPolicy: { effectiveRuleText: H('cov-ret') },
    checks: [{ name: H('check-name'), status: H('check-status'), lastRunAt: H('check-run') }], checksTotalCount: 30 } },
    expectTargets: ['cv-value', 'cv-reason', 'perf-reason', 'p4-desc', 'cov-in', 'cov-ex', 'cov-gap', 'cov-status', 'cov-ret', 'check-name'] },
  probeSuccess: { resolvers: { ft_getDashboardState_v1: '__HANG__', probe: { ok: true, meta: { backend_build_sha: H('probe-sha'), forge_env: H('probe-env'), probe_nonce: H('probe-nonce'), ts_utc: H('probe-ts'), ui_build_sha: H('probe-ui'), ui_req_id: H('probe-reqid') } } }, after: 'runProbe' },
  probeError: { resolvers: { ft_getDashboardState_v1: '__HANG__', probe: { ok: false, error: { code: H('probe-code'), message: H('probe-msg'), traceId: H('probe-trace') } } }, after: 'runProbe' },
};
// What each of the nine legacy display sites is, and whether this run could reach it. A site that cannot be reached says why (it is then NOT counted as tested here).
const TARGETS = [
  ['operational-status: invocation-failed panel (error message)', 'not reachable: safeInvoke replaces a thrown message with a fixed text before the page sees it', []],
  ['configuration visibility table', 'not reachable: normalizeStatusV1 drops configVisibility, so the branch never has data', []],
  ['performance signals table', 'not reachable: normalizeStatusV1 drops perfSignals', []],
  ['phase 4 timeline', 'not reachable: normalizeStatusV1 drops phase4Timeline', []],
  ['coverage lists, completeness status, retention text', 'reachable', ['cov-in', 'cov-ex', 'cov-gap', 'cov-status', 'cov-ret']],
  ['checks table', 'reachable', ['check-name', 'check-status', 'check-run']],
  ['probe response panel (success)', 'reachable (window.runProbe)', ['probe-sha', 'probe-env']],
  ['probe response panel (error)', 'reachable (window.runProbe)', ['probe-code', 'probe-msg', 'probe-trace']],
  ['seal status block', 'not reachable: the mapper never sets sealed, and the seal button is disabled in this release', []],
];
async function drive(name, dist, chromium) {
  const srv = await serve(dist); const port = srv.address().port; const browser = await chromium.launch(process.env.FT_CHROMIUM ? { executablePath: process.env.FT_CHROMIUM, args: ['--no-sandbox'] } : {}); const results = {};
  for (const [sn, sc] of Object.entries(SCENARIOS)) {
    const page = await browser.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(String(e).slice(0, 160))); if (process.env.FT_DEBUG) page.on('console', (m) => console.error(`[${name}/${sn}] (${m.type()}) ${m.text().slice(0, 300)}`));
    await page.addInitScript(() => { window.__seen = {}; window.__inj = new Set(); window.__hnd = new Set(); const IDS = ['operational-status', 'config-visibility-content', 'perf-signals-content', 'phase4-timeline-content', 'probe-response-panel']; setInterval(() => { for (const id of IDS) { const e = document.getElementById(id); if (e && e.innerHTML && !window.__seen[id]) window.__seen[id] = e.innerHTML.replace(/\s+/g, ' ').slice(0, 200); } if (document.body && document.body.textContent.includes('<img src=x onerror')) window.__txtSeen = true; document.querySelectorAll('[id^="INJ-"]').forEach((e) => window.__inj.add(e.id)); document.querySelectorAll('*').forEach((e) => { for (const a of e.attributes) if (/^on/i.test(a.name)) window.__hnd.add(e.tagName + '.' + a.name); }); }, 20); });
    await page.addInitScript((resolvers) => { window.__FT_RESOLVERS = Object.fromEntries(Object.entries(resolvers).map(([k, v]) => [k, v && v.__err ? new Error(v.__err) : v])); }, Object.fromEntries(Object.entries(sc.resolvers).map(([k, v]) => [k, v instanceof Error ? { __err: v.message } : v])));
    await page.goto(`http://127.0.0.1:${port}/index.html`); await page.waitForTimeout(3000); if (sc.after) { await page.evaluate((fn) => window[fn](), sc.after); await page.waitForTimeout(800); }
    results[sn] = await page.evaluate(() => ({ pwn: window.__pwn || [], injected: [...window.__inj], handlers: [...window.__hnd], calls: window.__FT_CALLS || [], textLen: document.body.innerText.length, seen: window.__seen, textSeen: window.__txtSeen === true }));
    results[sn].errors = errors; await page.close();
  }
  await browser.close(); srv.close(); return results;
}
(async () => {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const out = {}; let ok = true;
  for (const [name, rev] of [['old', OLD_REV], ['new', null]]) { const root = makeTree(name, rev); const dist = await build(root, name); out[name] = await drive(name, dist, chromium); }
  console.log(JSON.stringify(out, null, 1));
  const oldRan = Object.values(out.old).flatMap((r) => r.pwn), newRan = Object.values(out.new).flatMap((r) => [...r.pwn, ...r.injected, ...r.handlers.filter((h) => !/^(BODY|HTML)\./.test(h))]);
  const ranOld = new Set(oldRan);
  console.log('TARGETS (OLD page: did a payload run? NEW page: did anything run or get created?)');
  for (const [name, reach, tags] of TARGETS) console.log(` - ${name}: ${reach}${tags.length ? `; OLD ran ${tags.filter((t) => ranOld.has(t)).length}/${tags.length}` : ''}`);
  const oldInj = Object.values(out.old).flatMap((r) => r.injected);
  console.log(`OLD: payloads that ran = ${JSON.stringify(oldRan)}; injected ids = ${JSON.stringify(oldInj)}`); console.log(`NEW: payloads that ran / injected = ${JSON.stringify(newRan)}`);
  if (oldRan.length === 0 && oldInj.length === 0) { console.log('FAIL: the OLD page showed no effect, so this check cannot see an attack (a check that cannot go red proves nothing)'); ok = false; }
  const reachableTags = TARGETS.filter((t) => t[2].length).flatMap((t) => t[2]); const missed = reachableTags.filter((t) => !ranOld.has(t));
  if (missed.length) { console.log(`FAIL: reachable payloads that did not run in the OLD page (the check cannot see them): ${JSON.stringify(missed)}`); ok = false; }
  if (newRan.length) { console.log('FAIL: the NEW page ran or created something from a value'); ok = false; }
  for (const sn of ['panels', 'probeSuccess', 'probeError']) if (!out.new[sn].textSeen) { console.log(`FAIL: in NEW, scenario ${sn} never showed the hostile value as visible text (the value must be shown, as text)`); ok = false; }
  for (const sn of Object.keys(SCENARIOS)) if (out.new[sn].textLen < 50) { console.log(`FAIL: scenario ${sn} rendered almost nothing in NEW (the page did not run the legacy path)`); ok = false; }
  rmSync(TMP, { recursive: true, force: true }); console.log(ok ? 'RESULT: PASS' : 'RESULT: FAIL'); process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); try { rmSync(TMP, { recursive: true, force: true }); } catch { /* the scratch directory is removed on exit as well */ } process.exit(3); });
