#!/usr/bin/env node
// Scripted, deterministic NON-PRODUCTION variant build.
//   node tools/variants/build_variant.mjs --variant <name> --env <development|staging> --app-id <ari:cloud:ecosystem::app/UUID of a SEPARATE registered non-production app> --out <new empty dir outside this checkout's src/>
// What it does: stages a copy of the deployable tree with the variant manifest (app id replaced), stages variants/**/*.ts as a SIBLING of src/ (adapter relative imports resolve), applies the variant OVERLAY (variants/<name>/overlay.json: replaces only the allow-listed shell wiring module(s) in the STAGED tree), records digests, writes an UNSIGNED approval DRAFT.
// What it never does: deploy, install, call forge, call the network, edit manifest.yml / src / dist, sign anything, run for a production environment or a production/shipped app id.
// Deterministic: no timestamps, sorted traversal, the build id is a hash of the recorded inputs. Requires a built gadget (src/gadget-ui/dist: run `npm run build:gadget` first) and a clean checkout.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync, copyFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { refusals, sha256, manifestDelta, withAppId, overlayRefusals, applyPatches } from './variant_guard.mjs';

const APP = resolve(new URL('../..', import.meta.url).pathname);
const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined; };
const walk = (d, skip = () => false) => readdirSync(d).sort().flatMap((n) => { const p = join(d, n); if (skip(p)) return []; return statSync(p).isDirectory() ? walk(p, skip) : [p]; });
const posix = (p) => p.split(sep).join('/');

export function assetsDigest(distDir) {   // the release-guard method: sha256 over, for each file under dist sorted, relpath(posix) \0 sha256(file) \n
  const h = createHashFn(); for (const f of walk(distDir)) h.update(`${posix(relative(distDir, f))}\0${sha256(readFileSync(f))}\n`); return h.digest('hex');
}
import { createHash } from 'node:crypto';
const createHashFn = () => createHash('sha256');

