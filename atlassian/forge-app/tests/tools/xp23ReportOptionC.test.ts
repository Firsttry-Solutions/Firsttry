import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { renderStaticReportHtml, renderCommandCentre } from '../../src/domain/platform/marketplaceCommandCentre';

const TOOL = resolve(__dirname, '../../tools/xp23_report.mjs');
const row = (o: object = {}) => ({ platform: 'JIRA_CLOUD', marketplace: 'atlassian', asOfUtc: '2026-12-16T00:00:00Z', genuineActiveInstalls: 12, vendorOrTestInstalls: 3, reviewCount: 4, ratingOutOf5: 4.5, payingOrganisations: null, ...o });
const doc = (records: unknown[]) => JSON.stringify({ schema: 'firsttry-marketplace-export/1', records });

describe('XP23 Option C owner-run pipeline (offline, no network, no credential)', () => {
  it('ingests exports into a file store and writes an escaped report; unknown stays UNKNOWN; a bad export is rejected and nothing from it is stored', () => {
    const d = mkdtempSync(join(tmpdir(), 'xp23t-')); const ex = join(d, 'ex'); mkdirSync(ex);
    writeFileSync(join(ex, 'a.json'), doc([row()])); writeFileSync(join(ex, 'b.json'), doc([row({ marketplace: 'x', genuineActiveInstalls: -1 })]));
    const r = spawnSync('node', [TOOL, ex, join(d, 'store'), join(d, 'r.html'), '--now', '2026-12-17T10:00:00Z'], { encoding: 'utf8' });
    expect(r.status).toBe(1); expect(r.stdout).toContain('INGESTED a.json: 1 record(s)'); expect(r.stdout).toContain('REJECTED b.json');
    const html = readFileSync(join(d, 'r.html'), 'utf8');
    expect(html).toContain('paying orgs UNKNOWN'); expect(html).toContain('genuine installs 12'); expect(html).not.toMatch(/<script/i); expect(html).toContain("default-src 'none'");
    expect(readdirSync(join(d, 'store')).length).toBe(2); // one series + one index; the rejected export wrote nothing
  });
  it('refuses to run without an explicit clock (--now) or with a malformed one', () => {
    const d = mkdtempSync(join(tmpdir(), 'xp23t-')); mkdirSync(join(d, 'ex'));
    for (const extra of [[], ['--now', 'yesterday']]) { const r = spawnSync('node', [TOOL, join(d, 'ex'), join(d, 's'), join(d, 'r.html'), ...extra], { encoding: 'utf8' }); expect(r.status).toBe(2); expect(r.stderr).toContain('XP23_REPORT_REFUSED'); }
  });
  it('the HTML renderer escapes every text field (no markup injection from marketplace names or sources)', () => {
    const view = renderCommandCentre([], '2026-12-17T00:00:00Z', 1);
    const html = renderStaticReportHtml({ ...view, rows: [{ platform: '<img src=x onerror=1>', marketplace: '"><script>1</script>', asOfUtc: 'a', freshness: 'FRESH', source: "x'y", genuineActiveInstalls: '1', reviewCount: '1', rating: '1', payingOrganisations: '1' }], warnings: ['<b>w</b>'] }, '2026-12-17T00:00:00Z');
    expect(html).not.toContain('<img'); expect(html).not.toContain('<script>1'); expect(html).not.toContain('<b>w'); expect(html).toContain('&lt;img src=x onerror=1&gt;');
  });
});
