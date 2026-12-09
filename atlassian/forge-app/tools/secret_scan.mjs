#!/usr/bin/env node
/**
 * Secret scan over git-tracked files (runtime builder F): a pattern set plus a Shannon-entropy heuristic. A finding is either an allow-listed fixture (with a
 * written justification per entry in tools/secret_scan_allowlist.json) or a failure. Output never prints a matched secret: only file, line, rule and a redacted shape.
 * Usage: node tools/secret_scan.mjs [--json]      exit 0 = no un-allow-listed finding; 1 = findings or a stale allow-list entry
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RULES = [
  { id: 'PRIVATE_KEY_BLOCK', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { id: 'AWS_ACCESS_KEY_ID', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'GITHUB_TOKEN', re: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{30,}\b/ },
  { id: 'SLACK_TOKEN', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'ATLASSIAN_API_TOKEN', re: /\bATATT[A-Za-z0-9_=-]{20,}\b/ },
  { id: 'STRIPE_KEY', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/ },
  { id: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { id: 'BEARER_LITERAL', re: /\bBearer\s+[A-Za-z0-9._~+/-]{32,}=*/ },
  { id: 'URL_CREDENTIALS', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]{1,64}:[^\s/@'"]{3,64}@[A-Za-z0-9.-]+/i },
  { id: 'SECRET_ASSIGNMENT', re: /\b(?:api[_-]?key|secret|passw(?:or)?d|token|private[_-]?key)\w*\s*[:=]\s*['"][A-Za-z0-9/+_=.-]{16,}['"]/i },
];
export const shannon = (s) => { const f = new Map(); for (const c of s) f.set(c, (f.get(c) ?? 0) + 1); let h = 0; for (const n of f.values()) { const p = n / s.length; h -= p * Math.log2(p); } return h; };
const CANDIDATE = /['"`]([A-Za-z0-9+/_=-]{32,})['"`]/g;
const ENTROPY_MIN = 4.3;
const SKIP_PATH = /(?:^|\/)(?:package-lock\.json|.*\.(?:png|jpg|jpeg|gif|ico|pdf|zip|tgz|woff2?|ttf|map|svg))$/i;
const redact = (v) => `${v.slice(0, 4)}...(${v.length} chars)`;

/** Scan one file's text. Returns findings with a stable fingerprint (sha256 of file + rule + matched value, truncated), never the value. */
export function scanText(path, text) {
  const out = []; const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (line.length > 4000) return;
    for (const r of RULES) { const m = r.re.exec(line); if (m) out.push(finding(path, i + 1, r.id, m[0])); }
    for (const m of line.matchAll(CANDIDATE)) {
      const v = m[1];
      if (/^[0-9a-f]+$/i.test(v) && v.length !== 40) continue;        // hex digests (sha256, build ids) are hashes, not secrets
      if (/^[\w.@-]*(?:\/[\w.@-]+)+\/?$/.test(v) && /\/[\w.@-]*[A-Za-z]{3,}/.test(v)) continue;   // file paths and package paths
      if (/^(?:[A-Za-z]+[-_])+[A-Za-z]+$/.test(v) || /^[a-z]+$/i.test(v)) continue;   // words and identifiers
      if (shannon(v) >= ENTROPY_MIN && /[0-9]/.test(v) && /[A-Za-z]/.test(v)) out.push(finding(path, i + 1, 'HIGH_ENTROPY_STRING', v));
    }
  });
  return out;
}
const finding = (path, line, rule, value) => ({ path, line, rule, shape: redact(value), fingerprint: createHash('sha256').update(`${path}\0${rule}\0${value}`).digest('hex').slice(0, 16) });

/** Applies the allow-list: every entry needs a justification and must still match a finding (a stale entry is an error). */
export function applyAllowList(findings, allow) {
  if (!allow || !Array.isArray(allow.entries)) throw new Error('ALLOWLIST_INVALID');
  const errors = []; const used = new Set();
  for (const e of allow.entries) {
    if (typeof e.fingerprint !== 'string' || typeof e.path !== 'string' || typeof e.rule !== 'string' || typeof e.justification !== 'string' || e.justification.trim().length < 20) errors.push(`ALLOWLIST_ENTRY_INVALID:${e.fingerprint ?? '?'}`);
  }
  const remaining = findings.filter((f) => { const e = allow.entries.find((x) => x.fingerprint === f.fingerprint && x.path === f.path && x.rule === f.rule); if (e) { used.add(e.fingerprint); return false; } return true; });
  for (const e of allow.entries) if (!used.has(e.fingerprint)) errors.push(`ALLOWLIST_ENTRY_STALE:${e.fingerprint}:${e.path}`);
  return { remaining, errors };
}
export function trackedFiles(cwd = process.cwd()) {
  return execFileSync('git', ['ls-files', '-z'], { cwd, maxBuffer: 64 * 1024 * 1024 }).toString('utf8').split('\0').filter((p) => p && !SKIP_PATH.test(p));
}
export function scanTracked(cwd = process.cwd()) {
  const all = [];
  for (const p of trackedFiles(cwd)) {
    const buf = readFileSync(resolve(cwd, p));
    if (buf.length > 2_000_000 || buf.includes(0)) continue;          // binary or generated bundle
    all.push(...scanText(p, buf.toString('utf8')));
  }
  return all;
}
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const findings = scanTracked();
  const allowPath = 'tools/secret_scan_allowlist.json';
  const allow = existsSync(allowPath) ? JSON.parse(readFileSync(allowPath, 'utf8')) : { entries: [] };
  const { remaining, errors } = applyAllowList(findings, allow);
  if (process.argv.includes('--json')) process.stdout.write(JSON.stringify({ findings: findings.length, remaining, errors }, null, 2) + '\n');
  else { process.stdout.write(`secret scan: ${findings.length} candidate findings, ${allow.entries.length} allow-listed, ${remaining.length} not allow-listed, ${errors.length} allow-list errors\n`); for (const f of remaining) process.stdout.write(`  ${f.path}:${f.line} ${f.rule} ${f.shape} ${f.fingerprint}\n`); for (const e of errors) process.stdout.write(`  ${e}\n`); }
  process.exit(remaining.length > 0 || errors.length > 0 ? 1 : 0);
}
