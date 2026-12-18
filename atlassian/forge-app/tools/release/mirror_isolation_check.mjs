#!/usr/bin/env node
/**
 * mirror_isolation_check.mjs (R77-CONV-11 guard).
 *
 * The legacy mirror tree FirstTry---Audit-Evidence-for-Jira/ is a complete Forge app (own manifest.yml with the same
 * app id, own package.json) frozen as historical evidence. It carries known defects that are deliberately NOT fixed there
 * (R77-CONV-11: array-replacer integrity hash at src/gadget-resolver.ts lines 287 and 443). Nothing supported may build,
 * package, lint, deploy or install it. This check fails when:
 *   1. any supported build, manifest, workflow or tooling file outside the mirror references the mirror directory
 *      (workflows, package.json, manifests, Makefile/Dockerfile/pyproject/MANIFEST.in, tsconfig/vitest/eslint configs,
 *      and scripts under tools/ and scripts/ except the explicitly allowlisted retired/guard scripts);
 *   2. the frozen-notice file inside the mirror is missing or no longer states that the tree is frozen and not to be built or deployed;
 *   3. the mirror's gadget-resolver.ts no longer has the pinned digest (the evidence was edited; an owner decision is required).
 *   4. the mirror's AUTHORITATIVE_SOURCE.md (historical text that told operators to forge deploy from the mirror) lost its
 *      "SUPERSEDED - DO NOT DEPLOY" banner, or the original text below the banner is no longer byte-identical to the pinned original;
 *      or the sibling SUPERSEDED_DEPLOYMENT_INSTRUCTIONS.md is missing.
 * Mentions in documentation, audit evidence and the publication-exclusion inventories are not build paths and are not scanned.
 *
 * Usage (from anywhere): node tools/release/mirror_isolation_check.mjs [--repo <git root>] [--json]
 * Exit: 0 isolated; 1 violation; 2 usage/environment error.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const MIRROR_DIR = 'FirstTry---Audit-Evidence-for-Jira';
export const NOTICE_FILE = `${MIRROR_DIR}/FROZEN_HISTORICAL_NOTICE.md`;
export const FROZEN_FILE = `${MIRROR_DIR}/src/gadget-resolver.ts`;
/** sha256 of the frozen mirror file as preserved (contains the two array-replacer sites, lines 287 and 443). Changing it is an owner decision. */
export const FROZEN_SHA256 = '48bd81a7d4bc358764c73fce39e149ee5162f26ce18076badd29e6d173185399';
export const AUTH_FILE = `${MIRROR_DIR}/AUTHORITATIVE_SOURCE.md`;
export const SUPERSEDED_SIBLING = `${MIRROR_DIR}/SUPERSEDED_DEPLOYMENT_INSTRUCTIONS.md`;
export const BANNER_END = '<!-- END SUPERSEDED BANNER -->\n\n---\n\n';
/** sha256 of the ORIGINAL AUTHORITATIVE_SOURCE.md text (the part below the banner), preserved verbatim. */
export const AUTH_ORIGINAL_SHA256 = 'c6f6f95d44c6ee4fb4bb48705fffcdcffe2390fac70ca132a821fd6a86383b99';
export const NOTICE_REQUIRED = [/frozen/i, /historical/i, /not to be built|must not be built|NOT to be built/i, /deployed/i, /R77-CONV-11/];

/** Files that mention the mirror on purpose and are not build/deploy paths. Each needs a reason; a stale entry (no longer mentions the mirror) fails the check. */
export const ALLOWLIST = [
  { path: 'tools/reviewer_demo/lib/sync_dev_from_vendor.sh', reason: 'retired no-op stub (returns before any code runs; retired body kept for history)' },
  { path: 'atlassian/forge-app/tools/release/mirror_isolation_check.mjs', reason: 'this guard (names the directory it protects)' },
  { path: 'atlassian/forge-app/tools/release/release_consistency_check.mjs', reason: 'release gate that runs this guard (names the directory in its impact map)' },
  { path: 'tools/reviewer_demo/lib/docs_integrity_audit.sh', reason: 'assembles the legacy path as a FORBIDDEN pattern for the reviewer-demo docs audit' },
];

const SCAN_BASENAME = /^(package\.json|package-lock\.json|Makefile|Dockerfile[^/]*|pyproject\.toml|MANIFEST\.in|tsconfig[^/]*\.json|vitest\.config\.[cm]?[jt]s|eslint\.config\.[cm]?[jt]s|\.dockerignore|\.npmrc|requirements[^/]*\.txt|manifest[^/]*\.ya?ml)$/;
const SCRIPT_EXT = /\.(sh|bash|mjs|cjs|js|ts|py|ya?ml)$/;
const SCRIPT_DIR = /^(tools|scripts|atlassian\/forge-app\/(tools|scripts)|\.github\/(scripts|actions))\//;
const WORKFLOW = /^\.github\/workflows\//;
const MAX_BYTES = 4 << 20;

export function isSupportedBuildSurface(rel) {
  if (rel === MIRROR_DIR || rel.startsWith(`${MIRROR_DIR}/`)) return false;
  if (WORKFLOW.test(rel)) return true;
  if (SCAN_BASENAME.test(basename(rel))) return true;
  return SCRIPT_DIR.test(rel) && SCRIPT_EXT.test(rel);
}

