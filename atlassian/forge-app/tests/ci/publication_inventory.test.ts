/**
 * Publication inventory: unsupported SLA, uptime, compliance, retention and commercial claims cannot enter a RELEASE ARTIFACT.
 * The inventory (docs/release/PUBLICATION_INVENTORY.json) names every surface a customer or reviewer can read; each is checked with the
 * repo's existing claims denylist (tools/claims_denylist.json), and internal/historical material is isolated (never published, never
 * linked from a published surface). The Pages site is already gated by tools/build_pages.sh.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

const APP = path.resolve(__dirname, '..', '..');
const REPO = path.resolve(APP, '..', '..');
const inv = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/release/PUBLICATION_INVENTORY.json'), 'utf8'));
const pack = JSON.parse(fs.readFileSync(path.join(APP, 'tools/pages_pack_manifest.json'), 'utf8'));
const deny = (dir: string) => spawnSync('node', [path.join(APP, 'tools/verify_claims_denylist.mjs'), '--artifact', dir, '--repo-root', REPO], { encoding: 'utf8' });

describe('publication inventory', () => {
  it('lists the three published surfaces and the Pages source of truth exists with its four publish_dirs', () => {
    expect(Object.keys(inv.surfaces).sort()).toEqual(['app_manifest_text', 'marketplace_listing', 'pages_site']);
    expect(fs.existsSync(path.join(REPO, inv.surfaces.pages_site.source_of_truth.split(' ')[0]))).toBe(true);
    expect(pack.publish_dirs).toHaveLength(4);
  });
  it('every Marketplace listing file passes the claims denylist (no SLA, uptime, compliance, retention or commercial-entitlement claims)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-inv-'));
    for (const f of inv.surfaces.marketplace_listing.files) { expect(fs.existsSync(path.join(REPO, f)), f).toBe(true); fs.copyFileSync(path.join(REPO, f), path.join(dir, path.basename(f))); }
    const r = deny(dir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
  it('the manifest title and description shown in Jira pass the claims denylist', () => {
    const m = fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8');
    const lines = [...m.matchAll(/^\s*(?:title|description):\s*(.+)$/gm)].map((x) => x[1]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-inv-m-')); fs.writeFileSync(path.join(dir, 'manifest_text.txt'), lines.join('\n'));
    const r = deny(dir);
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
  it('the denylist itself catches an SLA claim and an uptime claim (negative control)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-inv-n-'));
    fs.writeFileSync(path.join(dir, 'x.md'), 'We guarantee 99.9% uptime and a 4 hour SLA.');
    expect(deny(dir).status).toBe(1);
  });
  it('internal and historical documents are not inside any Pages publish_dir', () => {
    const published = pack.publish_dirs.map((d: string) => path.join(REPO, d) + path.sep);
    for (const f of fs.readdirSync(path.join(REPO, 'docs/marketplace')).filter((n) => /^MARKETPLACE_.*\.md$/.test(n))) {
      const full = path.join(REPO, 'docs/marketplace', f);
      expect(published.some((p: string) => full.startsWith(p)), f).toBe(false);
    }
    expect(published.some((p: string) => p.includes('FirstTry---Audit-Evidence-for-Jira'))).toBe(false);
  });
  it('no published surface links to an internal or historical document', () => {
    const bad = /(docs\/marketplace\/MARKETPLACE_[A-Za-z_]+\.md|submission_packet\/(?!LISTING_COPY)|FirstTry---Audit-Evidence-for-Jira)/;
    const files: string[] = [path.join(REPO, 'docs/marketplace/submission_packet/LISTING_COPY.md')];
    for (const d of pack.publish_dirs) { const walk = (p: string) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, e.name); if (e.isDirectory()) walk(q); else if (/\.(md|html|json)$/.test(e.name)) files.push(q); } }; walk(path.join(REPO, d)); }
    const hits = files.filter((f) => bad.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(REPO, f));
    expect(hits).toEqual([]);
  });
});
