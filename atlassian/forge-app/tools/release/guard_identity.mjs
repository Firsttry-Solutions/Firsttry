// Guard identity checker (production code, used by tests/release/guardIdentity.test.ts and callable from CI).
// Input: { [repoRelativePath]: text }. Output: list of problems; empty = every place names the SAME full guard commit and the SAME full guard file hash.
// Rules: the expected commit is the one in candidate_binding.mjs (GUARD_SHA); every required place must contain it in full; EVERY occurrence of a guard commit or guard file hash
// field anywhere in the supplied files must equal the single expected value (so a second, different value fails); the superseded guard commits are refused in full.
export const PLACES = {
  binding: 'atlassian/forge-app/tools/release/candidate_binding.mjs',
  deploy: '.github/workflows/forge-guarded-staging-deploy.yml',
  install: '.github/workflows/forge-guarded-staging-install.yml',
  cliCompat: '.github/workflows/forge-guarded-cli-compat.yml',
  integration: '.github/workflows/forge-guarded-integration-selftests.yml',
  installLib: '.github/forge-guarded/install_lib.mjs',
  owner: '.github/forge-guarded/OWNER_SETUP.md',
};
// workflows that carry GUARD_FILE_SHA256 (the others only fetch the commit)
const NEED_HASH = ['deploy', 'install', 'cliCompat', 'owner'];
export const SUPERSEDED = ['7ad87b9df9118551a6bb75b093c9d5656487aaf8', 'b13b39af'.padEnd(40, '?')];
const H40 = /^[0-9a-f]{40}$/, H64 = /^[0-9a-f]{64}$/;
const q = '["\']?';
const FIELDS40 = [new RegExp(`GUARD_CODE_SHA\\s*[:=]\\s*${q}([0-9A-Fa-f]{6,})\\b${q}`, 'g'), new RegExp(`GUARD_SHA\\s*=\\s*${q}([0-9A-Fa-f]{6,})\\b${q}`, 'g'), new RegExp(`guardSha\\s*:\\s*${q}([0-9A-Fa-f]{6,})\\b${q}`, 'g')];
const FIELDS64 = [new RegExp(`GUARD_FILE_SHA256\\s*[:=]\\s*${q}([0-9A-Fa-f]{6,})\\b${q}`, 'g')];

/** Every 40-hex / 64-hex value in the places that carry the guard identity must be one of: the guard commit, the guard file hash, an action pin (`@<40hex>` after `uses:`), one of the named
 *  pinned inputs below, or (integration workflow only) the historical candidate. Anything else is a SECOND value beside the right one ("<commit> or <other>", "may also be ...", a second constant). */
