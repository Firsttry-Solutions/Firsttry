/**
 * Layer-0 backbone gates: positive and negative controls.
 * The forbidden-string gate and the contract verifier are run against the real tree and against copies with
 * one deliberate defect each, and must fail for the intended reason.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';

const APP = path.resolve(__dirname, '..', '..');
const FORBID = path.join(APP, 'tools/backbone_forbidden_strings.sh');
const CONTRACT = path.join(APP, 'tools/verify_backbone_contract.mjs');

const FILES = [
  'manifest.yml',
  'src/gadget-resolver.ts',
  'src/backbone/forge-entry.ts',
  'src/backbone/scheduler.ts',
  'src/resolvers/refreshNow.ts',
  'src/shared/statusSchema.ts',
  'src/gadget-ui/src/main.ts',
  'src/continuous-drift/scheduled.ts',
  'src/jobs/v565/snapshotScheduleKickoff.ts',
];

function fixture(mutate?: (root: string) => void): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-l0-'));
  for (const f of FILES) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.copyFileSync(path.join(APP, f), path.join(root, f));
  }
  mutate?.(root);
  return root;
}
const forbid = (root: string) =>
  spawnSync('bash', [FORBID], { encoding: 'utf8', env: { ...process.env, FT_L0_ROOT: root } });
const contract = (root: string) =>
  spawnSync('node', [CONTRACT], { encoding: 'utf8', env: { ...process.env, FT_L0_ROOT: root } });
const edit = (root: string, rel: string, fn: (s: string) => string) =>
  fs.writeFileSync(path.join(root, rel), fn(fs.readFileSync(path.join(root, rel), 'utf8')));
const editManifest = (root: string, fn: (m: any) => void) => {
  const p = path.join(root, 'manifest.yml');
  const m = YAML.parse(fs.readFileSync(p, 'utf8'));
  fn(m);
  fs.writeFileSync(p, YAML.stringify(m));
};

describe('forbidden-string gate (fail closed)', () => {
  it('passes on the real tree', () => {
    expect(forbid(APP).status).toBe(0);
  });
  it('FAILS (1) when a response value is a forbidden string', () => {
    const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nconst x = { capturedBy: "UNKNOWN" };\n')));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FORBIDDEN_STRING_FOUND in src/gadget-resolver.ts');
  });
  it('does not count a comparison that merely reads a status', () => {
    const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nif (raw.status === "INITIALIZING") {}\n')));
    expect(r.status).toBe(0);
  });
  it('FAILS (1) when a forbidden value is emitted on a line that also contains === (ternary)', () => {
    const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nconst y = a === b ? "UNKNOWN" : "OK";\n')));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FORBIDDEN_STRING_FOUND in src/gadget-resolver.ts');
  });
  it('does not count a pure !== comparison against the string', () => {
    expect(forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nif (raw.status !== "NOT_AVAILABLE") {}\nif ("UNKNOWN" === raw.x) {}\n'))).status).toBe(0);
  });
  it('FAILS (1) for the template-literal, whitespace-padded and unquoted-key forms (audit-found loopholes)', () => {
    for (const line of ['const a = `UNKNOWN`;', 'const b = " INITIALIZING ";', 'const c = { UNKNOWN: 1 };', 'const d = `${p}`+`NOT_AVAILABLE`;']) {
      const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\n' + line + '\n')));
      expect(r.status, line).toBe(1);
    }
  });
  it('does not count a template-literal comparison that merely reads a status', () => {
    expect(forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nif (raw.status === `UNKNOWN`) {}\n'))).status).toBe(0);
  });
  it('FAILS (3) when a required source file is missing', () => {
    const r = forbid(fixture((root) => fs.rmSync(path.join(root, 'src/backbone/scheduler.ts'))));
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('required source file missing');
  });
  it('FAILS (127) when ripgrep is unavailable instead of passing silently', () => {
    const r = spawnSync('/bin/bash', [FORBID], { encoding: 'utf8', env: { PATH: '/nonexistent', FT_L0_ROOT: APP } });
    expect(r.status).toBe(127);
    expect(r.stderr).toContain('MISSING_REQUIRED_TOOL: rg');
  });
  it('FAILS (2) when the search itself errors', () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-fakerg-'));
    fs.writeFileSync(path.join(bin, 'rg'), '#!/bin/sh\nexit 2\n', { mode: 0o755 });
    const r = spawnSync('/bin/bash', [FORBID], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, FT_L0_ROOT: APP } });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('GATE_ERROR');
  });
});

describe('backbone contract verifier', () => {
  it('passes on the real tree and reports the scheduler state', () => {
    const r = contract(APP);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/BACKBONE_SCHEDULER_STATE=(NOT_WIRED|WIRED)/);
    expect(r.stdout).toContain('refreshNow');
  });
  it('FAILS when a public webtrigger module is added', () => {
    const r = contract(fixture((root) => editManifest(root, (m) => { m.modules.webtrigger = [{ key: 'run', function: 'get-status-snapshot-fn' }]; })));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('webtrigger');
  });
  it('FAILS when the user-initiated refreshNow resolver is removed', () => {
    const r = contract(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s.replace(/resolver\.define\(\s*'refreshNow'/g, "resolver.define('renamed'"))));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('refreshNow');
  });
  it('FAILS when a manifest handler points at a missing source file', () => {
    const r = contract(fixture((root) => editManifest(root, (m) => { m.modules.function[0].handler = 'nowhere/missing.run'; })));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('handler source not found');
  });
  it('FAILS when a handler file no longer exports the named member', () => {
    const r = contract(fixture((root) => editManifest(root, (m) => { m.modules.function[0].handler = 'continuous-drift/scheduled.notExported'; })));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('does not export');
  });
  it('FAILS (2) when manifest.yml is missing', () => {
    const r = contract(fixture((root) => fs.rmSync(path.join(root, 'manifest.yml'))));
    expect(r.status).toBe(2);
  });
  it('FAILS when the scheduler is not wired and NOT_CONFIGURED is unsupported', () => {
    const r = contract(fixture((root) => edit(root, 'src/gadget-ui/src/main.ts', (s) => s.replace(/NOT_CONFIGURED/g, 'X'))));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('NOT_CONFIGURED');
  });
  it('reports WIRED when a scheduledTrigger targets the backbone scheduled handler', () => {
    const r = contract(fixture((root) => editManifest(root, (m) => {
      m.modules.function.push({ key: 'ftBackboneScheduled', handler: 'backbone/forge-entry.scheduled' });
      m.modules.scheduledTrigger.push({ key: 'ft-backbone-scheduler', function: 'ftBackboneScheduled', interval: 'hour' });
    })));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('WIRED(ft-backbone-scheduler:hour)');
  });
  it('FAILS when a backbone trigger uses an unsupported interval', () => {
    const r = contract(fixture((root) => editManifest(root, (m) => {
      m.modules.function.push({ key: 'ftBackboneScheduled', handler: 'backbone/forge-entry.scheduled' });
      m.modules.scheduledTrigger.push({ key: 'ft-backbone-scheduler', function: 'ftBackboneScheduled', interval: 'second' });
    })));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('unsupported interval');
  });
});

describe('proof_backbone_l0.mjs (step 2 of verify:backbone:l0)', () => {
  const PROOF = path.join(APP, 'tools/proof_backbone_l0.mjs');
  it('passes on the real tree without requiring removed manifest functions', () => {
    const r = spawnSync('node', [PROOF], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('contract_checks_clean": true');
  });
  it('still FAILS when a backbone source file is missing', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-proof-'));
    fs.mkdirSync(path.join(copy, 'tools'));
    fs.copyFileSync(PROOF, path.join(copy, 'tools/proof_backbone_l0.mjs'));
    fs.cpSync(path.join(APP, 'src/backbone'), path.join(copy, 'src/backbone'), { recursive: true });
    fs.copyFileSync(path.join(APP, 'manifest.yml'), path.join(copy, 'manifest.yml'));
    fs.rmSync(path.join(copy, 'src/backbone/lock.ts'));
    const r = spawnSync('node', [path.join(copy, 'tools/proof_backbone_l0.mjs')], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Missing backbone file: lock.ts');
  });
});
