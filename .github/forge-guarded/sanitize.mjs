// Publishes ONLY fixed status codes and independently validated structured fields derived from credential-bearing CLI output.
// No line of the CLI output is ever copied through: each published line is rebuilt from a fixed template plus fields that were
// parsed and validated against an exact pattern (and, where an expected value is known, against that value).
// usage: <command output> | node sanitize.mjs   (env DEV_APP_ID / STAGING_ENV_ID: expected identities; FORGE_EMAIL is never published)
import { readFileSync } from 'node:fs';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const REASONS = [['EXPIRED', /expir|too old|lifetime/i], ['SIGNATURE', /signature|signer|signed/i], ['SHA_MISMATCH', /\bsha\b|commit|head|digest|hash/i], ['ENVIRONMENT', /environment|target|app\b|application/i], ['MANIFEST', /manifest|lint|asset/i], ['ALREADY_CONSUMED', /consumed|ledger|already|replay/i], ['RERUN', /attempt|rerun|re-run/i], ['REMOTE', /remote|graphql|identity|network/i]];
const VERBS = new Set(['Deploying', 'Deployed', 'Deployment', 'Uploading', 'Packaging', 'Bundling', 'Validating', 'Linting']);
export function sanitize(text, expect = {}) {
  const dev = expect.DEV_APP_ID ?? process.env.DEV_APP_ID ?? '', stg = expect.STAGING_ENV_ID ?? process.env.STAGING_ENV_ID ?? '';
  const out = [];
  for (let l of text.replace(/\x1B\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/)) {
    l = l.trimEnd(); let m;
    if ((m = /^REFUSED: (.{1,400})$/.exec(l))) { const r = REASONS.find(([, re]) => re.test(m[1])); out.push('REFUSED: code=' + (r ? r[0] : 'OTHER')); }
    else if ((m = new RegExp('^remote identity verified \\(environment (' + UUID + ')\\)$').exec(l))) { if (stg && m[1] === stg) out.push('remote identity verified (environment ' + m[1] + ')'); else out.push('REMOTE_IDENTITY_UNEXPECTED'); }
    else if ((m = new RegExp('^PLAN buildTag=([a-z0-9][a-z0-9._-]{0,63}) target=(dev|prod) app=(' + UUID + ') environment=(staging|development|production) sha=([0-9a-f]{40}) guard=([0-9a-f]{40}) assets=([0-9a-f]{64}) manifest=([A-Za-z0-9_.-]{1,40}) manifestSha256=([0-9a-f]{64})(?: |$)').exec(l))) {
      const okTarget = m[2] === 'dev' && (!dev || m[3] === dev) && m[4] === 'staging';
      out.push(okTarget ? `PLAN buildTag=${m[1]} target=${m[2]} app=${m[3]} environment=${m[4]} sha=${m[5]} guard=${m[6]} assets=${m[7]} manifest=${m[8]} manifestSha256=${m[9]}` : 'PLAN_UNEXPECTED_TARGET');
    }
    else if (/^workspace verified: \//.test(l)) out.push('WORKSPACE_VERIFIED');
    else if (l === 'DRY RUN: nothing deployed') out.push('DRY RUN: nothing deployed');
    else if ((m = /^Error: \[([A-Z][A-Z_]{2,40})\]/.exec(l))) out.push('FORGE_ERROR code=' + m[1]);
    else if ((m = /^([✔✖])\s/u.exec(l))) out.push(m[1] === '✔' ? 'STEP_OK' : 'STEP_FAILED');
    else if ((m = /^([A-Za-z]+)\b/.exec(l)) && VERBS.has(m[1])) out.push('PROGRESS verb=' + m[1]);
  }
  return out.slice(0, 60);
}
// D6: FORGE_DIAG is printed FIRST: the workflow keeps only the first 20 lines (head -n 20) and progress lines must never push it out.
// D6: the only diagnostic fields published from a Forge CLI failure: the bracketed error code (or NONE; 401/403/429/5xx carry none) and the request id ONLY when it is a UUID or 32 hex digits.
// The CLI 16.2.0 never prints an HTTP status. Observed carriers: '(requestId: <id>)', 'following request ID: <id>', 'requestId=<id>'; message text can span lines. No other text is copied.
const RID = new RegExp('(?:requestId[:=]\\s*|request ID:\\s*)(' + UUID + '|[0-9a-f]{32})(?![0-9a-f-])', 'i');
export function diagnose(text) {
  const t = String(text ?? '').replace(/\x1B\[[0-9;?]*[A-Za-z]/g, '');
  if (t.trim() === '') return null;
  const c = /Error: \[([A-Z][A-Z_]{2,40})\]/.exec(t), r = RID.exec(t);
  return `FORGE_DIAG code=${c ? c[1] : 'NONE'} request_id=${r ? r[1].toLowerCase() : 'NONE'}`;
}
if (import.meta.url === 'file://' + process.argv[1]) { const raw = readFileSync(0, 'utf8'); const l = sanitize(raw); const d = diagnose(raw); if (d) l.unshift(d); if (l.length) console.log(l.join('\n')); }