const git = (root, ...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 256 << 20 });
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** @returns {{ok: boolean, violations: {rule: string, file: string, detail: string}[], scanned: number, allowlisted: string[]}} */
export function checkMirrorIsolation(root) {
  const ls = git(root, 'ls-files', '-z');
  if (ls.status !== 0) throw new Error(`git ls-files failed in ${root}: ${ls.stderr}`);
  const files = ls.stdout.split('\0').filter(Boolean);
  const violations = [];
  const allowHit = new Set();
  let scanned = 0;
  for (const rel of files) {
    if (!isSupportedBuildSurface(rel)) continue;
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    const st = statSync(abs);
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    scanned++;
    const text = readFileSync(abs, 'utf8');
    if (!text.includes(MIRROR_DIR)) continue;
    const al = ALLOWLIST.find((a) => a.path === rel);
    if (al) { allowHit.add(rel); continue; }
    const line = text.split('\n').findIndex((l) => l.includes(MIRROR_DIR)) + 1;
    violations.push({ rule: 'supported-build-surface-references-mirror', file: rel, detail: `line ${line} references ${MIRROR_DIR}/ (frozen historical tree; nothing supported may build, lint, package or deploy it)` });
  }
  for (const a of ALLOWLIST) {
    if (!allowHit.has(a.path)) violations.push({ rule: 'stale-allowlist-entry', file: a.path, detail: `allowlisted (${a.reason}) but no longer mentions the mirror or no longer exists: remove the entry` });
  }
  const noticeAbs = join(root, NOTICE_FILE);
  if (!existsSync(noticeAbs)) {
    violations.push({ rule: 'frozen-notice-missing', file: NOTICE_FILE, detail: 'the mirror must carry its frozen/historical/not-to-be-built-or-deployed notice' });
  } else {
    const t = readFileSync(noticeAbs, 'utf8');
    const miss = NOTICE_REQUIRED.filter((re) => !re.test(t)).map(String);
    if (miss.length) violations.push({ rule: 'frozen-notice-incomplete', file: NOTICE_FILE, detail: `notice no longer states: ${miss.join(', ')}` });
  }
  const frozenAbs = join(root, FROZEN_FILE);
  if (!existsSync(frozenAbs)) {
    violations.push({ rule: 'frozen-file-missing', file: FROZEN_FILE, detail: 'preserved historical evidence file is missing' });
  } else {
    const got = sha256(readFileSync(frozenAbs));
    if (got !== FROZEN_SHA256) violations.push({ rule: 'frozen-file-modified', file: FROZEN_FILE, detail: `sha256 ${got} != pinned ${FROZEN_SHA256}: the mirror is preserved unchanged as historical evidence; changing it needs an owner decision and a pin update` });
  }
  const authAbs = join(root, AUTH_FILE);
  if (!existsSync(authAbs)) {
    violations.push({ rule: 'superseded-banner-missing', file: AUTH_FILE, detail: 'preserved historical file is missing' });
  } else {
    const txt = readFileSync(authAbs, 'utf8');
    const i = txt.indexOf(BANNER_END);
    const head = i >= 0 ? txt.slice(0, i) : '';
    if (i < 0 || !txt.startsWith('<!-- BEGIN SUPERSEDED BANNER') || !/SUPERSEDED - DO NOT DEPLOY/.test(head) || !/prohibited/i.test(head)) {
      violations.push({ rule: 'superseded-banner-missing', file: AUTH_FILE, detail: 'must start with the delimited "SUPERSEDED - DO NOT DEPLOY" banner stating the mirror is prohibited as a deployment source' });
    } else if (sha256(Buffer.from(txt.slice(i + BANNER_END.length), 'utf8')) !== AUTH_ORIGINAL_SHA256) {
      violations.push({ rule: 'superseded-original-modified', file: AUTH_FILE, detail: 'the original text below the banner is not byte-identical to the pinned original; the historical text must be preserved' });
    }
  }
  if (!existsSync(join(root, SUPERSEDED_SIBLING))) {
    violations.push({ rule: 'superseded-sibling-missing', file: SUPERSEDED_SIBLING, detail: 'the sibling file listing superseded deployment instructions and the deployment-history evidence is missing' });
  }
  return { ok: violations.length === 0, violations, scanned, allowlisted: [...allowHit] };
}

function main() {
  const a = process.argv.slice(2);
  const known = new Set(['--repo', '--json']);
  const bad = a.filter((x) => x.startsWith('--') && !known.has(x));
  if (bad.length) { console.error(`unknown option(s): ${bad.join(' ')}`); process.exit(2); }
  const ri = a.indexOf('--repo');
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(ri >= 0 ? a[ri + 1] : join(here, '..', '..', '..', '..'));
  const r = checkMirrorIsolation(root);
  if (a.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`mirror isolation (${MIRROR_DIR}): scanned ${r.scanned} supported build/manifest/workflow/tooling files; allowlisted ${r.allowlisted.length}`);
    for (const v of r.violations) console.log(`FAIL [${v.rule}] ${v.file}: ${v.detail}`);
    console.log(r.ok ? 'OK: no supported build, manifest or workflow references the frozen mirror' : `FAILED: ${r.violations.length} violation(s)`);
  }
  process.exit(r.ok ? 0 : 1);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
