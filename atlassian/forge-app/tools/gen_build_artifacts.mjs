#!/usr/bin/env node
/**
 * gen_build_artifacts.mjs: regenerate, from the repository's OWN generators and without network, the gitignored files that `tsc --noEmit` and `vitest run`
 * need on a clean checkout. Nothing generated is committed (src/build/ and src/gadget-ui/src/build/ are ignored by the root `build/` rule; ui_build_meta.ts and
 * tools/.build_meta.* by this app's .gitignore).
 *
 * Order matters (each generator reads the previous one's output) and is the order of `npm run build:gadget`:
 *   1. tools/build_meta.mjs                  writes tools/.build_meta.{json,sh,env}, src/build/backend_build.ts, src/gadget-ui/src/build/ui_build_meta.json
 *   2. tools/gen_ui_build_meta.mjs           writes src/gadget-ui/src/ui_build_meta.ts (reads tools/.build_meta.json)
 *   3. tools/gen_backend_build_identity.mjs  writes src/build/buildIdentityBackend.gen.ts
 *   4. tools/gen_ui_build_identity.mjs        writes src/gadget-ui/src/build/buildIdentity.gen.ts
 * All four read only `git` (rev-parse, show) and package.json. The UI bundle (src/gadget-ui/dist/app*.js) is NOT generated here: it needs the gadget-ui
 * dependencies (`npm ci`, network) and no tsc or vitest run depends on it (the three tests that look at dist skip when it is absent).
 *
 * Usage: node tools/gen_build_artifacts.mjs [--check]   (--check only verifies that every required file exists; it writes nothing)
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GENERATORS = ['tools/build_meta.mjs', 'tools/gen_ui_build_meta.mjs', 'tools/gen_backend_build_identity.mjs', 'tools/gen_licence_build_config.mjs', 'tools/gen_ui_build_identity.mjs'];
export const REQUIRED_OUTPUTS = [
  'src/build/backend_build.ts',
  'src/build/buildIdentityBackend.gen.ts',
  'src/build/licenceBuild.gen.ts',
  'src/gadget-ui/src/build/ui_build_meta.json',
  'src/gadget-ui/src/build/buildIdentity.gen.ts',
  'src/gadget-ui/src/ui_build_meta.ts',
  'tools/.build_meta.json',
];

const missing = () => REQUIRED_OUTPUTS.filter((f) => !fs.existsSync(path.join(ROOT, f)));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const m = missing();
    if (m.length > 0) { console.error(`[gen:build-artifacts] MISSING: ${m.join(', ')} (run: npm run gen:build-artifacts)`); process.exit(1); }
    console.log('[gen:build-artifacts] all required generated files present');
    process.exit(0);
  }
  const git = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT, encoding: 'utf8' });
  if (git.status !== 0) { console.error('[gen:build-artifacts] FATAL: not inside a git work tree (the generators read the commit SHA and commit time)'); process.exit(1); }
  for (const g of GENERATORS) {
    const r = spawnSync(process.execPath, [path.join(ROOT, g)], { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) { console.error(`[gen:build-artifacts] FAILED: ${g}\n${r.stdout}\n${r.stderr}`); process.exit(r.status ?? 1); }
    console.log(`[gen:build-artifacts] ok ${g}`);
  }
  const m = missing();
  if (m.length > 0) { console.error(`[gen:build-artifacts] FATAL: generators ran but did not produce: ${m.join(', ')}`); process.exit(1); }
  console.log(`[gen:build-artifacts] generated ${REQUIRED_OUTPUTS.length} required files; none is tracked by git`);
}
