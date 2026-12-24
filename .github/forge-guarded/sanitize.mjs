// Publishes ONLY explicitly permitted structured lines from credential-bearing CLI output. Everything else is dropped (never echoed).
// usage: <command output> | node sanitize.mjs   (env FORGE_EMAIL is redacted wherever it appears)
import { readFileSync } from 'node:fs';
const PERMITTED = [/^REFUSED: [A-Za-z0-9 ._,()=:-]{1,160}$/, /^remote identity verified \(environment [0-9a-f-]{36}\)$/, /^PLAN target=(dev|prod) app=[0-9a-f-]{36} environment=(staging|development|production) sha=[0-9a-f]{40} guard=[0-9a-f]{40} assets=[0-9a-f]{64} manifest=[A-Za-z0-9_.-]+ manifestSha256=[0-9a-f]{64}( [A-Za-z]+=[A-Za-z0-9_.,:-]{0,64})*$/,
  /^workspace verified: \/[\x20-\x7e]{1,120}$/, /^DRY RUN: nothing deployed$/, /^(Deploying|Deployed|Deployment|Uploading|Packaging|Bundling|Validating|Linting)( [A-Za-z]{1,20}){0,6}\.?$/, /^[✔✖] [A-Za-z]{1,20}( [A-Za-z]{1,20}){0,6}\.?$/u, /^Error: \[[A-Z_]{3,60}\]$/];
export function sanitize(text, email = process.env.FORGE_EMAIL || '') {
  const out = [];
  for (let l of text.replace(/\x1B\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/)) {
    l = l.trimEnd(); if (!l) continue;
    if (email) l = l.split(email).join('[redacted]');
    l = l.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted]').replace(/\bhttps?:\/\/\S+/g, '[url]').replace(/\b(?:ATATT|ghp_|github_pat_|ATCTT|Bearer\s)[A-Za-z0-9_=.-]*/g, '[redacted]').replace(/\b[A-Za-z0-9_-]{32,}\b/g, (t) => (/^[0-9a-f]{40}$|^[0-9a-f]{64}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(t) ? t : '[redacted]'));
    { const m = /^Error: \[([A-Z_]{3,60})\]/.exec(l); if (m) l = 'Error: [' + m[1] + ']'; }
    if (PERMITTED.some((re) => re.test(l))) out.push(l.slice(0, 240));
  }
  return out.slice(0, 60);
}
if (import.meta.url === 'file://' + process.argv[1]) { const l = sanitize(readFileSync(0, 'utf8')); if (l.length) console.log(l.join('\n')); }
