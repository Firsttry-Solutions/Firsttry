// One command that detects (default) or refreshes (--write) EVERYTHING derived from the lockfiles: the package-lock baseline hash, both SBOMs and the licence inventory.
// Run before submission: `npm run check:lock-derived` (offline, deterministic, exit 1 on drift with the exact remedy). The pinned gates themselves are unchanged and still run in CI.
// usage: node tools/procurement/lock_derived.mjs [--write] [--app <dir>]
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SBOM_TARGETS, renderSbom } from './gen_sbom.mjs';
import { INVENTORY_OUT, renderInventory } from './gen_licences.mjs';
import { sha256 } from './lock_lib.mjs';

export const BASELINE = 'docs/evidence/baselines/package-lock.json.sha256';
export const SITE_BASELINE = 'site/evidence/baselines/package-lock.json.sha256';   // public copy shown on the evidence pages
const read = (app, p) => readFileSync(join(app, p), 'utf8');

/** The derived files that should exist for the lockfiles in `app`: path -> expected content. */
export function expectedDerived(app) {
  const policy = JSON.parse(read(app, 'tools/procurement/licence_policy.json'));
  const out = new Map();
  const line = `${sha256(readFileSync(join(app, 'package-lock.json')))}  package-lock.json\n`;
  out.set(BASELINE, line); out.set(SITE_BASELINE, line);
  for (const t of SBOM_TARGETS) out.set(t.out, renderSbom(read(app, t.lock), { note: t.note }));
  out.set(INVENTORY_OUT, renderInventory((l) => read(app, l), policy));
  return out;
}
export function driftOf(app) {
  const drift = [];
  for (const [path, want] of expectedDerived(app)) { let have = null; try { have = read(app, path); } catch { /* absent */ } if (have !== want) drift.push(path); }
  return drift;
}
export function refresh(app) { for (const [path, want] of expectedDerived(app)) writeFileSync(join(app, path), want); }

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const i = process.argv.indexOf('--app'); const app = resolve(i > 0 ? process.argv[i + 1] : new URL('../..', import.meta.url).pathname);
  if (process.argv.includes('--write')) { refresh(app); console.log('[LOCK-DERIVED] refreshed baseline, SBOMs and licence inventory'); process.exit(0); }
  const drift = driftOf(app);
  if (drift.length === 0) { console.log('[LOCK-DERIVED] OK: baseline, SBOMs and licence inventory match the lockfiles'); process.exit(0); }
  console.error(`[LOCK-DERIVED] STALE: ${drift.join(', ')}\n[LOCK-DERIVED] The lockfile changed but these generated files were not refreshed. Run: npm run refresh:lock-derived  (then review the diff and commit it with the lockfile)`);
  process.exit(1);
}
