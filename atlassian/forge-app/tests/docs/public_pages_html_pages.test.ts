/**
 * public_pages_html_pages.test.ts
 *
 * The customer-facing privacy, security, support and vulnerability-disclosure experience is static HTML
 * at stable URLs, built on one shared brand stylesheet. These tests pin the structure, the accessibility
 * basics, the wording rules (no acknowledgement or response-time target, no retention promise of our own,
 * Atlassian retention only as Atlassian documentation) and the static-page policy of the builder.
 * The negative controls build throw-away repositories and expect the validator to refuse each violation.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const DOCS = path.join(REPO_ROOT, 'docs');
const MODULE = path.join(REPO_ROOT, 'tools/pages/public_docs_bundle.mjs');

let mod: any;
const tmpDirs: string[] = [];
beforeAll(async () => { mod = await import(pathToFileURL(MODULE).href); });
afterAll(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

const manifest = JSON.parse(fs.readFileSync(path.join(DOCS, 'public-docs-allowlist.json'), 'utf8'));
const read = (rel: string) => fs.readFileSync(path.join(DOCS, rel), 'utf8');
const codes = (errors: string[]) => errors.map((e) => e.split(':')[0]);
const STABLE = ['privacy.html', 'security.html', 'support.html', 'vulnerability-disclosure.html'];
const FULL_PAGES = [...STABLE, 'index.html', 'terms.html'];
const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ');

function makeRepo(files: Record<string, string>, publish: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pubhtml-'));
  tmpDirs.push(root);
  fs.mkdirSync(path.join(root, 'tools/marketplace/readiness'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'tools/marketplace/readiness/BANNED_CLAIMS.txt'), path.join(root, 'tools/marketplace/readiness/BANNED_CLAIMS.txt'));
  const all: Record<string, string> = { 'index.html': '<html><body>ok</body></html>', ...files };
  for (const [rel, content] of Object.entries(all)) {
    const abs = path.join(root, 'docs', rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  fs.writeFileSync(path.join(root, 'docs/public-docs-allowlist.json'), JSON.stringify({
    schema: 1, hold: false, contact: 'contact.us@opsiq.solutions', base_path: '/Firsttry/',
    allowed_external_hosts: ['atlassian.com', 'developer.atlassian.com'], publish, classification_rules: [],
  }, null, 2));
  return root;
}
const run = (root: string) => mod.validate(root, { requireTracked: false });

describe('stable HTML pages are allowlisted explicitly', () => {
  it('privacy, security, support and vulnerability disclosure exist as .html and are in the allowlist', () => {
    for (const p of STABLE) {
      expect(manifest.publish, p).toContain(p);
      expect(fs.existsSync(path.join(DOCS, p)), p).toBe(true);
    }
    expect(manifest.publish).toContain('assets/site.css');
  });

  it('every pre-existing customer-facing URL is preserved: .md compatibility pages, folder stubs and html stubs', () => {
    for (const rel of ['privacy.md', 'security.md', 'support.md', 'vulnerability-disclosure.md', 'privacy.html', 'support/support.html', 'support/index.html', 'security/index.html', 'privacy/index.html', 'terms/index.html', 'legal/privacy-policy.html', 'legal/service-level-agreement.html', 'terms.html']) {
      expect(manifest.publish, rel).toContain(rel);
    }
  });

  it('each .md compatibility page points to its maintained HTML page and carries current 3.0.0 facts', () => {
    for (const name of ['privacy', 'security', 'support', 'vulnerability-disclosure']) {
      const t = read(`${name}.md`);
      expect(t, name).toContain(`](${name}.html)`);
      expect(t, name).toMatch(/kept only so that older links keep working/);
      expect(t, name).toContain('release 3.0.0');
      expect(t, name).toContain('contact.us@opsiq.solutions');
      expect(t, name).not.toMatch(/2\.14\.0|contact@|firsttry\.(run|solutions)/);
    }
    for (const name of ['privacy', 'security']) {
      const t = text(read(`${name}.md`));
      expect(t, name).toMatch(/does not remove every stored record and can still report completion/);
      expect(t, name).toMatch(/reproduced in synthetic tests only/);
      expect(t, name).toMatch(/Do not rely on it for full erasure/);
    }
  });

  it('folder stubs for /privacy/, /security/, /support/ and /terms/ redirect to the html pages', () => {
    for (const name of ['privacy', 'security', 'support', 'terms']) {
      const t = read(`${name}/index.html`);
      expect(t, name).toContain(`http-equiv="refresh" content="0; url=../${name}.html"`);
      expect(t, name).toContain(`href="../${name}.html"`);
      expect(manifest.publish, name).toContain(`${name}/index.html`);
    }
  });

  it('every URL linked from the live Marketplace listing (privacy, security, support) resolves inside the bundle; /dpa stays absent', () => {
    // Listing link fields: privacyPolicyUrl, publicSecurityPoliciesLink, supportTicketSystemUrl (all /<name>/), and the DPA link (/dpa/).
    const resolves = (urlPath: string) => {
      const rel = urlPath.replace(/^\//, '');
      return manifest.publish.includes(rel) || manifest.publish.includes(`${rel}index.html`) || manifest.publish.includes(rel.replace(/\/$/, '') + '.html');
    };
    for (const u of ['/privacy/', '/security/', '/support/', '/terms/', '/privacy', '/terms', '/support/support.html', '/privacy.md', '/security.md', '/support.md', '/vulnerability-disclosure.md']) expect(resolves(u), u).toBe(true);
    for (const u of ['/dpa/', '/dpa', '/dpa.html', '/dpa/index.html']) expect(resolves(u), u).toBe(false);
    expect(manifest.publish.some((p: string) => /(^|\/)dpa/i.test(p))).toBe(false);
  });

  it('only the four named .md compatibility pages plus the existing guides are published as markdown', () => {
    expect(manifest.publish.filter((p: string) => p.endsWith('.md')).sort()).toEqual([
      'PERMISSIONS_AND_SCOPES.md', 'changelog.md', 'installation.md', 'privacy.md', 'security.md', 'subprocessors.md', 'support.md', 'user-guide.md', 'vulnerability-disclosure.md',
    ]);
  });

  it('no wildcard, directory or glob entries; every entry is an explicit file', () => {
    for (const e of manifest.publish) {
      expect(e).not.toMatch(/[*?[\]{}]|\/$/);
      expect(path.extname(e) !== '' || e === '.nojekyll', e).toBe(true);
    }
  });

  it('the 78 needs-owner documents stay unpublished (77 on main + docs/CONTACTS_VERIFIED.json, the verified-contacts control, which is never published)', () => {
    const rows = mod.classify(REPO_ROOT, { requireTracked: true });
    const needs = rows.filter((r: any) => r.cls === 'NEEDS-OWNER');
    expect(needs.length).toBe(78);
    for (const r of needs) expect(manifest.publish).not.toContain(r.file.replace(/^docs\//, ''));
  });

  it('old support URL keeps working as a redirect stub to the new page', () => {
    for (const rel of ['support/support.html', 'support/index.html']) {
      const t = read(rel);
      expect(t).toMatch(/http-equiv="refresh"[^>]*url=\.\.\/support\.html/);
      expect(t).toContain('href="../support.html"');
    }
    expect(manifest.publish).toContain('privacy.html');
  });

  it('the real bundle validates (links, e-mail, claims, static-page policy) with every file tracked', () => {
    const { errors } = mod.validate(REPO_ROOT, { requireTracked: true });
    expect(errors).toEqual([]);
  });
});

describe('page structure, brand layer and accessibility', () => {
  it.each(FULL_PAGES)('%s: landmarks, language, viewport, skip link, shared stylesheet, text wordmark', (rel) => {
    const t = read(rel);
    expect(t).toMatch(/<html lang="en">/);
    expect(t).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1">/);
    expect(t).toContain('<a class="skip" href="#main">');
    expect(t).toContain('<main id="main"');
    expect(t).toContain('<header class="site-header">');
    expect(t).toContain('<nav aria-label="Primary">');
    expect(t).toContain('href="assets/site.css"');
    expect(t).toContain('FirstTry <span>Evidence</span>');
    expect(t.match(/<h1[ >]/g)?.length).toBe(1);
    expect(t).toContain('mailto:contact.us@opsiq.solutions');
  });

  it.each(FULL_PAGES)('%s: no script, no inline style or handler, no external resource, no logo image', (rel) => {
    const t = read(rel);
    expect(t).not.toMatch(/<script|<style|\sstyle\s*=|\son[a-z]+\s*=|<img|<iframe|@import|<form/i);
    expect(t).not.toMatch(/<link[^>]+href="(https?:)?\/\//i);
    expect(t).not.toMatch(/fonts\.(googleapis|gstatic)|googletagmanager|google-analytics|cdn\./i);
  });

  it('no logo asset is invented: only the CSS file is added under assets/', () => {
    expect(manifest.publish.filter((p: string) => p.startsWith('assets/'))).toEqual(['assets/site.css']);
    expect(manifest.publish.some((p: string) => /\.(png|svg|ico|jpe?g|gif|woff2?|ttf)$/i.test(p))).toBe(false);
  });

  it('CSS defines the brand tokens, dark mode, responsive layout and visible focus; no external references', () => {
    const css = read('assets/site.css');
    for (const c of ['#102B50', '#FFC107', '#445B78', '#F4F6FA', '#DFE4EC']) expect(css).toContain(c);
    expect(css).toContain('prefers-color-scheme: dark');
    expect(css).toMatch(/@media \(max-width/);
    expect(css).toContain(':focus-visible');
    expect(css).not.toMatch(/@import|@font-face|url\(/i);
  });

  it('text and background pairs in the stylesheet meet WCAG AA (4.5:1) in light and dark', () => {
    const lum = (hex: string) => {
      const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const css = read('assets/site.css');
    const light = css.split('@media (prefers-color-scheme: dark)')[0];
    const dark = css.split('@media (prefers-color-scheme: dark)')[1].split('*, *::before')[0];
    const v = (block: string, name: string) => new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(block)![1];
    for (const [mode, block, base] of [['light', light, light], ['dark', dark, light]] as const) {
      const g = (n: string) => { try { return v(block, n); } catch { return v(base, n); } };
      for (const bg of ['bg', 'surface', 'callout-bg']) {
        for (const fg of ['text', 'muted', 'link']) expect(ratio(g(fg), g(bg)), `${mode} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(ratio(g('header-text'), g('header-bg')), `${mode} header`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('wording rules', () => {
  const published = manifest.publish.filter((p: string) => /\.(html|md)$/.test(p));

  it('no published file carries an acknowledgement, response or business-day target', () => {
    for (const rel of published) {
      const t = text(read(rel)).toLowerCase();
      expect(t, rel).not.toMatch(/business days?|working days?|two days|few days/);
      expect(t, rel).not.toMatch(/acknowledg\w*[^.]{0,80}\b(within|in)\s+(\d+|one|two|three|a few|several)\b/);
    }
  });

  it('support and vulnerability disclosure say best effort with no response-time commitment', () => {
    const s = text(read('support.html'));
    expect(s).toMatch(/best-effort basis/);
    expect(s).toMatch(/do not commit to any acknowledgement time or response time/);
    const v = text(read('vulnerability-disclosure.html'));
    expect(v).toMatch(/best-effort basis/);
    expect(v).toMatch(/no commitment about when a report will be acknowledged or answered/);
  });

  it('disclosure policy: bounty statement is accurate and no legal-immunity or no-legal-action promise is made', () => {
    for (const rel of ['vulnerability-disclosure.html', 'vulnerability-disclosure.md']) {
      const t = text(read(rel));
      expect(t, rel).toMatch(/does not currently operate a bounty programme/);
      expect(t, rel).toMatch(/does not grant legal immunity or authorization/);
      expect(t, rel).not.toMatch(/will not pursue legal action|safe harbou?r|legal protection|authorized to test|we authorize/i);
    }
    expect(text(read('vulnerability-disclosure.html'))).not.toMatch(/No bounty or reward is offered/);
  });

  it('the only e-mail address in any published page is the provisional contact', () => {
    for (const rel of published) {
      const emails = read(rel).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
      for (const e of emails) expect(e, rel).toBe('contact.us@opsiq.solutions');
    }
  });

  it('privacy and security state the non-numeric deletion limitation (synthetic reproduction, no customer-site observation)', () => {
    for (const rel of ['privacy.html', 'security.html', 'index.html']) {
      const t = text(read(rel));
      expect(t, rel).toMatch(/does not remove every stored record and can still report completion/);
      expect(t, rel).toMatch(/reproduced in synthetic tests only/);
      expect(t, rel).toMatch(/behaviour on a customer site has not been observed or confirmed/);
      expect(t, rel).toMatch(/Do not rely on it for full erasure/);
    }
  });

  it('28-day and 21-day periods appear only as Atlassian platform documentation, cited, and no vendor retention is claimed', () => {
    const html = read('privacy.html');
    const t = text(html);
    expect(html).toContain('https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/');
    expect(t).toMatch(/Atlassian documents that when an app is uninstalled[^.]*28 days/);
    expect(t).toMatch(/Atlassian documents that a request to recover an app installation must be submitted within 21 days/);
    expect(t).toMatch(/not a FirstTry Solutions retention period or commitment/);
    expect(t).toMatch(/Retention by FirstTry Solutions: none is claimed/);
    for (const rel of published.filter((p: string) => p !== 'privacy.html')) expect(text(read(rel)), rel).not.toMatch(/\b28[- ]days?\b/);
  });

  it('no DPA, certification, pricing, residency, zero-egress or immutability claim on the new pages', () => {
    for (const rel of FULL_PAGES) {
      const t = text(read(rel));
      expect(t, rel).not.toMatch(/\bDPA\b|data processing (agreement|addendum)/i);
      expect(t, rel).not.toMatch(/\bresidency\b|zero[- ]egress|immutab|append-only|tamper[- ]proof|\$\s?\d|per user|per month/i);
      expect(t, rel).not.toMatch(/is (SOC|ISO)[^.]*certified|we are (SOC|ISO)/i);
    }
  });
});

describe('negative controls: static-page policy and response-time targets', () => {
  const page = (inner: string) => `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><main>${inner}</main></body></html>`;
  it.each([
    ['script element', '<script>1</script>', 'HTML_SCRIPT'],
    ['external script', '<script src="https://cdn.example.net/a.js"></script>', 'HTML_SCRIPT'],
    ['javascript: URL', '<a href="javascript:void(0)">x</a>', 'HTML_SCRIPT'],
    ['inline handler', '<a href="index.html" onclick="x()">x</a>', 'HTML_INLINE_HANDLER'],
    ['external stylesheet', '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=X">', 'HTML_EXTERNAL_RESOURCE'],
    ['external image tracker', '<img src="https://t.example.net/p.gif">', 'HTML_EXTERNAL_RESOURCE'],
    ['protocol-relative frame', '<iframe src="//x.example.net/"></iframe>', 'HTML_EXTERNAL_RESOURCE'],
    ['preconnect hint', '<link rel="preconnect" href="x">', 'HTML_PRELOAD_OR_FONT'],
    ['inline style attribute', '<p style="color:red">x</p>', 'HTML_INLINE_STYLE'],
    ['form', '<form action="index.html"></form>', 'HTML_FORM'],
  ])('rejects %s', (_l, inner, code) => {
    const root = makeRepo({ 'p.html': page(inner) }, ['index.html', 'p.html']);
    expect(codes(run(root).errors)).toContain(code);
  });

  it.each([
    ['@import', '@import url("x.css");', 'CSS_IMPORT'],
    ['external url()', 'a{background:url(https://t.example.net/x.png)}', 'CSS_EXTERNAL_URL'],
    ['web font', '@font-face{font-family:X;src:local(X)}', 'CSS_FONT_FACE'],
    ['data url', 'a{background:url(data:image/png;base64,AAAA)}', 'CSS_DATA_OR_SCRIPT_URL'],
  ])('rejects CSS %s', (_l, css, code) => {
    const root = makeRepo({ 'assets/site.css': css }, ['index.html', 'assets/site.css']);
    expect(codes(run(root).errors)).toContain(code);
  });

  it.each([
    'We aim to acknowledge a message within two business days.',
    'We acknowledge reports within 3 days.',
    'We will acknowledge your report within a few hours.',
    'Replies are sent within 5 working days.',
    'We respond in two days.',
  ])('rejects an acknowledgement or response-time target: %s', (line) => {
    for (const ext of ['md', 'html']) {
      const body = ext === 'md' ? line : page(`<p>${line}</p>`);
      const root = makeRepo({ [`s.${ext}`]: body }, ['index.html', `s.${ext}`]);
      expect(codes(run(root).errors), line).toContain('CLAIM_RESPONSE-TARGET');
    }
  });

  it.each([
    ['response-time target in a compatibility page', 'See [Support](support.html). We acknowledge within two business days.', 'CLAIM_RESPONSE-TARGET'],
    ['retired contact', 'See [Support](support.html). Mail contact@firsttry.run.', 'EMAIL_NOT_ALLOWED'],
    ['broken pointer to the html page', 'See [Support](support-missing.html).', 'LINK_OUTSIDE_BUNDLE'],
    ['SLA claim', 'Our SLA applies.', 'CLAIM_SLA'],
  ])('rejects a bad .md compatibility page: %s', (_l, body, code) => {
    const root = makeRepo({ 'support.md': body, 'support.html': page('<p>x</p>') }, ['index.html', 'support.md', 'support.html']);
    expect(codes(run(root).errors)).toContain(code);
  });

  it('accepts the best-effort wording and a clean stylesheet', () => {
    const ok = page('<p>Support is provided on a best-effort basis. We do not commit to any acknowledgement time or response time.</p>');
    const root = makeRepo({ 's.html': ok, 'assets/site.css': ':root{--a:#102B50}@media (prefers-color-scheme: dark){:root{--a:#FFC107}}' }, ['index.html', 's.html', 'assets/site.css']);
    expect(run(root).errors).toEqual([]);
  });

  it('a .css file with a non-allowlisted extension variant is still refused', () => {
    const root = makeRepo({ 'assets/site.scss': 'a{}' }, ['index.html', 'assets/site.scss']);
    expect(codes(run(root).errors)).toContain('EXTENSION_NOT_ALLOWED');
  });
});
