#!/usr/bin/env node
// Generates docs/trust/signing-keys/index.html from docs/trust/signing-keys/keys.json (deterministic: no clock, no network). `--check` fails when the committed page differs.
// Static page: no script, no external resource, no private material. It is NOT published by this repository change (owner action: see docs/enterprise/KEY_PUBLICATION_AND_PINNING_R76.md).
import { readFileSync, writeFileSync } from 'node:fs';
const DIR = new URL('../docs/trust/signing-keys/', import.meta.url);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function renderPage(list) {
  const rows = list.keys.map((k) => `<tr><td>${esc(k.environment)}</td><td>${esc(k.status === 'not_yet_published' ? 'not yet published' : k.status)}</td><td><code>${esc(k.keyId ?? 'none')}</code></td><td>${esc(k.algorithm)}</td><td><code class="fp">${esc(k.fingerprint ?? 'none')}</code></td><td>${esc(k.validFromUtc ?? 'none')}</td><td>${esc(k.retiredAtUtc ?? 'none')}</td><td>${esc(k.revokedAtUtc ? k.revokedAtUtc + ' (' + (k.revocationStrict ? 'strict: every document of this key fails' : 'documents generated before this instant stay verified') + '): ' + k.revocationReason : 'none')}</td><td>${esc(k.label)}</td></tr>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FirstTry signing keys</title>
<style>:root{color-scheme:light dark;--bg:#fff;--fg:#1a1a1a;--bd:#999;--warn:#7a3b00}@media(prefers-color-scheme:dark){:root{--bg:#161616;--fg:#eee;--bd:#666;--warn:#ffb86b}}body{background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:72rem;padding:1rem}.banner{border:2px solid var(--warn);color:var(--warn);padding:.75rem 1rem;font-weight:600}.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{border:1px solid var(--bd);padding:.4rem .5rem;text-align:left;vertical-align:top}code{word-break:break-all}</style>
</head>
<body>
<h1>FirstTry signing keys</h1>
<p class="banner" role="note">${esc(list.notice)}</p>
<p>List version <strong>${esc(list.version)}</strong>. Publication state: <strong>${esc(list.publicationState)}</strong>. Machine-readable list: <a href="keys.json">keys.json</a> (schema <code>${esc(list.schema)}</code>).</p>
<h2>Keys</h2>
<div class="wrap">
<table>
<thead><tr><th>Environment</th><th>Status</th><th>Key id</th><th>Algorithm</th><th>Fingerprint (SHA-256 of the 32-byte public key)</th><th>Valid from (UTC)</th><th>Retired (UTC)</th><th>Revoked</th><th>Note</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</div>
<h2>What this page is and is not</h2>
<ul>
<li>It lists PUBLIC keys only. No private key, seed or secret is on this page or in keys.json.</li>
<li>A signed evidence pack or delegated extract proves that the delivered files are unchanged and that the holder of one of these keys issued them. It does not prove that every source record was collected, and it does not prove any compliance status.</li>
<li>A key embedded in a pack proves nothing about the issuer. Authenticity requires comparing the fingerprint with a value obtained independently of the pack: this page, and the fingerprint recorded in your own change records.</li>
<li>A staging key and a production key are never interchangeable: each signed document declares its environment, and the verifier rejects a mismatch.</li>
<li>Status: <em>active</em> signs new documents; <em>retired</em> no longer signs but documents generated before its retirement still verify; <em>revoked</em> follows the revocation instant (a strict revocation, used for a compromise, fails every document of that key); <em>not yet published</em> means no fingerprint exists yet and nothing can be pinned.</li>
</ul>
<h2>How to pin and verify</h2>
<ol>
<li>Obtain this page and keys.json over HTTPS from the FirstTry-controlled address you were given, and obtain the verifier files (<code>verify.mjs</code> inside a pack, or <code>tools/verify_evidence_pack.mjs</code> and <code>tools/verify_scoped_extract.mjs</code> from the repository) independently of the pack.</li>
<li>Record the fingerprint of the key for your environment in your own change record and have a second person confirm it against the app administrator page (Signing keys card).</li>
<li>Verify an owner pack: <code>node verify.mjs --trusted-keys keys.json --environment production --require-authentic pack.zip</code> (use <code>staging</code> for a staging pack).</li>
<li>Verify a delegated extract: <code>node verify_scoped_extract.mjs --trusted-keys keys.json --environment production --require-authentic extract.zip</code>.</li>
<li>Alternatively pin a single fingerprint: <code>--trusted-key-fingerprint &lt;fingerprint&gt;</code>. Keep every fingerprint you ever pinned, so older packs keep verifying after a rotation.</li>
<li>A result of <code>VERIFIED_BUT_KEY_LATER_REVOKED</code> means the document was generated before the key was revoked; <code>KEY_REVOKED</code> means it was not. Treat both as findings to review, not as silent passes.</li>
</ol>
<h2>Changes to this list</h2>
<p>The list version is a counter that only increases. A revoked key stays in the list with its instant and reason; entries are never deleted. The list is not signed by a root key at this stage (see the <code>rootKey</code> field of keys.json).</p>
</body>
</html>
`;
}
if (import.meta.url === new URL(process.argv[1], 'file://').href) {
  const list = JSON.parse(readFileSync(new URL('keys.json', DIR), 'utf8'));
  const html = renderPage(list), target = new URL('index.html', DIR);
  if (process.argv.includes('--check')) { let cur = ''; try { cur = readFileSync(target, 'utf8'); } catch { /* missing */ } if (cur !== html) { console.error('signing-keys/index.html differs from keys.json (run node tools/gen_signing_keys_page.mjs)'); process.exit(1); } console.log('signing-keys page matches keys.json'); }
  else { writeFileSync(target, html); console.log('wrote docs/trust/signing-keys/index.html'); }
}
