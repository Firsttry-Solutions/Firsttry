// Runs the REAL pinned @forge/cli (from the committed lockfile) against a local mock Atlassian GraphQL gateway (FORGE_GRAPHQL_GATEWAY is an official override of the CLI).
// The CLI's own argument parser, command code, JSON printing, error mapping and exit codes are exercised for real; only the server's replies are canned, and each reply follows the exact GraphQL document the CLI sends.
// Credentials used here are the literal dummy strings below (never real).
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const DEV_APP = '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', APP_ARI = `ari:cloud:ecosystem::app/${DEV_APP}`, SITE = 'one-atlas-y8y2x.atlassian.net', CLOUD = '11111111-2222-3333-4444-555555555555';
export const forgeBin = () => process.env.FORGE_BIN || new URL('../../forge-validation/node_modules/.bin/forge', import.meta.url).pathname;
export const MANIFEST = `modules: {}\napp:\n  id: ${APP_ARI}\n  runtime:\n    name: nodejs22.x\n`;

export async function startMock(handlers) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      let j = {}; try { j = JSON.parse(b); } catch { /* ignore */ }
      const op = j.operationName || (/(?:query|mutation)\s+(\w+)/.exec(j.query || '') || [])[2] || 'anon';
      calls.push({ op, vars: j.variables });
      res.setHeader('content-type', 'application/json');
      const h = handlers[op];
      if (typeof h === 'function') { const r = h(j.variables, calls); if (r && r.__status) { res.statusCode = r.__status; res.end('{}'); return; } res.end(JSON.stringify(r)); return; }
      res.end(JSON.stringify(h !== undefined ? h : { data: null, errors: [{ message: 'mock: unhandled ' + op }] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/graphql`, calls, close: () => new Promise((r) => srv.close(r)) };
}

let HOME;
export function runForge(args, mockUrl, { manifest = MANIFEST, timeoutMs = 60000 } = {}) {
  const bin = forgeBin(); if (!existsSync(bin)) throw new Error('pinned Forge CLI not installed at ' + bin + ' (npm ci --ignore-scripts in .github/forge-validation)');
  HOME ??= mkdtempSync(join(tmpdir(), 'ft-forge-home-'));
  const ws = mkdtempSync(join(tmpdir(), 'ft-forge-ws-')); writeFileSync(join(ws, 'manifest.yml'), manifest);
  const env = { PATH: process.env.PATH, HOME, XDG_CONFIG_HOME: HOME, CI: '1', FORGE_GRAPHQL_GATEWAY: mockUrl, FORGE_EMAIL: 'dummy@example.invalid', FORGE_API_TOKEN: 'dummy-not-a-secret' };
  return new Promise((resolve) => {
    const settings = spawn(bin, ['settings', 'set', 'usage-analytics', 'false'], { cwd: ws, env });
    settings.on('close', () => {
      const p = spawn(bin, args, { cwd: ws, env }); let out = '', err = '';
      p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
      const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
      p.on('close', (rc) => { clearTimeout(t); resolve({ rc, stdout: out, stderr: err }); });
    });
  });
}

// ---- canned replies that follow the CLI's own documents ----
export const user = { data: { me: { user: { name: 'Test User', accountStatus: 'active', accountId: 'acc-1' } } } };
export const envDetails = (type = 'STAGING') => ({ data: { app: { name: 'FirstTry', environmentByKey: { id: '84a4fd46-1d6f-4df2-8e15-7fb9529974a0', type } } } });
export const node = (o = {}) => ({ id: 'ari:cloud:ecosystem::installation/aaaa-bbbb', installationContext: `ari:cloud:jira::site/${CLOUD}`, secondaryInstallationContexts: [], appEnvironment: { key: 'staging', type: 'STAGING' }, appEnvironmentVersion: { isLatest: true, version: '3.0.0', permissions: [] }, computeVersion: { isLatest: true, version: '3.0.0', permissions: [] }, ...o });
export const installs = (nodes) => ({ data: { ecosystem: { appInstallationsByApp: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
export const host = (h = SITE) => ({ data: { tenantContexts: [{ hostName: h }] } });
export const dnode = (o = {}) => ({ status: 'DONE', environmentKey: 'staging', buildTag: 'tag-1', expiryStatus: null, expiryTime: null, majorVersion: { version: '3.0.0' }, createdBy: { accountId: 'a', accountStatus: 'active', name: 'Deployer Person' }, createdAt: '2026-12-25T14:04:10.000Z', ...o });
export const deploys = (nodes) => ({ data: { app: { deployments: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
export const listHandlers = (over = {}) => ({ forge_cli_getUserDetails: user, forge_cli_getApplicationEnvironmentDetails: envDetails(), forge_cli_getEcosystemInstallationsByApp: installs([]), forge_cli_getHostnameForTenantContextsByCloudIds: host(), getAppDeployments: deploys([dnode()]), ...over });
export const installHandlers = (over = {}) => ({
  ...listHandlers(), getAppEnforcementMetadata: { data: { appEnforcementMetadata: null } },
  forge_cli_getApplicationVersionListByMajor: { data: { app: { appFeatures: [], environmentByKey: { id: '84a4fd46-1d6f-4df2-8e15-7fb9529974a0', type: 'STAGING', versions: { nodes: [{ id: 'ver-3', version: '3.0.0', isLatest: true, installationTarget: null, requiredProducts: [], permissions: [] }] } } } } },
  forge_cli_getApplicationEnvironmentLatestVersions: { data: { app: { appFeatures: [], environmentByKey: { id: '84a4fd46-1d6f-4df2-8e15-7fb9529974a0', type: 'STAGING', versions: { nodes: [{ version: '3.0.0', isLatest: true, installationTarget: null, requiredProducts: [], permissions: [] }] } } } } },
  getTenantContextDetails: { data: { tenantContexts: [{ cloudId: CLOUD, activationIdByProduct: { active: 'act-1' } }] } },
  forge_cli_installApplication: { data: { installApp: { success: true, taskId: 'task-1', installationId: null, errors: null } } },
  forge_cli_getInstallationTask: { data: { appInstallationTask: { state: 'COMPLETE', errors: null } } }, ...over,
});
