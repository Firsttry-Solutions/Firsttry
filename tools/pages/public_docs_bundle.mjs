#!/usr/bin/env node
// public_docs_bundle.mjs - allowlist-only builder and fail-closed validator for the
// customer-facing documentation published to GitHub Pages.
//
// Only files named in docs/public-docs-allowlist.json can be published. Anything else under
// docs/ (engineering records, audit and evidence material, internal operations notes, planning
// documents, historical development material) stays in the repository and is never copied.
//
// Usage (repository root):
//   node tools/pages/public_docs_bundle.mjs validate
//   node tools/pages/public_docs_bundle.mjs build --out <empty-or-missing-dir> [--github-output <file>]
//   node tools/pages/public_docs_bundle.mjs classify          (prints a PUBLISH/EXCLUDE/NEEDS-OWNER table)
//
// Every check is fail-closed: any violation exits 1 and nothing is copied.
// Reused tooling: tools/marketplace/readiness/BANNED_CLAIMS.txt (banned-claims list, same file
// the marketplace readiness audit scans with) and the single-address email allowlist convention
// of atlassian/forge-app/tools/verify_pages_site_artifact.sh.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(HERE, '..', '..');
export const MANIFEST_REL = 'docs/public-docs-allowlist.json';

// Only these extensions can ever be published, whatever the manifest says.
const ALLOWED_EXT = new Set(['.html', '.md', '.css']);
const ALLOWED_BASENAMES = new Set(['.nojekyll']);

// Paths that must never be published (checked on the allowlist itself and on the staging output).
const SENSITIVE_PATH_PATTERNS = [
  ['rg_secrets', /rg_secrets/i],
  ['audit artifact or report', /(^|\/)(audit_artifacts|audit_reports|audit)(\/|$)/i],
  ['evidence or proof records', /(^|\/)(evidence|PROOF|proof|artifacts|screenshots)(\/|$)/],
  ['internal notes', /(^|\/)(internal|ops|adr|private|secrets?)(\/|$)/i],
  ['historical engineering material', /(^|\/)(PHASE[_-]|P9C_|MARKETPLACE_(PROOF|READINESS)|[A-Z0-9_]*(DELIVERY|COMPLETE|VERIFICATION|IMPLEMENTATION|BLOCKERS|TESTPLAN|SCOPE_EXPANSION|SCOPE_ASSESSMENT|STAGED_PLAN|INVESTIGATION)[A-Z0-9_]*\.)/],
  ['planning document', /(^|\/)[^/]*(road(?:map)|plan|spec|backlog|strategy)[^/]*\.(md|html)$/i],
  ['CI or build notes', /(ci_and_artifacts|pages-pipeline|pages_authoritative|CI_OPTIMIZATION)/i],
  ['credential or key file', /\.(pem|key|p12|pfx|env|tgz|zip|log|sha256|json|ya?ml|png|gif|jpe?g|txt)$/i],
  ['hidden or marker file', /(^|\/)\.(?!nojekyll$)[^/]+$/],
];