export const NAMED_PINNED_FIELDS = ['FORGE_LOCK_SHA256', 'ALLOWED_SIGNERS_SHA256', 'FORGE_PKG_SHA256'];
export const HISTORICAL_CANDIDATE_FILE = '.github/workflows/forge-guarded-integration-selftests.yml';
export const HISTORICAL_CANDIDATE = '89d1026a69f7f82c545f55cb76c55cbfa4a20b01';
export function extraHexValues(files, SHA, HASH) {
  const why = [];
  for (const p of Object.values(PLACES)) {
    const t = files[p]; if (typeof t !== 'string') continue;
    for (const m of t.matchAll(/(?<![0-9A-Za-z])([0-9a-f]{40}|[0-9a-f]{64})(?![0-9A-Za-z])/g)) {
      const v = m[1], before = t.slice(Math.max(0, m.index - 60), m.index);
      if (v === SHA || v === HASH) continue;
      if (v.length === 40 && /uses:\s*[\w./-]+@$/.test(before)) continue;
      if (NAMED_PINNED_FIELDS.some((f) => new RegExp(`${f}\\s*[:=]\\s*["']?$`).test(before))) continue;
      if (v === HISTORICAL_CANDIDATE && p === HISTORICAL_CANDIDATE_FILE) continue;
      why.push(`${p}: a second hex value ${v.slice(0, 12)}\u2026 (${v.length}) beside the guard identity; only the guard commit, the guard file hash, action pins and the named pinned inputs may appear`);
    }
    // a short form (8 to 39 hex) that is a prefix of a SUPERSEDED or any other commit is caught by the superseded rules; a short form of a different value next to the word guard is refused
    for (const m of t.matchAll(/guard (?:commit|file|code|sha|hash)[^\n]{0,40}?(?<![0-9A-Za-z])([0-9a-f]{8,39})(?![0-9A-Za-z])/gi)) { const v = m[1]; if (!SHA.startsWith(v) && !/^[0-9a-f]+$/.test(v)) continue; if (/^[0-9a-f]{8,39}$/.test(v) && /\d/.test(v) && /[a-f]/.test(v) && !SHA.startsWith(v) && !HASH.startsWith(v)) why.push(`${p}: a short hex value ${v} is named next to "guard" and is not a prefix of the guard commit or file hash`); }
  }
  return why;
}
export function checkGuardIdentity(files, { supersededFull = ['7ad87b9df9118551a6bb75b093c9d5656487aaf8'], supersededPrefixes = ['b13b39af', '9d048b1d', 'ee1ffd4e'] } = {}) {
  const why = [];
  for (const [k, p] of Object.entries(PLACES)) if (typeof files[p] !== 'string') why.push(`${k}: ${p} not supplied`);
  if (why.length) return why;
  const m = files[PLACES.binding].match(/^export const GUARD_SHA = '([0-9a-f]{40})';$/m);
  if (!m) return ['candidate_binding.mjs GUARD_SHA is not exactly one full 40-hex commit'];
  const SHA = m[1];
  const dm = files[PLACES.deploy].match(/^ {2}GUARD_FILE_SHA256: "([0-9a-f]{64})"$/m);
  if (!dm) return ['deploy workflow GUARD_FILE_SHA256 is not one full 64-hex hash'];
  const HASH = dm[1];
  const installHeader = files[PLACES.install].split('\n').slice(0, 8).join('\n');
  for (const k of Object.keys(PLACES)) {
    const t = files[PLACES[k]];
    if (!t.includes(SHA)) why.push(`${k}: does not contain the full guard commit`);
    if (NEED_HASH.includes(k) && !t.includes(HASH)) why.push(`${k}: does not contain the full guard file hash`);
  }
  if (!installHeader.includes(SHA) || !installHeader.includes(HASH)) why.push('install workflow header comment does not name the full guard commit and file hash');
  for (const [p, t] of Object.entries(files)) {
    for (const re of FIELDS40) for (const x of t.matchAll(new RegExp(re.source, 'g'))) { if (x[1].startsWith('$') ) continue; if (x[1] !== SHA) why.push(`${p}: guard commit field has "${x[1]}", expected the single full commit`); }
    for (const re of FIELDS64) for (const x of t.matchAll(new RegExp(re.source, 'g'))) { if (x[1] !== HASH) why.push(`${p}: GUARD_FILE_SHA256 has "${x[1]}", expected the single full hash`); }
    for (const s of supersededFull) if (t.includes(s)) why.push(`${p}: contains superseded guard commit ${s}`);
    for (const pre of supersededPrefixes) for (const x of t.matchAll(new RegExp(`\\b${pre}[0-9a-f]{32}\\b`, 'g'))) why.push(`${p}: contains superseded guard commit ${x[0]}`);
    // a 64-hex value in a guard file-hash context that is not the pinned one
    for (const x of t.matchAll(/guard file[^\n]{0,80}?\b([0-9a-f]{64})\b/gi)) if (x[1] !== HASH) why.push(`${p}: a different guard file hash is named in prose`);
    for (const x of t.matchAll(/release guard[^\n]{0,80}?\b([0-9a-f]{40})\b/gi)) if (x[1] !== SHA) why.push(`${p}: a different guard commit is named in prose`);
  }
  why.push(...extraHexValues(files, SHA, HASH));
  // an 8-char-prefix style check is never accepted: the field must be the full 40/64
  if (!H40.test(SHA) || !H64.test(HASH)) why.push('guard identity constants are not full-length hex');
  return [...new Set(why)];
}
