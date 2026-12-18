#!/usr/bin/env node
// ONLINE vulnerability OBSERVATION (not a gate, not reproducible): runs `npm audit --omit=dev --json` against the advisory service and summarises it together with the lockfile digest it applied to.
//   node tools/procurement/audit_observation.mjs [--out <file>]
// Why this is not a CI gate: no offline advisory database is available in this repository or environment (no osv-scanner / trivy / grype and no vendored advisory data), and an online result changes with the
// advisory database, so a pinned test would be flaky or false. The status is recorded in docs/trust/generated/vulnerability_scan_status.json as BLOCKED_EXTERNAL.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sha256 } from './lock_lib.mjs';

const APP = resolve(new URL('../..', import.meta.url).pathname);
/** Pure: the summary of an `npm audit --json` report (auditReportVersion 2). Anything else is UNPARSEABLE, never "clean". */
export function summariseAudit(json) {
  const m = json?.metadata?.vulnerabilities; if (json?.auditReportVersion !== 2 || !m || typeof m.total !== 'number') return { status: 'UNPARSEABLE' };
  return { status: m.total === 0 ? 'NO_KNOWN_ADVISORIES_AT_OBSERVATION' : 'ADVISORIES_REPORTED', counts: { info: m.info, low: m.low, moderate: m.moderate, high: m.high, critical: m.critical, total: m.total }, runtimeDependencies: json.metadata?.dependencies?.prod ?? null };
}
export function observe({ lockText, run, nowIso = () => new Date().toISOString() }) {
  const r = run(['audit', '--omit=dev', '--json']); let parsed = null; try { parsed = JSON.parse(r.stdout); } catch { /* unparseable */ }
  return { schema: 'firsttry.vulnerability_observation/1', evidenceClass: 'ONLINE_OBSERVATION_NOT_REPRODUCIBLE', observedAtUtc: nowIso(), lockfileSha256: sha256(lockText), summary: r.error ? { status: 'AUDIT_SERVICE_UNREACHABLE' } : summariseAudit(parsed),
    claims: 'What the npm advisory service reported for the runtime dependencies of this lockfile at the observation time. Not a guarantee of absence of vulnerabilities; not repeatable offline.' };
}
if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const lockText = readFileSync(join(APP, 'package-lock.json'), 'utf8');
  const o = observe({ lockText, run: (args) => { const p = spawnSync('npm', args, { cwd: APP, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 }); return { stdout: p.stdout ?? '', error: p.error || p.status === null }; } });
  const i = process.argv.indexOf('--out'); if (i > -1) writeFileSync(resolve(process.argv[i + 1]), JSON.stringify(o, null, 2) + '\n'); console.log(JSON.stringify(o.summary));
}
