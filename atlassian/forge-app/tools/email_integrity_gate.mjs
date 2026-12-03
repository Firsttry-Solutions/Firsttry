#!/usr/bin/env node
/**
 * Email Integrity Gate - Enterprise Docs Only (contact-channels-being-set-up state)
 * Node v20 ESM — No external dependencies.
 *
 * No contact address is verified for FirstTry Evidence, so the approved-address allowlist (tools/email_allowlist.txt)
 * is EMPTY (it may only hold comment lines) and this gate enforces:
 * 1. NO e-mail address of any kind appears in the enterprise docs (any address is "not in the approved allowlist");
 * 2. No placeholder patterns (example.com, @firsttry.app, [Your Jurisdiction], TBD, TODO);
 * 3. The contact documents that used to carry an address MUST state "contact channel being set up" instead
 *    (REQUIRED_STATEMENT below), as real text (an HTML comment does not count).
 * To publish an address the owner verifies it first, then changes the allowlist, REQUIRED_PRESENCE and this gate's
 * self-test together in one reviewed change.
 *
 * Scans ONLY enterprise docs:
 *   atlassian/forge-app/docs/trust/**
 *   atlassian/forge-app/docs/operations/**
 *   atlassian/forge-app/docs/procurement/**
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');

// Load allowlist
const allowlistPath = path.join(__dirname, 'email_allowlist.txt');
const allowlist = new Set(
  fs.readFileSync(allowlistPath, 'utf-8')
    .split('\n').map(e => e.trim()).filter(e => e && !e.startsWith('#'))
);

// docs/CONTACTS_VERIFIED.json is the single verified-contact source; its addresses are approved here too
const verifiedPath = path.join(repoRoot, 'docs', 'CONTACTS_VERIFIED.json');
if (fs.existsSync(verifiedPath)) {
  for (const e of JSON.parse(fs.readFileSync(verifiedPath, 'utf-8')).verified_contacts || []) if (e.address) allowlist.add(e.address);
}

// Email regex
const emailRegex = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

// Placeholder patterns that must NEVER appear
const PLACEHOLDER_PATTERNS = [
  'example.com', 'example.org', 'yourcompany', 'placeholder',
  '@firsttry.app', '[Your Jurisdiction]', 'TBD@', '@example.'
];
// Full-word forbidden tokens (case-insensitive, not inside URLs or code)
const PLACEHOLDER_TOKENS = ['\\bTBD\\b', '\\bTODO\\b'];

// REQUIRED STATEMENT: these docs MUST say that the contact channel is being set up (they used to carry an address)
const REQUIRED_STATEMENT = /contact channels? (?:is |are )?being set up/i;
const REQUIRED_PRESENCE = [
  'atlassian/forge-app/docs/trust/SECURITY_CONTACT.md',
  'atlassian/forge-app/docs/trust/VULNERABILITY_DISCLOSURE_POLICY.md',
  'atlassian/forge-app/docs/trust/SECURITY_TXT.md',
  'atlassian/forge-app/docs/procurement/ENTERPRISE_SECURITY_PACK_INDEX.md',
  'atlassian/forge-app/docs/operations/SUPPORT_POLICY.md',
  'atlassian/forge-app/docs/operations/SLA.md',
  'atlassian/forge-app/docs/trust/PRIVACY_POLICY.md',
  'atlassian/forge-app/docs/trust/DATA_CLASSIFICATION_AND_PII.md',
  'atlassian/forge-app/docs/trust/UNINSTALL_DELETION.md',
  'atlassian/forge-app/docs/trust/SUBPROCESSORS.md',
  'atlassian/forge-app/docs/trust/TERMS_OF_SERVICE.md',
  'atlassian/forge-app/docs/operations/INCIDENT_RESPONSE_PLAN.md'
];

const errors = [];
const fileStatement = new Map(); // relPath -> boolean (statement present outside comments)

function findMd(dir, results = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const fp = path.join(dir, e.name);
    if (e.isDirectory()) findMd(fp, results);
    else if (e.isFile() && e.name.endsWith('.md')) results.push(fp);
  }
  return results;
}

function scanFile(abs, rel) {
  if (!fs.existsSync(abs)) return;
  const content = fs.readFileSync(abs, 'utf-8');

  // Check literal placeholder strings
  for (const p of PLACEHOLDER_PATTERNS) {
    if (content.includes(p)) errors.push(`PLACEHOLDER [${rel}]: Found pattern "${p}"`);
  }
  // Check whole-word placeholder tokens (TBD, TODO) — skip lines that are code fences or URLs
  for (const tok of PLACEHOLDER_TOKENS) {
    const re = new RegExp(tok, 'i');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('```') || trimmed.startsWith('//') || trimmed.startsWith('#!')) continue;
      if (re.test(line) && !line.includes('http')) {
        errors.push(`PLACEHOLDER [${rel}]: Found token "${tok.replace(/\\b/g, '')}" in: ${trimmed.slice(0, 80)}`);
        break; // one error per file per token
      }
    }
  }

  // Extract emails
  const found = new Set([...content.matchAll(emailRegex)].map(m => m[0]));
  fileStatement.set(rel, REQUIRED_STATEMENT.test(content.replace(/<!--[\s\S]*?-->/g, '')));

  // Allowlist check
  for (const email of found) {
    if (!allowlist.has(email)) errors.push(`DISALLOWED_EMAIL [${rel}]: "${email}" not in approved allowlist`);
  }
}

// Build file list — scan ONLY enterprise docs dirs
const allFiles = [];
for (const dir of [
  path.join(repoRoot, 'atlassian/forge-app/docs/trust'),
  path.join(repoRoot, 'atlassian/forge-app/docs/operations'),
  path.join(repoRoot, 'atlassian/forge-app/docs/procurement')
]) {
  if (fs.existsSync(dir)) allFiles.push(...findMd(dir).map(fp => ({ abs: fp, rel: path.relative(repoRoot, fp) })));
}

console.log('🔍 Email Integrity Gate');
console.log('═'.repeat(50));
console.log(`\nAllowlist (${allowlist.size} approved addresses; none are verified)`);
console.log(`\nScanning ${allFiles.length} enterprise docs...`);

for (const { abs, rel } of allFiles) scanFile(abs, rel);

// Required statement checks
for (const doc of REQUIRED_PRESENCE) {
  const present = fileStatement.get(doc);
  if (present === undefined) {
    errors.push(`MISSING_REQUIRED_DOC [${doc}]: file does not exist — required to state "contact channel being set up"`);
  } else if (!present) {
    errors.push(`REQUIRED_MISSING [${doc}]: must state "contact channel being set up" (outside HTML comments)`);
  }
}

if (errors.length === 0) {
  console.log('\n✅ ALL CHECKS PASSED');
  console.log('Summary:');
  console.log(`  • Files scanned: ${allFiles.length}`);
  console.log(`  • No disallowed emails detected`);
  console.log(`  • No placeholder patterns found`);
  console.log(`  • Required "contact channel being set up" statements: all present`);
  process.exit(0);
} else {
  console.error('\n❌ EMAIL INTEGRITY VIOLATIONS DETECTED');
  console.error('\nErrors (sorted):');
  errors.sort().forEach(e => console.error(`  ${e}`));
  console.error(`\nTotal violations: ${errors.length}`);
  process.exit(1);
}
