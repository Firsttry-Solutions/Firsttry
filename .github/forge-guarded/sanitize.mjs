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
    else if ((m = new RegExp('^PLAN target=(dev|prod) app=(' + UUID + ') environment=(staging|development|production) sha=([0-9a-f]{40}) guard=([0-9a-f]{40}) assets=([0-9a-f]{64}) manifest=([A-Za-z0-9_.-]{1,40}) manifestSha256=([0-9a-f]{64})(?: |$)').exec(l))) {
      const okTarget = m[1] === 'dev' && (!dev || m[2] === dev) && m[3] === 'staging';
      out.push(okTarget ? `PLAN target=${m[1]} app=${m[2]} environment=${m[3]} sha=${m[4]} guard=${m[5]} assets=${m[6]} manifest=${m[7]} manifestSha256=${m[8]}` : 'PLAN_UNEXPECTED_TARGET');
    }
    else if (/^workspace verified: \//.test(l)) out.push('WORKSPACE_VERIFIED');
    else if (l === 'DRY RUN: nothing deployed') out.push('DRY RUN: nothing deployed');
    else if ((m = /^Error: \[([A-Z][A-Z_]{2,40})\]/.exec(l))) out.push('FORGE_ERROR code=' + m[1]);
    else if ((m = /^([✔✖])\s/u.exec(l))) out.push(m[1] === '✔' ? 'STEP_OK' : 'STEP_FAILED');
    else if ((m = /^([A-Za-z]+)\b/.exec(l)) && VERBS.has(m[1])) out.push('PROGRESS verb=' + m[1]);
  }
  return out.slice(0, 60);
}
if (import.meta.url === 'file://' + process.argv[1]) { const l = sanitize(readFileSync(0, 'utf8')); if (l.length) console.log(l.join('\n')); }
