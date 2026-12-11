/* LOCAL-BROWSER SYNTHETIC - not hosted. Renders the built harness (tests/visual/harness.ts) with preinstalled chromium in light/dark, 320/480/640(200% zoom)/1280 px, per state.
 * Usage: node render_screens.cjs <harnessDir> <outDir> [--update-baseline]. Writes PNGs (deviceScaleFactor 2), a JSON results file, and checks a DOM-structure baseline (tests/visual/baseline/dom_all.json).
 * Not a pixel-regression suite: pixel output depends on host fonts, so only the DOM structure is baselined. */
const { chromium } = require('playwright'); const http = require('http'); const fs = require('fs'); const path = require('path');
const [, , dir, out, flag] = process.argv; fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const srv = http.createServer((q, r) => { const p = path.join(dir, decodeURIComponent(q.url.split('?')[0])); if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(r); });
const STATES = ['loading', 'empty', 'partial', 'success', 'failed', 'licence-expired', 'permission-refused', 'vocabulary', 'controls', 'onboarding'];
const WIDTHS = [[320, 'gadget-320'], [480, 'gadget-480'], [640, 'zoom200-640'], [1280, 'admin-1280']];
(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}/harness.html`;
  const browser = await chromium.launch(process.env.FT_CHROMIUM ? { executablePath: process.env.FT_CHROMIUM } : {}); const results = []; let dom = null;
  for (const scheme of ['light', 'dark']) for (const [w, wl] of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme }); const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    for (const st of STATES) {
      await page.goto(`${base}?state=${st}`); await page.waitForSelector('[data-ft-harness-ready]');
      const m = await page.evaluate(() => ({ mode: document.documentElement.getAttribute('data-color-mode'), overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, hasHeader: !!document.querySelector('[data-ft-wordmark]') }));
      await page.evaluate((label) => { const d = document.createElement('div'); d.textContent = label; d.setAttribute('data-ft-label', '1'); d.className = 'ft-notice'; d.style.cssText = 'padding:4px 8px;border:2px dashed currentColor;margin:0'; document.body.prepend(d); }, 'LOCAL-BROWSER SYNTHETIC - not hosted');
      const f = `${st}__${scheme}__${wl}.png`; await page.screenshot({ path: path.join(out, f), fullPage: true });
      results.push({ state: st, scheme, width: w, label: wl, file: f, mode: m.mode, overflowX: m.overflowX, hasHeader: m.hasHeader });
    }
    if (errors.length) results.push({ errors, scheme, width: w });
    if (scheme === 'light' && w === 1280) { await page.goto(`${base}?state=all`); await page.waitForSelector('[data-ft-harness-ready]');
      dom = await page.evaluate(() => { const walk = (n) => n.nodeType === 3 ? (n.textContent.trim() ? { t: n.textContent.trim() } : null) : n.nodeType === 1 ? { e: n.tagName.toLowerCase(), c: n.getAttribute('class') || undefined, r: n.getAttribute('role') || undefined, s: n.getAttribute('data-ft-evidence-state') || n.getAttribute('data-ft-state') || undefined, k: [...n.childNodes].map(walk).filter(Boolean) } : null; return walk(document.body); }); }
    await ctx.close();
  }
  // keyboard: Tab order + visible focus on the controls page (light + dark)
  const kb = [];
  for (const scheme of ['light', 'dark']) { const ctx = await browser.newContext({ viewport: { width: 480, height: 900 }, colorScheme: scheme }); const page = await ctx.newPage(); await page.goto(`${base}?state=all`); await page.waitForSelector('[data-ft-harness-ready]');
    const seq = []; for (let i = 0; i < 30; i++) { await page.keyboard.press('Tab'); const s = await page.evaluate(() => { const a = document.activeElement; if (!a || a === document.body) return null; const cs = getComputedStyle(a); return { tag: a.tagName.toLowerCase(), text: (a.textContent || a.id || '').trim().slice(0, 30), outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor }; }); if (!s) break; seq.push(s); }
    kb.push({ scheme, seq, allVisibleOutline: seq.every((s) => /solid [1-9]/.test(s.outline)) }); await ctx.close(); }
  await browser.close(); srv.close();
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ label: 'LOCAL-BROWSER SYNTHETIC - not hosted', results, keyboard: kb }, null, 1));
  const bl = path.join(__dirname, 'baseline', 'dom_all.json'); fs.mkdirSync(path.dirname(bl), { recursive: true });
  if (flag === '--update-baseline') { fs.writeFileSync(bl, JSON.stringify(dom, null, 1)); console.log('baseline updated'); }
  else { const same = fs.existsSync(bl) && fs.readFileSync(bl, 'utf8') === JSON.stringify(dom, null, 1); console.log('DOM baseline match:', same); if (!same) process.exitCode = 2; }
  const bad = results.filter((r) => r.overflowX || r.hasHeader === false || r.errors); console.log('shots', results.filter((r) => r.file).length, 'overflow/missing/errors:', JSON.stringify(bad.slice(0, 6)));
})();
