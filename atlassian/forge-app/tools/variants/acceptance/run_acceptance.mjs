#!/usr/bin/env node
// Hosted-staging acceptance harness CLI. DRY by default.
//   node tools/variants/acceptance/run_acceptance.mjs --build <variant build output dir> --variant <name> --env <development|staging> --app-id ari:cloud:ecosystem::app/<uuid> [--site https://<test>.atlassian.net] [--evidence <file>] [--attest V-T1.consent=PASS,...]
//   add --execute --confirm-synthetic-site to run the read-only steps; needs FORGE_API_TOKEN and FORGE_EMAIL in the environment (never as arguments).
// Never deploys, installs, uninstalls, sets variables or writes to Jira. NOT RUN against any hosted install by its author.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runAcceptance, cliAllowed } from './acceptance_lib.mjs';

const APP = resolve(new URL('../../..', import.meta.url).pathname);
const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined; }; const flag = (n) => process.argv.includes(n);
const registry = JSON.parse(readFileSync(join(APP, 'tools/variants/variants.json'), 'utf8'));
let build; try { build = JSON.parse(readFileSync(join(resolve(arg('--build') ?? ''), 'VARIANT_BUILD.json'), 'utf8')); } catch { build = undefined; }
const attest = Object.fromEntries((arg('--attest') ?? '').split(',').filter(Boolean).map((p) => p.split('=')));
const ports = {
  exec: async (argv, childEnv) => { if (!cliAllowed(argv)) throw new Error('COMMAND_NOT_ALLOWED'); const r = spawnSync(argv[0], argv.slice(1), { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...childEnv }, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 }); return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` }; },
  http: async (method, url, headers) => { if (method !== 'GET' || !/^https:\/\/[a-z0-9-]+\.atlassian\.net\//.test(url)) throw new Error('HTTP_NOT_ALLOWED'); const r = await fetch(url, { method: 'GET', headers }); return { status: r.status, text: await r.text() }; },
};
const r = await runAcceptance({ registry, variant: arg('--variant'), env: arg('--env'), appId: arg('--app-id'), site: arg('--site'), build, processEnv: process.env, execute: flag('--execute'), confirmSyntheticSite: flag('--confirm-synthetic-site'), ports, attest });
const out = arg('--evidence'); if (out) writeFileSync(resolve(out), JSON.stringify(r.evidence, null, 2) + '\n');
if (!r.ok) console.error(`[ACCEPTANCE] ${r.refused.length ? `REFUSED: ${r.refused.join(', ')}` : 'STEP FAILURES (see evidence)'}`); else console.log(`[ACCEPTANCE] ${r.evidence.evidenceClass} executed=${r.evidence.executed} steps=${r.evidence.steps.length} manualPending=${r.evidence.summary?.manualPending ?? 0} (not hosted proof)`);
process.exit(r.ok ? 0 : r.refused.length ? 2 : 1);