export function build({ variant, env, appId, out, processEnv = process.env, appDir = APP, distDir = join(appDir, 'src/gadget-ui/dist'), git = (a) => execFileSync('git', a, { cwd: appDir, encoding: 'utf8' }).trim() }) {
  const registry = JSON.parse(readFileSync(join(appDir, 'tools/variants/variants.json'), 'utf8'));
  const shipped = readFileSync(join(appDir, registry.shippedManifest), 'utf8');
  const v = registry.variants[variant]; const variantText = v ? readFileSync(join(appDir, v.manifest), 'utf8') : undefined;
  const outAbs = out ? resolve(out) : '';
  let outDirState = 'EMPTY'; if (!out) outDirState = 'NOT_GIVEN'; else if (existsSync(outAbs) && readdirSync(outAbs).length) outDirState = 'NOT_EMPTY'; else if (outAbs === appDir || outAbs.startsWith(appDir + sep + 'src') || outAbs.startsWith(appDir + sep + 'variants')) outDirState = 'INSIDE_SOURCE_TREE';
  const refused = refusals({ registry, variant, env, appId, processEnv, outDirState, shippedManifest: shipped, variantManifest: variantText });
  const readRel = (r) => { try { return readFileSync(join(appDir, r), 'utf8'); } catch { return undefined; } };
  let overlay = null;
  if (v && v.overlay) { try { overlay = JSON.parse(readFileSync(join(appDir, v.overlay), 'utf8')); } catch { refused.push('OVERLAY_UNREADABLE'); } if (overlay) refused.push(...overlayRefusals({ registry, variant, overlay, read: readRel })); }
  if (refused.length) return { ok: false, refused };
  const dist = distDir;
  if (!existsSync(join(dist, 'index.html')) || !existsSync(join(dist, 'app.js'))) return { ok: false, refused: ['GADGET_DIST_MISSING (run npm run build:gadget)'] };
  if (git(['status', '--porcelain', '-uno'])) return { ok: false, refused: ['CHECKOUT_NOT_CLEAN'] };
  const sourceSha = git(['rev-parse', 'HEAD']);
  const appIdUuid = appId.split('/')[1];
  mkdirSync(outAbs, { recursive: true });
  const stage = join(outAbs, 'app'); mkdirSync(stage, { recursive: true });
  const copy = (rel) => { const to = join(stage, rel); mkdirSync(join(to, '..'), { recursive: true }); copyFileSync(join(appDir, rel), to); };
  const skip = (p) => { const r = posix(relative(appDir, p)); return r.includes('node_modules') || r.endsWith('.test.ts') || r.includes('/__tests__/') || r.startsWith('src/gadget-ui/package') || r.startsWith('src/gadget-ui/dist'); };
  const files = [...walk(join(appDir, 'src'), skip).map((f) => posix(relative(appDir, f))), 'package.json', 'package-lock.json', 'tsconfig.json'];
  for (const f of files) copy(f);
  const distFiles = walk(dist).map((f) => posix(join('src/gadget-ui/dist', relative(dist, f)))); for (const f of walk(dist)) { const to = join(stage, 'src/gadget-ui/dist', relative(dist, f)); mkdirSync(join(to, '..'), { recursive: true }); copyFileSync(f, to); }
  files.push(...distFiles);
  const manifestOut = withAppId(variantText, appId); writeFileSync(join(stage, 'manifest.yml'), manifestOut);
  // variants/**/*.ts (not the overlay sources and not manifests) are staged next to src/, so `../../src/...` imports inside the adapters resolve in the staged tree.
  const variantFiles = existsSync(join(appDir, 'variants')) ? walk(join(appDir, 'variants'), (p) => posix(relative(appDir, p)).includes('/overlay')).map((f) => posix(relative(appDir, f))).filter((r) => r.endsWith('.ts')) : [];
  for (const f of variantFiles) copy(f);
  files.push(...variantFiles);
  // GENERATED variant configuration (trusted provenance): written into the STAGED tree only. The caller of a probe can never choose it.
  if (v.generated) {
    const g = v.generated; const scopes = (/^\s{2}scopes:\n((?:\s{4}- .+\n)+)/m.exec(manifestOut)?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*- /, '').trim()).filter(Boolean).sort();
    const impl = sha256(v.adapters.filter((a) => a !== g.file).sort().map((a) => `${a}\0${sha256(readFileSync(join(appDir, a)))}\n`).join(''));
    writeFileSync(join(stage, g.file), `/* GENERATED by tools/variants/build_variant.mjs: do not edit. */\nexport const S0_BUILD = ${JSON.stringify({ schema: 'ft.s0-build/1', label: g.label, variant, environment: env, appId: appIdUuid, implSha256: impl, scopesSha256: sha256(scopes.join('\n')) })} as const;\n`);
  }
  // Optional administrator console (a static Custom UI resource bundled from plain JS with the Forge bridge); staged beside the app, never into src/.
  if (v.console) {
    let esbuild; for (const base of ['src/gadget-ui/package.json', 'package.json']) { try { esbuild = createRequire(join(appDir, base))('esbuild'); break; } catch { /* try the next resolution root */ } } if (!esbuild) return { ok: false, refused: ['CONSOLE_BUNDLER_UNAVAILABLE'] };
    const outDir = join(stage, v.console.outDir); mkdirSync(outDir, { recursive: true });
    try { esbuild.buildSync({ entryPoints: [join(appDir, v.console.entry)], bundle: true, format: 'iife', platform: 'browser', outfile: join(outDir, 'app.js'), nodePaths: [join(appDir, 'src/gadget-ui/node_modules'), join(appDir, 'node_modules')], logLevel: 'silent' }); } catch { return { ok: false, refused: ['CONSOLE_BUNDLE_FAILED'] }; }
    copyFileSync(join(appDir, v.console.html), join(outDir, 'index.html')); files.push(posix(join(v.console.outDir, 'app.js')), posix(join(v.console.outDir, 'index.html')));
  }
  const adapterRecords = v.adapters.map((a) => ({ path: a, sha256: sha256(readFileSync(join(appDir, a))) }));
  const overlayRecords = [];
  if (overlay) {
    const stagedText = (r) => readFileSync(join(stage, r), 'utf8');
    for (const sh of overlay.shims) {   // shipped module kept as <name>.base.ts, the variant's own module takes its place
      const before = stagedText(sh.to); writeFileSync(join(stage, sh.keepOriginalAs), before); writeFileSync(join(stage, sh.to), readFileSync(join(appDir, sh.from)));
      files.push(sh.keepOriginalAs); overlayRecords.push({ kind: 'shim', target: sh.to, keptAs: sh.keepOriginalAs, source: sh.from, shippedSha256: sha256(before), stagedSha256: sha256(readFileSync(join(stage, sh.to))) });
    }
    for (const file of [...new Set(overlay.patches.map((p) => p.file))]) {
      const before = stagedText(file); const mine = overlay.patches.filter((p) => p.file === file); writeFileSync(join(stage, file), applyPatches(before, mine));
      overlayRecords.push({ kind: 'patch', target: file, patches: mine.length, shippedSha256: sha256(before), stagedSha256: sha256(stagedText(file)) });
    }
  }
  const delta = manifestDelta(shipped, variantText);
  const record = {
    schema: 'firsttry.variant_build/1', variant, environment: env, nonProduction: true, deployed: false, signed: false,
    sourceSha, shippedManifestSha256: sha256(shipped), variantManifestSha256: sha256(variantText), outputManifestSha256: sha256(manifestOut), outputAppId: appId,
    manifestAddedLines: delta.added.filter((l) => l.trim() && !l.trim().startsWith('#')), assetsSha256: assetsDigest(dist),
    stagedFilesSha256: sha256(files.map((f) => `${f}\0${sha256(readFileSync(join(stage, f)))}\n`).join('')), stagedFileCount: files.length, adapters: adapterRecords, overlay: overlayRecords, wires: overlay ? overlay.wires : [],
    adaptersWired: overlayRecords.length > 0, changes: v.changes, doc: v.doc,
  };
  record.buildId = sha256(JSON.stringify(record)).slice(0, 32);
  writeFileSync(join(outAbs, 'VARIANT_BUILD.json'), JSON.stringify(record, null, 2) + '\n');
  const draft = { DRAFT_UNSIGNED: true, notice: 'DRAFT ONLY. Not an approval, not signed, creates no authority. The owner completes and signs it in the release-guard repository; this build never deploys.', applicationSha: sourceSha, target: 'variant', appId: appIdUuid, environment: env, assetsSha256: record.assetsSha256, manifestPath: 'manifest.yml (staged variant)', manifestSha256: record.outputManifestSha256, variant, buildId: record.buildId, approvedBy: '[FILL: owner]', approvedAt: '[FILL: ISO-8601]', productionReleaseApproved: false };
  writeFileSync(join(outAbs, 'approval.draft.UNSIGNED.json'), JSON.stringify(draft, null, 2) + '\n');
  return { ok: true, record, out: outAbs };
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const r = build({ variant: arg('--variant'), env: arg('--env'), appId: arg('--app-id'), out: arg('--out') });
  if (!r.ok) { console.error(`[VARIANT_BUILD] REFUSED: ${r.refused.join(', ')}`); process.exit(2); }
  console.log(`[VARIANT_BUILD] OK variant=${r.record.variant} env=${r.record.environment} buildId=${r.record.buildId} out=${r.out} (not deployed, not signed)`);
}
