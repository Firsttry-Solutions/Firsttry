#!/usr/bin/env node
/**
 * verify_publication.mjs - fail-closed content gate for the SINGLE public documentation artifact.
 *
 * Usage: node verify_publication.mjs --artifact DIR [--repo-root DIR]
 *   --artifact   built artifact directory (what GitHub Pages would serve)
 *   --repo-root  repository root (default: three levels above this file); used for the allowlist and source checks
 *
 * Enforces (replaces the obsolete "must contain the legacy firsttry.run addresses" checks):
 *  (a) no address on a denylisted / unverified domain (@firsttry.run|solutions|io|app|dev|com, and bare references to those
 *      domains) appears in ANY public file unless it is listed in docs/CONTACTS_VERIFIED.json;
 *  (b) every e-mail address / mailto: target in public output is in docs/CONTACTS_VERIFIED.json; with an empty allowlist the
 *      index page must show the exact approved text "Contact channel being set up"; every allowlist entry must carry
 *      {address, verified_by, verified_at, inbound_test, outbound_test, evidence_ref};
 *  (c) internal owner placeholders / internal paths never appear in public output;
 *  (c2) all scans run on NORMALISED text (HTML entities decoded, %XX decoded, zero-width/soft-hyphen/bidi stripped, NFKC,
 *      case-folded) so encoded or split smuggles are caught;
 *  (d) source level: contact addresses in docs/trust/CONTACTS.json and tools/email_allowlist.txt must be allowlisted too, so a
 *      template / contacts source cannot regenerate an unverified address. (Byte equality of the artifact with a fresh build is
 *      enforced by tools/build_pages.sh --check.)
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function arg(name, dflt) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
}
const ARTIFACT = arg('--artifact', null);
const REPO_ROOT = path.resolve(arg('--repo-root', path.resolve(HERE, '..', '..', '..')));
if (!ARTIFACT) { console.error('usage: verify_publication.mjs --artifact DIR [--repo-root DIR]'); process.exit(2); }
const ART = path.resolve(ARTIFACT);

const APPROVED_STATE_TEXT = 'Contact channel being set up';
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const MAILTO_RE = /mailto:([^"'\s<>)?]*)/gi;
const DENY_ADDR_RE = /[A-Za-z0-9._%+-]+@firsttry\.(?:run|solutions|io|app|dev|com)\b/gi;
const DENY_DOMAIN_RE = /\bfirsttry\.(?:run|solutions|io|app|dev)\b/gi;
// Internal markers that must never be public. Matched on normalised text. `ci` markers are case-insensitive; the bare words
// TODO / UNSET stay case-sensitive (lower-case prose use is legitimate English).
const FORBIDDEN = [
  ['[OWNER TO ENABLE]', /\[owner to enable\]/i],
  ['[LEGAL APPROVAL REQUIRED', /\[legal approval required/i],
  ['OWNER_', /owner_/i],
  ['TODO', /\bTODO\b/],
  ['CONTACT_UNVERIFIED', /contact_unverified/i],
  ['UNSET', /\bUNSET\b/],
  ['/home/user', /\/home\/user/i],
  ['.firsttry-private', /\.firsttry-private/i],
  ['firsttry-private', /firsttry-private/i],
  ['.private/', /\.private\//i],
  ['PRIVATE=', /private=/i],
];
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@', period: '.', sol: '/', lowbar: '_', hyphen: '-', dash: '-', num: '#', equals: '=', lsqb: '[', rsqb: ']', lbrack: '[', rbrack: ']', colon: ':', bsol: '\\', percnt: '%' };
function normalize(text) {
  let t = text;
  for (let i = 0; i < 3; i++) {
    const before = t;
    t = t.replace(/&#x([0-9a-f]+);?/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return m; } })
         .replace(/&#(\d+);?/g, (m, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return m; } })
         .replace(/&([a-z]+);/gi, (m, n) => (NAMED[n.toLowerCase()] !== undefined ? NAMED[n.toLowerCase()] : m))
         .replace(/%([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)));
    t = t.replace(/[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g, '');
    if (t === before) break;
  }
  return t.normalize('NFKC');
}
const TEXT_EXT = new Set(['.html', '.htm', '.md', '.txt', '.json', '.css', '.js', '.mjs', '.xml', '.yml', '.yaml', '.svg', '.csv', '']);

const errors = [];
const fail = (m) => errors.push(m);

// ---- allowlist ------------------------------------------------------------------------------------------------------
const ALLOW_PATH = path.join(REPO_ROOT, 'docs', 'CONTACTS_VERIFIED.json');
const allow = new Set();
if (!fs.existsSync(ALLOW_PATH)) {
  fail(`ALLOWLIST_MISSING: ${path.relative(REPO_ROOT, ALLOW_PATH)} not found`);
} else {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(ALLOW_PATH, 'utf8')); } catch (e) { fail(`ALLOWLIST_INVALID_JSON: ${e.message}`); }
  const list = doc && doc.verified_contacts;
  if (!Array.isArray(list)) fail('ALLOWLIST_INVALID: verified_contacts must be an array');
  else {
    for (const [i, e] of list.entries()) {
      const where = `ALLOWLIST_ENTRY[${i}]`;
      for (const k of ['address', 'verified_by', 'verified_at', 'inbound_test', 'outbound_test', 'evidence_ref']) {
        if (typeof e?.[k] !== 'string' || !e[k].trim()) fail(`${where}: missing or empty "${k}"`);
      }
      if (typeof e?.verified_at === 'string') {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e.verified_at);
        const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
        if (!m) fail(`${where}: verified_at must be YYYY-MM-DD`);
        else if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) fail(`${where}: verified_at is not a real calendar date`);
        else if (d.getTime() > Date.now()) fail(`${where}: verified_at is in the future`);
      }
      if (typeof e?.address === 'string' && /@firsttry\.(?:run|solutions|io|app|dev|com)$/i.test(e.address)) fail(`${where}: address is on a denylisted/expired domain and cannot be verified here`);
      if (typeof e?.address === 'string' && !new RegExp(`^${EMAIL_RE.source}$`).test(e.address)) fail(`${where}: address is not an e-mail address`);
      if (typeof e?.address === 'string') allow.add(e.address.toLowerCase());
    }
  }
}
const allowed = (a) => allow.has(String(a).toLowerCase());

// ---- artifact -------------------------------------------------------------------------------------------------------
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) fail(`SYMLINK_IN_ARTIFACT: ${path.relative(ART, full)}`);
    else if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}
if (!fs.existsSync(ART) || !fs.statSync(ART).isDirectory()) {
  console.error(`FAIL: artifact directory not found: ${ART}`);
  process.exit(1);
}
const files = walk(ART);
if (files.length === 0) fail('ARTIFACT_EMPTY');
let publishedAddressCount = 0;
for (const f of files) {
  const rel = path.relative(ART, f);
  if (!TEXT_EXT.has(path.extname(f).toLowerCase())) continue;
  const text = normalize(fs.readFileSync(f, 'utf8'));
  // (a) denylisted addresses / domains
  for (const m of text.matchAll(DENY_ADDR_RE)) if (!allowed(m[0])) fail(`DENYLISTED_ADDRESS [${rel}]: ${m[0]}`);
  for (const m of text.matchAll(DENY_DOMAIN_RE)) {
    // a bare domain is acceptable only as part of an allowlisted address
    const start = Math.max(0, m.index - 64);
    const around = text.slice(start, m.index + m[0].length);
    const hits = [...around.matchAll(EMAIL_RE)].map((x) => x[0]).filter((a) => a.toLowerCase().endsWith(m[0].toLowerCase()));
    if (!hits.some(allowed)) fail(`DENYLISTED_DOMAIN [${rel}]: ${m[0]}`);
  }
  // (b) every address / mailto must be verified
  for (const m of text.matchAll(EMAIL_RE)) {
    publishedAddressCount++;
    if (!allowed(m[0])) fail(`UNVERIFIED_CONTACT [${rel}]: ${m[0]} is not in docs/CONTACTS_VERIFIED.json`);
  }
  for (const m of text.matchAll(MAILTO_RE)) {
    const target = (m[1] || '').trim();
    if (!target || !allowed(target)) fail(`UNVERIFIED_MAILTO [${rel}]: mailto:${target}`);
  }
  // (c) internal markers
  for (const [label, re] of FORBIDDEN) {
    const hit = text.split('\n').findIndex((l) => re.test(l));
    if (hit >= 0) fail(`INTERNAL_MARKER [${rel}:${hit + 1}]: ${label}`);
  }
}
// (b) approved temporary state text
if (allow.size === 0) {
  const idx = path.join(ART, 'index.html');
  if (!fs.existsSync(idx) || !normalize(fs.readFileSync(idx, 'utf8')).includes(APPROVED_STATE_TEXT)) {
    fail(`STATE_TEXT_MISSING [index.html]: with no verified contact the page must show "${APPROVED_STATE_TEXT}"`);
  }
}

// ---- (d) sources that could regenerate a contact ---------------------------------------------------------------------
const CONTACTS_JSON = path.join(REPO_ROOT, 'atlassian/forge-app/docs/trust/CONTACTS.json');
if (fs.existsSync(CONTACTS_JSON)) {
  try {
    const c = JSON.parse(fs.readFileSync(CONTACTS_JSON, 'utf8'));
    for (const [k, v] of Object.entries(c)) {
      if (/email$/i.test(k) && typeof v === 'string' && v.trim() && !allowed(v)) fail(`SOURCE_UNVERIFIED_CONTACT [docs/trust/CONTACTS.json:${k}]: ${v}`);
    }
  } catch (e) { fail(`SOURCE_INVALID_JSON [docs/trust/CONTACTS.json]: ${e.message}`); }
}
const EMAIL_ALLOWLIST_TXT = path.join(REPO_ROOT, 'atlassian/forge-app/tools/email_allowlist.txt');
if (fs.existsSync(EMAIL_ALLOWLIST_TXT)) {
  for (const l of fs.readFileSync(EMAIL_ALLOWLIST_TXT, 'utf8').split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#'))) {
    if (!allowed(l)) fail(`SOURCE_UNVERIFIED_CONTACT [tools/email_allowlist.txt]: ${l}`);
  }
}

console.log(`verify_publication: ${files.length} files scanned in ${ART}; ${publishedAddressCount} address occurrence(s); allowlist=${allow.size}`);
if (errors.length) {
  console.error(`FAIL: ${errors.length} publication violation(s):`);
  for (const e of [...new Set(errors)].sort()) console.error(`  ${e}`);
  process.exit(1);
}
console.log('PASS: no unverified contact, no denylisted domain, no internal marker in public output');
