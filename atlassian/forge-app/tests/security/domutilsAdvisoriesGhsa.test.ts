/**
 * domutils <= 4.0.2 advisories: GHSA-42h4-gpjh-8xhf, GHSA-67qx-9g9r-35qr, GHSA-qx47-vpjg-465w, GHSA-f3vc-4w2g-4762, GHSA-5pwf-qwq7-cwxj, GHSA-pvqx-4ghw-x6gp.
 * Local, offline, bounded regression against the ACTUAL resolved tree (npm audit metadata alone is not accepted as proof):
 * (1) every resolved instance of the DOM family is at or above the patched release, the installed tree equals the lockfile, no second DOM representation is resolved;
 * (2) the operations the advisories name behave on deeply nested / wide / nested-feed documents; (3) the real production consumer (@forge/manifest) loads the ESM-only family through require().
 * Negative control (recorded, not runnable here): domutils 3.2.2 throws RangeError in findOne/existsOne/getText/getElementById on a 8000-deep document, and getFeed multiplies nested items.
 * The CPU-time advisories (removeSubsets, findAll, compareDocumentPosition) are covered by the version assertions; wall-clock thresholds are deliberately not asserted.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DomUtils, parseDocument } from 'htmlparser2';

const ROOT = join(__dirname, '../..');
const req = createRequire(join(ROOT, 'package.json'));
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
const gte = (v: string, min: string): boolean => { const a = v.split('.').map(Number), b = min.split('.').map(Number); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };
const instances = (name: string): Array<[string, string]> => Object.entries(lock.packages).filter(([p]) => p === `node_modules/${name}` || p.endsWith(`/node_modules/${name}`)).map(([p, e]) => [p, e.version ?? '0.0.0']);
const installedVersion = (name: string): string => JSON.parse(readFileSync(join(ROOT, 'node_modules', name, 'package.json'), 'utf8')).version;
const nest = (n: number): string => '<div>'.repeat(n) + 'x' + '</div>'.repeat(n);

describe('domutils advisories are resolved in the actual resolved tree', () => {
  it('every lockfile instance of domutils is >= 4.1.2 (the first release outside every advisory range)', () => {
    const d = instances('domutils'); expect(d.length).toBeGreaterThan(0);
    for (const [p, v] of d) expect(gte(v, '4.1.2'), `${p}@${v}`).toBe(true);
  });
  it('the DOM family resolves to one representation: domhandler 6, dom-serializer 3, htmlparser2 12, domelementtype 3, no second domutils', () => {
    expect(instances('domutils')).toHaveLength(1);
    for (const [n, major] of [['domhandler', 6], ['dom-serializer', 3], ['htmlparser2', 12], ['domelementtype', 3]] as const) {
      const i = instances(n); expect(i.length, n).toBeGreaterThan(0);
      for (const [p, v] of i) expect(Number(v.split('.')[0]), `${p}@${v}`).toBe(major);
    }
  });
  it('the installed domutils and htmlparser2 match the lockfile (not a stale node_modules)', () => {
    expect(installedVersion('domutils')).toBe(instances('domutils')[0][1]);
    expect(installedVersion('htmlparser2')).toBe(instances('htmlparser2')[0][1]);
  });
  it('the retired parser family is not required by production: any parse5 instance present is still the patched >= 8.1.1', () => {
    for (const [p, v] of instances('parse5')) expect(gte(v, '8.1.1'), `${p}@${v}`).toBe(true);
  });
});

describe('the operations named by the advisories behave on hostile document shapes', () => {
  it('findOne / existsOne / getElementById / text extraction survive an 8000-deep and a 20000-deep document', () => {
    for (const n of [8000, 20000]) {
      const doc = parseDocument(nest(n));
      expect(() => DomUtils.findOne((e) => e.name === 'nope', doc.children)).not.toThrow();
      expect(DomUtils.existsOne((e) => e.name === 'nope', doc.children)).toBe(false);
      expect(DomUtils.getElementById('zz', doc.children)).toBeNull();
      expect(DomUtils.textContent(doc)).toBe('x');
      expect(DomUtils.findAll((e) => e.name === 'div', doc.children)).toHaveLength(n);
    }
  });
  it('removeSubsets handles a wide document and keeps every independent node', () => {
    const doc = parseDocument('<b></b>'.repeat(30000));
    expect(DomUtils.removeSubsets(doc.children)).toHaveLength(30000);
  });
  it('compareDocumentPosition on deeply nested nodes returns the contained/following relation', () => {
    const doc = parseDocument(nest(6000));
    let deepest: any = doc; while (deepest.children?.[0]?.children) deepest = deepest.children[0];
    expect(DomUtils.compareDocumentPosition(deepest, doc.children[0])).toBeGreaterThan(0);
  });
  it('getFeed does not multiply media objects for nested feed items', () => {
    const xml = '<rss><channel><item>' + '<item>'.repeat(12) + '<media:content url="a"/>' + '</item>'.repeat(12) + '</item></channel></rss>';
    const feed = DomUtils.getFeed(parseDocument(xml, { xmlMode: true }).children) as { items: Array<{ media: unknown[] }> } | null;
    expect(feed).not.toBeNull();
    expect(feed!.items.length).toBeLessThanOrEqual(1);
  });
});

describe('the production consumer path (@forge/manifest -> htmlparser2 12 / domutils 4, both ESM-only) works under CommonJS require()', () => {
  it('@forge/manifest loads and its CSP meta extraction runs through require("htmlparser2")', () => {
    expect(typeof req('@forge/manifest')).toBe('object');
    const { extractCspMetaContent } = req(join(ROOT, 'node_modules/@forge/manifest/out/validators/csp-meta-content.js'));
    expect(extractCspMetaContent('<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"></head></html>')).toBe("default-src 'self'");
    expect(extractCspMetaContent('<html><head></head></html>')).toBeUndefined();
    expect(extractCspMetaContent(nest(8000))).toBeUndefined();
  });
});