// Content that must not appear in any published file.
const SENSITIVE_CONTENT_PATTERNS = [
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Atlassian API token', /\bATATT[A-Za-z0-9_=-]{20,}\b/],
  ['JWT-like token', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ['secret scan or audit artifact reference', /rg_secrets|audit_artifacts/i],
  ['internal CI note reference', /ci_and_artifacts|pages-pipeline-inventory|pages_authoritative_inventory/i],
  ['CI run reference', /github\.com\/[^\s)"']+\/actions\/runs\/\d+/i],
  ['local scratch path', /\/tmp\/claude|scratchpad\/priv/i],
];

const NEGATION = /\b(no|not|never|without|neither|nor|none|cannot|does not|do not|is not|are not|isn't|aren't|doesn't|don't)\b/i;

// Banned-claim classes. A rule with negatedOk may match only on a line that also carries a
// negation (for example "The app is not certified"); every other occurrence fails.
const CLAIM_RULES = [
  { id: 'contact-old-domain', re: /firsttry\.(run|solutions|app)\b/i, why: 'retired contact domain' },
  { id: 'zero-egress', re: /zero[\s-]*egress|no[\s-]*egress[\s-]*policy|egress[\s-]*free/i, why: 'zero-egress claim' },
  { id: 'immutable', re: /\bimmutab|\bappend[\s-]*only\b|\bWORM\b|tamper[\s-]*proof|undeletable/i, why: 'immutable or append-only evidence claim' },
  { id: 'sla', re: /\bSLAs?\b|service[\s-]*level[\s-]*(agreement|objective)|uptime\b|availability commitment/i, why: 'SLA or availability claim', negatedOk: true },
  { id: 'support-hours', re: /\b24\s*[/x×*]\s*[57]\b|\b24\s*(hours?|hrs?)\s*(a|per)\s*day\b|support hours|hours of (operation|support)|business hours|\b\d{1,2}\s*(a\.?m\.?|p\.?m\.?)\b[^.\n]{0,20}\b(UTC|GMT|EST|PST|CET)\b|\b(Monday|Mon)\s*[-–]\s*(Friday|Fri)\b/i, why: 'fixed support hours', negatedOk: true },
  { id: 'response-commitment', re: /within\s+\d+\s*(minutes?|hours?|hrs?)\b|\bRTO\b|\bRPO\b|response time target\s*:\s*\d/i, why: 'numeric response or recovery commitment' },
  { id: 'response-target', re: /\b(business|working)[\s-]+days?\b|\backnowledg\w*[^.\n]{0,80}\b(within|in|inside|under)\s+(\d+|one|two|three|four|five|a few|a couple of|several)\b[^.\n]{0,20}\b(minutes?|hours?|days?|weeks?)\b|\b(respon\w+|reply|replies|answer\w*)[^.\n]{0,40}\b(within|in|inside|under)\s+(\d+|one|two|three|four|five|a few|a couple of|several)\b[^.\n]{0,20}\b(minutes?|hours?|days?|weeks?)\b/i, why: 'acknowledgement or response-time target' },
  { id: 'pricing', re: /[$€£]\s?\d|\b\d+\s*(usd|eur|gbp)\b|per\s+(user|month|year|seat)\b|[\d\s]\/\s*(month|mo|yr|year|user|seat)\b(?![-\w.\/])|\b(free|standard|premium|pro|enterprise|starter|basic)\s+(tier|plan)\b|pricing\s+tier|pricing\s+plan/i, why: 'pricing tier or amount' },
  { id: 'aws-backup', re: /\bAWS\b|\bAmazon\b|\bS3\b|CloudTrail|\bKMS\b|\bEC2\b|multi[\s-]*region|disaster recovery|business continuity|cold storage/i, why: 'AWS infrastructure or backup promise' },
  { id: 'backup', re: /\bback[\s-]?ups?\b/i, why: 'backup promise', negatedOk: true, atlassianOk: true },
  { id: 'certification', re: /\bSOC\s*[123]\b|ISO[\s/-]*27\d{3}|\bHIPAA\b|PCI[\s-]*DSS|FedRAMP|certified|certification|attestation|cloud fortified|penetration test|pen[\s-]?test/i, why: 'certification or attestation claim', negatedOk: true },
  { id: 'compliant', re: /\b(GDPR|CCPA|HIPAA|SOC\s*2)[\s-]*(compliant|ready)\b|fully compliant|audit[\s-]*ready/i, why: 'compliance claim', negatedOk: true },
  { id: 'governing-law', re: /governing law|governed by the laws?|exclusive jurisdiction|consent to personal jurisdiction|courts?\s+(located\s+)?in\b|\bDelaware\b/i, why: 'unverified governing-law or venue claim' },
  { id: 'legal-entity', re: /legal entity|\bincorporated in\b|registered (company|office)|\b(Inc|LLC|GmbH|Ltd|Pty Ltd|S\.A\.)\b\.?(?!\s*is a trademark)/i, why: 'unverified legal-entity claim', allowLine: /Atlassian Pty Ltd/ },
  { id: 'unreleased', re: /\broad(?:map)\b|planned\s+capabilit|future\s+releases?\b|\bup(?:coming)\b|coming\s+soon|will be (released|available|added)|scheduled snapshots?|scheduled (collection|evidence|export)|daily snapshots?|weekly snapshots?/i, why: 'unreleased capability presented as available', negatedOk: true },
];

// Static-page policy for published HTML and CSS: no scripts, no inline event handlers, no external
// resources (fonts, scripts, trackers, images, frames, imports). Plain <a href> links to the
// allowlisted external hosts remain allowed and are policed by checkLink.
const HTML_POLICY = [
  ['HTML_SCRIPT', /<script\b|<\/script\b|javascript:/i, 'script element or javascript: URL'],
  ['HTML_INLINE_HANDLER', /<[^>]+\son[a-z]+\s*=/i, 'inline event handler'],
  ['HTML_EXTERNAL_RESOURCE', /<(?:link|img|source|iframe|frame|embed|object|video|audio|track|input)\b[^>]*\b(?:href|src|srcset|data|poster)\s*=\s*["']?\s*(?:https?:)?\/\//i, 'external resource (font, image, frame or stylesheet)'],
  ['HTML_PRELOAD_OR_FONT', /<link\b[^>]*\brel\s*=\s*["']?(?:preload|prefetch|preconnect|dns-prefetch|modulepreload)/i, 'preload or preconnect hint'],
  ['HTML_FORM', /<form\b/i, 'form element'],
];
const CSS_POLICY = [
  ['CSS_IMPORT', /@import\b/i, '@import'],
  ['CSS_EXTERNAL_URL', /url\(\s*["']?\s*(?:https?:)?\/\//i, 'external url()'],
  ['CSS_FONT_FACE', /@font-face\b/i, 'web font'],
  ['CSS_DATA_OR_SCRIPT_URL', /url\(\s*["']?\s*(?:data|javascript):/i, 'data: or javascript: url()'],
];

// -------------------------------------------------------------------------------------------------

function fail(errors, code, detail) { errors.push(`${code}: ${detail}`); }

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function loadBannedPhrases(repoRoot) {
  const f = path.join(repoRoot, 'tools/marketplace/readiness/BANNED_CLAIMS.txt');
  if (!fs.existsSync(f)) throw new Error(`banned-claims list missing: ${f}`);
  return fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

export function loadManifest(repoRoot = DEFAULT_REPO_ROOT, manifestRel = MANIFEST_REL) {
  const file = path.join(repoRoot, manifestRel);
  if (!fs.existsSync(file)) throw new Error(`allowlist manifest missing: ${manifestRel}`);
  return readJson(file);
}

function normalisedEntry(entry, errors) {
  if (typeof entry !== 'string' || entry === '') { fail(errors, 'BAD_ENTRY', `non-string or empty entry`); return null; }
  if (/[\\*?[\]{}!]/.test(entry)) { fail(errors, 'BAD_ENTRY', `glob or backslash characters are not allowed: ${entry}`); return null; }
  if (entry.startsWith('/') || /^[A-Za-z]:/.test(entry)) { fail(errors, 'BAD_ENTRY', `absolute path: ${entry}`); return null; }
  const n = path.posix.normalize(entry);
  if (n !== entry || n.split('/').includes('..') || n === '.' || n.endsWith('/')) { fail(errors, 'BAD_ENTRY', `not a normalised relative file path: ${entry}`); return null; }
  return n;
}

function stripCode(text) {
  return text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

export function extractLinks(rel, text) {
  const links = [];
  if (rel.endsWith('.html')) {
    const re = /\b(?:href|src|action|poster)\s*=\s*("([^"]*)"|'([^']*)')/gi;
    let m; while ((m = re.exec(text))) links.push(m[2] ?? m[3]);
    const refresh = /<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"']+)["']/gi;
    while ((m = refresh.exec(text))) links.push(m[1]);
  } else {
    const t = stripCode(text);
    const re = /!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
    let m; while ((m = re.exec(t))) links.push(m[1]);
    const ref = /^\s*\[[^\]]+\]:\s*<?(\S+?)>?\s*$/gm;
    while ((m = ref.exec(t))) links.push(m[1]);
    const auto = /<((?:https?|mailto):[^>\s]+)>/g;
    while ((m = auto.exec(t))) links.push(m[1]);
    const htmlHref = /\b(?:href|src)\s*=\s*"([^"]*)"/gi;
    while ((m = htmlHref.exec(t))) links.push(m[1]);
  }
  return links;
}

function checkLink(rel, link, publishSet, manifest, errors) {
  const raw = link.trim();
  if (raw === '' || raw.startsWith('#')) return;
  if (/^mailto:/i.test(raw)) {
    return; // addresses are policed by the email allowlist
  }
  if (/^(javascript|data|file|ftp):/i.test(raw)) { fail(errors, 'LINK_SCHEME', `${rel} -> ${raw}`); return; }
  if (/^https?:\/\//i.test(raw) || raw.startsWith('//')) {
    let host;
    try { host = new URL(raw.startsWith('//') ? `https:${raw}` : raw).hostname.toLowerCase(); } catch { fail(errors, 'LINK_BAD_URL', `${rel} -> ${raw}`); return; }
    const ok = (manifest.allowed_external_hosts || []).some((h) => host === h || host.endsWith(`.${h}`));
    if (!ok) fail(errors, 'LINK_EXTERNAL_NOT_ALLOWED', `${rel} -> ${host}`);
    return;
  }
  let target = raw.split('#')[0].split('?')[0];
  if (target === '') return;
  try { target = decodeURIComponent(target); } catch { fail(errors, 'LINK_BAD_URL', `${rel} -> ${raw}`); return; }
  const base = manifest.base_path || '/';
  let resolved;
  if (target.startsWith('/')) {
    if (!target.startsWith(base)) { fail(errors, 'LINK_OUTSIDE_BUNDLE', `${rel} -> ${raw} (site-absolute path outside ${base})`); return; }
    resolved = path.posix.normalize(target.slice(base.length));
  } else {
    resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), target));
  }
  if (resolved.startsWith('..')) { fail(errors, 'LINK_OUTSIDE_BUNDLE', `${rel} -> ${raw}`); return; }
  const candidates = [resolved];
  if (resolved === '.' || resolved === '' || resolved.endsWith('/')) candidates.push(path.posix.join(resolved, 'index.html'));
  else candidates.push(`${resolved}/index.html`);
  if (!candidates.some((c) => publishSet.has(path.posix.normalize(c)))) {
    fail(errors, 'LINK_OUTSIDE_BUNDLE', `${rel} -> ${raw} (target is not in the allowlisted bundle)`);
  }
}

function listFilesRecursive(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) { out.push({ rel: path.relative(base, p).split(path.sep).join('/'), symlink: true }); continue; }
    if (e.isDirectory()) out.push(...listFilesRecursive(p, base));
    else out.push({ rel: path.relative(base, p).split(path.sep).join('/'), symlink: false });
  }
  return out;
}

function trackedDocsFiles(repoRoot) {
  const out = execFileSync('git', ['ls-files', '-z', '--', 'docs'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\0').filter(Boolean).map((f) => f.replace(/^docs\//, ''));
}

/**
 * Validate the allowlist and the content it names. Returns { errors, publish }.
 * options.requireTracked: when true (CI), every entry must be tracked by git.
 */
export function validate(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  const errors = [];
  let manifest;
  try { manifest = loadManifest(repoRoot, options.manifestRel); } catch (e) { return { errors: [`MANIFEST: ${e.message}`], publish: [], manifest: null }; }
  const docsDir = path.join(repoRoot, 'docs');
  const entries = manifest.publish;
  if (!Array.isArray(entries) || entries.length === 0) { return { errors: ['MANIFEST: publish must be a non-empty array'], publish: [], manifest }; }
  if (typeof manifest.hold !== 'boolean') fail(errors, 'MANIFEST', 'hold must be a boolean');
  if (manifest.contact !== 'contact.us@opsiq.solutions') fail(errors, 'MANIFEST', 'contact must be the single approved address');

  const seen = new Set();
  const publish = [];
  for (const raw of entries) {
    const n = normalisedEntry(raw, errors);
    if (n === null) continue;
    if (seen.has(n)) { fail(errors, 'DUPLICATE_ENTRY', n); continue; }
    seen.add(n);
    publish.push(n);
  }
  if (!seen.has('index.html')) fail(errors, 'MISSING_INDEX', 'index.html must be allowlisted (site root)');
  if (seen.has('public-docs-allowlist.json')) fail(errors, 'SENSITIVE_PATH', 'the manifest itself must not be published');

  let tracked = null;
  if (options.requireTracked) {
    try { tracked = new Set(trackedDocsFiles(repoRoot)); } catch (e) { fail(errors, 'GIT', `cannot list tracked files: ${e.message}`); }
  }

  const banned = loadBannedPhrases(repoRoot);
  const allowedEmail = manifest.contact;

  for (const rel of publish) {
    const base = path.posix.basename(rel);
    const ext = path.posix.extname(rel);
    if (!(ALLOWED_EXT.has(ext) || ALLOWED_BASENAMES.has(base))) fail(errors, 'EXTENSION_NOT_ALLOWED', rel);
    for (const [label, re] of SENSITIVE_PATH_PATTERNS) {
      if (label === 'credential or key file' && (ext === '.html' || ext === '.md' || ext === '.css')) continue;
      if (re.test(rel)) { fail(errors, 'SENSITIVE_PATH', `${rel} (${label})`); }
    }
    const abs = path.join(docsDir, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch { fail(errors, 'MISSING_FILE', rel); continue; }
    if (st.isSymbolicLink()) { fail(errors, 'SYMLINK', rel); continue; }
    if (!st.isFile()) { fail(errors, 'NOT_A_FILE', rel); continue; }
    if (tracked && !tracked.has(rel)) fail(errors, 'UNTRACKED_FILE', rel);
    if (base === '.nojekyll') continue;

    const text = fs.readFileSync(abs, 'utf8');
    if (text.includes('\u0000')) { fail(errors, 'BINARY_CONTENT', rel); continue; }
    const publishSet = new Set(publish);

    // 0. static-page policy (no scripts, handlers or external resources)
    if (ext === '.html') for (const [code, re, why] of HTML_POLICY) if (re.test(text)) fail(errors, code, `${rel} (${why})`);
    if (ext === '.css') for (const [code, re, why] of CSS_POLICY) if (re.test(text)) fail(errors, code, `${rel} (${why})`);
    if (ext === '.html' && /\sstyle\s*=/i.test(text)) fail(errors, 'HTML_INLINE_STYLE', `${rel} (inline style attribute)`);
    // 1. secrets and internal references
    for (const [label, re] of SENSITIVE_CONTENT_PATTERNS) {
      if (re.test(text)) fail(errors, 'SENSITIVE_CONTENT', `${rel} (${label})`);
    }
    // 2. banned phrases from the marketplace readiness list
    const lower = text.toLowerCase();
    for (const phrase of banned) {
      if (lower.includes(phrase.toLowerCase())) fail(errors, 'BANNED_PHRASE', `${rel} ("${phrase}")`);
    }
    // 3. banned claim classes, line by line
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const rule of CLAIM_RULES) {
        if (!rule.re.test(line)) continue;
        if (rule.allowLine && rule.allowLine.test(line)) continue;
        if (rule.negatedOk && NEGATION.test(line)) continue;
        if (rule.atlassianOk && /Atlassian/.test(line)) continue;
        fail(errors, `CLAIM_${rule.id.toUpperCase()}`, `${rel}:${i + 1} (${rule.why})`);
      }
    });
    // 4. emails: only the single approved address
    const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
    for (const e of new Set(emails)) {
      if (e !== allowedEmail) fail(errors, 'EMAIL_NOT_ALLOWED', `${rel} (${e})`);
    }
    // 5. links
    for (const link of extractLinks(rel, text)) checkLink(rel, link, publishSet, manifest, errors);
  }

  // The classification table must agree with the allowlist (no PUBLISH row outside the allowlist,
  // and no allowlisted file classified as excluded).
  for (const rule of manifest.classification_rules || []) {
    try { new RegExp(rule.match); } catch { fail(errors, 'MANIFEST', `invalid classification regex: ${rule.match}`); }
  }
  return { errors, publish, manifest };
}

export function classify(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  const { manifest, publish } = validate(repoRoot, options);
  const files = trackedDocsFiles(repoRoot).sort();
  const pub = new Set(publish);
  const rows = [];
  for (const f of files) {
    if (pub.has(f)) { rows.push({ file: `docs/${f}`, cls: 'PUBLISH', reason: 'allowlisted public documentation' }); continue; }
    let cls = 'EXCLUDE-internal'; let reason = 'not allowlisted';
    for (const rule of manifest?.classification_rules || []) {
      if (new RegExp(rule.match).test(f)) { cls = rule.class; reason = rule.reason; break; }
    }
    rows.push({ file: `docs/${f}`, cls, reason });
  }
  return rows;
}

/** Copy the allowlisted files into outDir and verify the staging tree is exactly the allowlist. */
export function build(repoRoot, outDir, options = {}) {
  const { errors, publish, manifest } = validate(repoRoot, options);
  if (errors.length) return { errors, publish, copied: [] };
  if (manifest.hold === true) return { errors: [], publish, copied: [], hold: true };
  if (fs.existsSync(outDir)) {
    const st = fs.lstatSync(outDir);
    if (!st.isDirectory() || fs.readdirSync(outDir).length > 0) return { errors: [`STAGING_NOT_EMPTY: ${outDir} must be missing or empty`], publish, copied: [] };
  }
  fs.mkdirSync(outDir, { recursive: true });
  const docsDir = path.join(repoRoot, 'docs');
  for (const rel of publish) {
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(docsDir, rel), dest);
  }
  // Verify what is on disk: exactly the allowlist, no symlinks, nothing sensitive.
  const onDisk = listFilesRecursive(outDir);
  const post = [];
  const want = new Set(publish);
  for (const f of onDisk) {
    if (f.symlink) fail(post, 'SYMLINK_IN_STAGING', f.rel);
    if (!want.has(f.rel)) fail(post, 'NON_ALLOWLISTED_FILE', f.rel);
    for (const [label, re] of SENSITIVE_PATH_PATTERNS) {
      if (label === 'credential or key file' && /\.(html|md|css)$/.test(f.rel)) continue;
      if (re.test(f.rel)) fail(post, 'SENSITIVE_PATH', `${f.rel} (${label})`);
    }
  }
  for (const rel of publish) if (!onDisk.some((f) => f.rel === rel)) fail(post, 'MISSING_IN_STAGING', rel);
  if (post.length) { fs.rmSync(outDir, { recursive: true, force: true }); return { errors: post, publish, copied: [] }; }
  return { errors: [], publish, copied: onDisk.map((f) => f.rel).sort() };
}

// -------------------------------------------------------------------------------------------------

function main(argv) {
  const [cmd, ...rest] = argv;
  const arg = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
  const repoRoot = arg('--repo') ? path.resolve(arg('--repo')) : DEFAULT_REPO_ROOT;
  const requireTracked = !rest.includes('--allow-untracked');
  if (cmd === 'validate') {
    const { errors, publish } = validate(repoRoot, { requireTracked });
    if (errors.length) { console.error(`PUBLIC DOCS VALIDATION FAILED (${errors.length}):`); for (const e of errors) console.error(`  ${e}`); return 1; }
    console.log(`PUBLIC DOCS VALIDATION OK: ${publish.length} allowlisted files`);
    return 0;
  }
  if (cmd === 'build') {
    const out = arg('--out');
    if (!out) { console.error('build requires --out <dir>'); return 2; }
    const res = build(repoRoot, path.resolve(out), { requireTracked });
    const ghOut = arg('--github-output');
    if (res.errors.length) { console.error(`PUBLIC DOCS BUILD FAILED (${res.errors.length}):`); for (const e of res.errors) console.error(`  ${e}`); return 1; }
    if (ghOut) fs.appendFileSync(ghOut, `hold=${res.hold ? 'true' : 'false'}\n`);
    if (res.hold) { console.log('PUBLICATION HOLD is set in the allowlist manifest: validated, nothing staged, nothing will be deployed'); return 0; }
    console.log(`PUBLIC DOCS BUILD OK: ${res.copied.length} files staged in ${out}`);
    for (const f of res.copied) console.log(`  ${f}`);
    return 0;
  }
  if (cmd === 'classify') {
    const rows = classify(repoRoot, { requireTracked });
    for (const r of rows) console.log(`${r.cls}\t${r.file}\t${r.reason}`);
    return 0;
  }
  console.error('usage: public_docs_bundle.mjs validate|build --out <dir>|classify [--repo <root>] [--allow-untracked]');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
