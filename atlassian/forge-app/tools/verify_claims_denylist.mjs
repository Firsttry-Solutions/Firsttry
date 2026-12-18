#!/usr/bin/env node
/**
 * verify_claims_denylist.mjs - fail-closed claims gate for PUBLIC documentation.
 *
 * Usage:
 *   node verify_claims_denylist.mjs --artifact DIR        every text file under DIR must be free of tools/claims_denylist.json patterns
 *   node verify_claims_denylist.mjs --sources             the manifest-listed source documents must be free of them
 *   node verify_claims_denylist.mjs --report DIR [DIR..]  print per-family counts for any tree; always exits 0 (inventory only)
 *   --repo-root DIR   repository root (default: three levels above this file)
 * Text is normalised first (HTML entities, %XX, zero-width characters, NFKC) so encoded or split smuggles are caught.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argv = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const REPO = path.resolve(argv('--repo-root', path.resolve(HERE, '..', '..', '..')));
const DENY_JSON = JSON.parse(fs.readFileSync(path.join(HERE, 'claims_denylist.json'), 'utf8'));
const deny = DENY_JSON.patterns.map((p) => ({ id: p.id, re: new RegExp(p.pattern, p.caseSensitive ? 'g' : 'gi') }));
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@', period: '.', sol: '/', lowbar: '_', hyphen: '-', colon: ':' };
function normalize(text) {
  let t = text;
  for (let i = 0; i < 3; i++) {
    const b = t;
    t = t.replace(/&#x([0-9a-f]+);?/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return m; } })
      .replace(/&#(\d+);?/g, (m, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return m; } })
      .replace(/&([a-z]+);/gi, (m, n) => (NAMED[n.toLowerCase()] !== undefined ? NAMED[n.toLowerCase()] : m))
      .replace(/%([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g, '');
    if (t === b) break;
  }
  return t.normalize('NFKC');
}
const TEXT = new Set(['.html', '.htm', '.md', '.txt', '.json', '.js', '.mjs', '.css', '.xml', '.yml', '.yaml', '.svg', '.csv']);
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, out); else if (TEXT.has(path.extname(f).toLowerCase())) out.push(f);
  }
  return out;
}
// Greek and Cyrillic look-alikes -> Latin (NFKC does not fold them)
const HOMOGLYPH = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'һ': 'h', 'ո': 'n', 'ԛ': 'q', 'ɡ': 'g', 'ο': 'o', 'α': 'a', 'ν': 'v', 'ι': 'i', 'τ': 't', 'κ': 'k', 'ρ': 'p', 'υ': 'u', 'ε': 'e', 'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I', 'Κ': 'K', 'Μ': 'M', 'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X', 'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'Х': 'X', 'І': 'I', 'Ѕ': 'S', 'Ј': 'J' };
/** Two flattened views of one text: hyphenated line breaks kept ("append-only") and joined ("immutable" split as "immu-\ntable"). */
function views(raw) {
  let base = normalize(raw)
    .replace(/[\u{E0000}-\u{E007F}]/gu, '')                       // Unicode tag characters
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')     // non-ASCII hyphens and dashes
    .normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC')      // combining marks
    .replace(/[^\u0000-\u007f]/g, (c) => HOMOGLYPH[c] || c);
  const allowed = (DENY_JSON.allowedSentences || []).map((a) => new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'g'));
  const attrValues = (tag) => ' ' + [...tag.matchAll(/=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].map((m) => m[1] ?? m[2] ?? m[3]).join(' ') + ' ';
  const out = [];
  // tags removed with nothing (catches "immu<b></b>table"), with a space (keeps neighbouring table cells apart), and replaced by their attribute values (title=, alt=, href=, content=)
  for (const tagRepl of ['', ' ', attrValues]) {
    let t = base.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, tagRepl).replace(/[*_~`]/g, '');
    for (const re of allowed) t = t.replace(re, ' ');
    out.push(t.replace(/-[ \t]*\r?\n[ \t]*/g, '-').replace(/\s+/g, ' '));
    out.push(t.replace(/-[ \t]*\r?\n[ \t]*/g, '').replace(/\s+/g, ' '));
  }
  return out;
}
function scan(files, base) {
  const hits = [];
  for (const f of files) {
    const seen = new Set();
    for (const text of views(fs.readFileSync(f, 'utf8'))) {
      for (const d of deny) {
        d.re.lastIndex = 0;
        for (const m of text.matchAll(d.re)) {
          const key = d.id + '|' + m[0].toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          hits.push({ id: d.id, file: path.relative(base, f), line: 0, text: m[0] });
        }
      }
    }
  }
  return hits;
}
const mode = args.includes('--artifact') ? 'artifact' : args.includes('--sources') ? 'sources' : args.includes('--report') ? 'report' : null;
if (!mode) { console.error('usage: verify_claims_denylist.mjs --artifact DIR | --sources | --report DIR...'); process.exit(2); }

if (mode === 'report') {
  for (const d of args.slice(args.indexOf('--report') + 1).filter((a, i, arr) => a !== '--repo-root' && arr[i - 1] !== '--repo-root')) {
    const abs = path.resolve(d);
    const files = fs.existsSync(abs) && fs.statSync(abs).isFile() ? [abs] : walk(abs);
    const hits = scan(files, abs);
    const by = {}; const fileSet = new Set();
    for (const h of hits) { by[h.id] = (by[h.id] || 0) + 1; fileSet.add(h.file); }
    console.log(`${d}: files=${files.length} files_with_hits=${fileSet.size} total_hits=${hits.length} ${JSON.stringify(by)}`);
  }
  process.exit(0);
}
let files; let base;
if (mode === 'artifact') {
  base = path.resolve(argv('--artifact', ''));
  if (!fs.existsSync(base)) { console.error(`FAIL: artifact directory not found: ${base}`); process.exit(1); }
  files = walk(base);
} else {
  base = REPO;
  const man = JSON.parse(fs.readFileSync(path.join(HERE, 'pages_pack_manifest.json'), 'utf8'));
  const set = new Set();
  for (const g of man.portal_nav) for (const i of g.items) set.add(path.join(REPO, i.src));
  files = [...set].filter((f) => fs.existsSync(f));
}
const hits = scan(files, base);
console.log(`verify_claims_denylist (${mode}): ${files.length} files scanned, ${hits.length} forbidden claim(s)`);
if (hits.length) {
  for (const h of hits.slice(0, 60)) console.error(`  CLAIM_${h.id} [${h.file}] "${h.text}"`);
  console.error('FAIL: unsupported claim phrase(s) in public documentation (tools/claims_denylist.json)');
  process.exit(1);
}
console.log('PASS: no forbidden claim phrase');
