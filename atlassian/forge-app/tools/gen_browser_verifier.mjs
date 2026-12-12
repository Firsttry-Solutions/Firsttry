#!/usr/bin/env node
// Generates tools/browser_verifier/offline-verifier.html from tools/verify_evidence_pack.mjs (the verification code is COPIED, not re-implemented), the pure-JS shim of the four Node
// primitives it uses (tools/browser_verifier/shim.part), the page logic (ui.js) and the template. Deterministic. `node tools/gen_browser_verifier.mjs --check` fails when the committed file is stale.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url)); const rd = (p) => readFileSync(join(here, p), 'utf8');
export function buildBrowserVerifier() {
  const src = rd('verify_evidence_pack.mjs'); const cut = src.indexOf('const isMain = ');
  if (cut < 0) throw new Error('verifier main block marker not found');
  let body = src.slice(0, cut).replace(/^#!.*\n/, '').replace(/^import .*$/gm, '').replace(/^export \{[^}]*\};?\s*$/gm, '').replace(/^export (function|const|class) /gm, '$1 ');
  if (/\bimport\b\s*[({'"]|\bprocess\.|\brequire\(|node:/.test(body.replace(/\/\/.*$/gm, ''))) throw new Error('verifier body still uses a Node-only API');
  const html = rd('browser_verifier/template.html');
  return html.replace('/*SHIM*/', () => rd('browser_verifier/shim.part')).replace('/*VERIFIER*/', () => body).replace('/*UI*/', () => rd('browser_verifier/ui.part'));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(here, 'browser_verifier/offline-verifier.html'); const html = buildBrowserVerifier();
  if (process.argv.includes('--check')) { const cur = existsSync(out) ? readFileSync(out, 'utf8') : ''; if (cur !== html) { console.error('STALE: run node tools/gen_browser_verifier.mjs'); process.exit(1); } console.log('browser verifier is current'); }
  else { writeFileSync(out, html); console.log('wrote ' + out + ' (' + html.length + ' bytes)'); }
}
