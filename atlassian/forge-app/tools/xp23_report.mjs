#!/usr/bin/env node
// XP23 Option C: owner-run, zero-cost, offline pipeline. Marketplace export files -> validated append-only store (local directory) -> static report.
// Usage: node tools/xp23_report.mjs <exportsDir> <storeDir> <out.html> --now <ISO-UTC> [--max-age-days N] [--scope vendor|test]
// No network, no credential, no clock (--now is required). Exports use schema firsttry-marketplace-export/1 (see src/domain/platform/marketplaceIngest.ts).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i > -1 ? args[i + 1] : d; };
const [exportsDir, storeDir, outFile] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const now = opt('now'); const scope = opt('scope', 'vendor'); const maxAgeDays = Number(opt('max-age-days', '14'));
const die = (m) => { console.error('XP23_REPORT_REFUSED: ' + m); process.exit(2); };
if (!exportsDir || !storeDir || !outFile) die('usage: <exportsDir> <storeDir> <out.html> --now <ISO-UTC>');
if (!now || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(now)) die('--now must be an ISO UTC timestamp (the tool has no clock)');
if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) die('--max-age-days must be positive');

// Compile only the pure platform modules (and what they import) to CommonJS in a temp dir; the repo is not modified.
const tmp = mkdtempSync(join(ROOT, 'node_modules', '.xp23-')); // inside node_modules so compiled modules resolve the repo's dependencies (e.g. ajv)
try {
  const tsc = join(ROOT, 'node_modules/typescript/bin/tsc');
  const entry = ['marketplaceCommandCentre', 'marketplaceIngest'].map((n) => join(ROOT, 'src/domain/platform', n + '.ts'));
  try { execFileSync(process.execPath, [tsc, ...entry, '--outDir', tmp, '--rootDir', join(ROOT, 'src'), '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck', '--strict', '--moduleResolution', 'node'], { stdio: 'pipe' }); } catch (e) { die('compile failed: ' + String(e.stdout || e.message).slice(0, 400)); }
  const req = createRequire(join(tmp, 'x.js'));
  const cc = req(join(tmp, 'domain/platform/marketplaceCommandCentre.js')); const ing = req(join(tmp, 'domain/platform/marketplaceIngest.js'));

  // File-backed KvPort: one JSON file per key (key characters are mapped to a safe file name); the store keeps validating, append-only semantics.
  mkdirSync(storeDir, { recursive: true });
  const fileOf = (k) => join(storeDir, createHash('sha256').update(k).digest('hex') + '.json');
  const kv = {
    get: async (k) => (existsSync(fileOf(k)) ? JSON.parse(readFileSync(fileOf(k), 'utf8')) : undefined),
    set: async (k, v) => { writeFileSync(fileOf(k), JSON.stringify(v)); },
    delete: async (k) => { if (existsSync(fileOf(k))) rmSync(fileOf(k)); },
  };
  const store = cc.createDurableMetricsStore(kv, scope);

  const files = readdirSync(exportsDir).filter((f) => f.endsWith('.json') && statSync(join(exportsDir, f)).isFile()).sort();
  const results = [];
  for (const f of files) {
    const text = readFileSync(join(exportsDir, f), 'utf8');
    const contentRef = 'sha256:' + createHash('sha256').update(text).digest('hex');
    const parsed = ing.ingestMarketplaceExport(text, { observedAtUtc: now, contentRef });
    if (!parsed.ok) { results.push(`REJECTED ${f}: ${parsed.errors.join(',')}`); continue; }
    const r = await store.appendAll(parsed.value);
    results.push(r.ok ? `INGESTED ${f}: ${r.value} record(s)` : `REJECTED ${f}: ${r.errors.join(',')}`);
  }
  const view = cc.renderCommandCentre(await store.latest(), now, maxAgeDays * 86_400_000);
  writeFileSync(outFile, cc.renderStaticReportHtml(view, now));
  console.log(results.join('\n') + `\nreport written: ${outFile}\n${view.totals}`);
  if (results.some((r) => r.startsWith('REJECTED'))) process.exitCode = 1;
} finally { rmSync(tmp, { recursive: true, force: true }); }
