#!/usr/bin/env node
// Local OFFLINE bundler probe for a STAGED variant tree (no network, no forge CLI, no deploy). Stand-in for the Forge bundler: it bundles each manifest handler entry of the staged tree
// with esbuild (resolving @forge/* and every relative import, including `../../variants/...` overlay imports) and type-checks the staged tree with tsc --noEmit.
//   node tools/variants/probe_bundle.mjs --stage <dir containing app/> [--out-json file]
// The stage must live under this app directory (e.g. .variant-probe/<variant>/) so node_modules resolves upward. Exit 0 only with 0 bundle errors and 0 type errors.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const APP = resolve(new URL('../..', import.meta.url).pathname);
export const HANDLER_ENTRIES = ['src/gadget-resolver.ts', 'src/enterprise/scheduled.ts', 'src/enterprise/consumer.ts'];

export function loadEsbuild(appDir = APP) {
  try { return createRequire(join(appDir, 'src/gadget-ui/package.json'))('esbuild'); } catch { try { return createRequire(join(appDir, 'package.json'))('esbuild'); } catch { return null; } }
}

export async function probe({ stageApp, appDir = APP, typecheck = true, markers = [] }) {
  const esbuild = loadEsbuild(appDir);
  if (!esbuild) return { ok: false, unavailable: true, reason: 'ESBUILD_NOT_INSTALLED', entries: [] };
  const entries = [];
  for (const e of HANDLER_ENTRIES) {
    if (!existsSync(join(stageApp, e))) { entries.push({ entry: e, errors: [`ENTRY_MISSING:${e}`], warnings: 0, bytes: 0 }); continue; }
    try {
      const r = await esbuild.build({ entryPoints: [join(stageApp, e)], bundle: true, platform: 'node', format: 'cjs', target: 'node20', write: false, logLevel: 'silent', absWorkingDir: stageApp, outfile: 'out.js' });
      const text = r.outputFiles.map((f) => f.text).join('');   // markers: identifiers expected (or not) in the bundle, so a test can prove which wiring a bundle contains
      entries.push({ entry: e, errors: r.errors.map((m) => m.text), warnings: r.warnings.length, bytes: r.outputFiles.reduce((n, f) => n + f.contents.length, 0), markerHits: markers.filter((m) => text.includes(m)) });
    } catch (err) { entries.push({ entry: e, errors: (err.errors ?? [{ text: String(err.message ?? err) }]).map((m) => m.text), warnings: 0, bytes: 0 }); }
  }
  let tsc = { ran: false, exit: null, errors: 0 };
  if (typecheck) {
    const bin = join(appDir, 'node_modules/.bin/tsc');
    if (!existsSync(bin)) return { ok: false, unavailable: true, reason: 'TSC_NOT_INSTALLED', entries };
    const r = spawnSync(bin, ['--noEmit', '-p', join(stageApp, 'tsconfig.json')], { cwd: stageApp, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`; tsc = { ran: true, exit: r.status, errors: (out.match(/error TS\d+/g) ?? []).length, firstLines: out.split('\n').slice(0, 8) };
  }
  const bundleErrors = entries.reduce((n, e) => n + e.errors.length, 0);
  return { ok: bundleErrors === 0 && (!typecheck || (tsc.exit === 0 && tsc.errors === 0)), bundleErrors, entries, tsc };
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const i = process.argv.indexOf('--stage'); const stage = i > -1 ? resolve(process.argv[i + 1]) : '';
  const app = join(stage, 'app');
  if (!stage || !existsSync(join(app, 'manifest.yml'))) { console.error('[VARIANT_PROBE] --stage must be a variant build output containing app/manifest.yml'); process.exit(2); }
  probe({ stageApp: app }).then((r) => {
    const j = process.argv.indexOf('--out-json'); if (j > -1) writeFileSync(resolve(process.argv[j + 1]), JSON.stringify(r, null, 2) + '\n');
    console.log(`[VARIANT_PROBE] ok=${r.ok} bundleErrors=${r.bundleErrors ?? 'n/a'} tscExit=${r.tsc?.exit ?? 'n/a'} tscErrors=${r.tsc?.errors ?? 'n/a'} entries=${r.entries.map((e) => `${e.entry}:${e.bytes}B/${e.errors.length}err`).join(' ')}`);
    process.exit(r.ok ? 0 : 1);
  });
}
