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
  }, 120_000);   // R67: the tree walk grew with the enterprise modules; 10 s default timed out under a loaded runner
  it('FAILS (1) when a response value is a forbidden string', () => {
    const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nconst x = { capturedBy: "UNKNOWN" };\n')));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FORBIDDEN_STRING_FOUND'); expect(r.stderr).toContain('src/gadget-resolver.ts');
  });
  it('FAILS (1) if the fallback metadata regresses to capturedBy "UNKNOWN" (the real emission this gate found on main)', () => {
    const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s.replace('capturedBy: "NOT_RECORDED"', 'capturedBy: "UNKNOWN"'))));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('src/gadget-resolver.ts');
  });
  it('does not count a comparison that merely reads a status', () => {
    const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nif (raw.status === "NOT_AVAILABLE") {}\n')));
    expect(r.status).toBe(0);
  });
  it('FAILS (1) when a forbidden value is emitted on a line that also contains === (ternary)', () => {
    const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nconst y = a === b ? "UNKNOWN" : "OK";\n')));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FORBIDDEN_STRING_FOUND'); expect(r.stderr).toContain('src/gadget-resolver.ts');
  });
  it('does not count a pure !== comparison against the string', () => {
    expect(forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\nif (raw.status !== "NOT_AVAILABLE") {}\nif ("UNKNOWN" === raw.x) {}\n'))).status).toBe(0);
  });
  it('FAILS (1) for the template-literal, whitespace-padded and unquoted-key forms (audit-found loopholes)', () => {
    for (const line of ['const a = `UNKNOWN`;', 'const b = " NOT_AVAILABLE ";', 'const c = { UNKNOWN: 1 };', 'const d = `${p}`+`NOT_AVAILABLE`;']) {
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
  it('FAILS (127) when node is unavailable instead of passing silently', () => {
    const r = spawnSync('/bin/bash', [FORBID], { encoding: 'utf8', env: { PATH: '/nonexistent', FT_L0_ROOT: APP } });
    expect(r.status).toBe(127);
    expect(r.stderr).toContain('MISSING_REQUIRED_TOOL: node');
  });
  it('FAILS (2) when a scanned path cannot be read as a file (gate error, never a silent pass)', () => {
    const r = forbid(fixture((root) => { fs.rmSync(path.join(root, 'src/backbone/scheduler.ts')); fs.mkdirSync(path.join(root, 'src/backbone/scheduler.ts')); }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('GATE_ERROR');
  });
  describe('syntax-tree controls: every quoting and construction form is caught (exit 1)', () => {
    const emit = (line: string) => forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\n' + line + '\n')));
    const BAD = [
      `const a = { status: 'UNKNOWN' };`,
      `const a = { status: "UNKNOWN" };`,
      'const a = { status: `UNKNOWN` };',
      `const a = { status: ' NOT_AVAILABLE ' };`,
      `const a = { status: "UNK" + "NOWN" };`,
      `const a = { status: 'NOT_' + 'AVAILABLE' };`,
      `const a = { status: ["UNK", "NOWN"].join("") };`,
      `const a = { status: "UNKNOWN".concat("") };`,
      `const a = { status: "unknown".toUpperCase() };`,
      'const a = { status: `${p}NOT_AVAILABLE` };',
      `const K = "UNKNOWN"; const a = { status: K };`,
      `const K1 = "NOT_"; const K2 = "AVAILABLE"; const a = { status: K1 + K2 };`,
      `const a = { UNKNOWN: 1 };`,
      `const a = { "NOT_AVAILABLE": 1 };`,
      `const a = { ['NOT_AVAILABLE']: 1 };`,
      `const a = x ? 'UNKNOWN' : y;`,
      `const a = (x === y) ? "UNKNOWN" : "OK";`,
      `function f(s: string) { switch (s) { case 'UNKNOWN': return 1; } }`,
      `const a = { riskTier: 'LOW', status: 'UNKNOWN' };`,
      `const a = { status: x || 'NOT_AVAILABLE' };`,
      `return { status: 'NOT_AVAILABLE' };`,
      // audit-found bypass forms (final delta audit)
      `const p = ["UNK", "NOWN"]; const a = { status: p.join("") };`,
      `const p = ["UNK", "NOWN"]; const a = { status: [...p].join("") };`,
      `const [p, q] = ["UNK", "NOWN"]; const a = { status: p + q };`,
      `let p = "UNK"; p += "NOWN"; const a = { status: p };`,
      `const o = { a: "UNK" }; const a = { status: o.a + "NOWN" };`,
      `const a = { status: "xUNKNOWN".slice(1) };`,
      `const a = { status: "UNKNOWNx".substring(0, 7) };`,
      `const a = { status: "UNKNOWNZ".split("Z")[0] };`,
      `const a = { status: "NWONKNU".split("").reverse().join("") };`,
      `const a = { status: "NOT_AVAILABLE".replace("X", "") };`,
      `const a = { status: "OWN".padStart(7, "UNKN") };`,
      `const a = { status: String.fromCharCode(85, 78, 75, 78, 79, 87, 78) };`,
      `const a = { status: atob("VU5LTk9XTg==") };`,
      `const { s } = { s: "UNKNOWN" }; const a = { status: s };`,
      `const a = { status: cond ? "OK" : "NOT_AVAILABLE" };`,
      // INITIALIZING stays forbidden (main's gate forbade it in proof_backbone_l0.mjs and assertNoUnknownStrings; not weakened)
      `const a = { status: 'INITIALIZING' };`,
      'const a = { status: `INITIALIZING` };',
      `const a = { status: ["INITIAL", "IZING"].join("") };`,
    ];
    it('scope-aware: a benign same-named variable elsewhere cannot mask a forbidden one, and cannot create a false finding', () => {
      const masked = emit('function f1() { const x = "UNKNOWN"; return { status: x }; }\nfunction f2() { const x = "OK"; return { status: x }; }');
      expect(masked.status).toBe(1);
      const benign = emit('function g1() { const riskTier = "UNKNOWN"; return { riskTier }; }\nfunction g2() { const riskTier = "OK"; const y = "OK"; return { status: y, riskTier }; }');
      expect(benign.status).toBe(0);
    });
    it('catches constants imported with a .js specifier, via export { X as Y }, and via export default', () => {
      const cases: [string, string, string][] = [
        ['export const K = "UNKNOWN";', 'import { K } from "./consts.js";', 'K'],
        ['const Q = "NOT_AVAILABLE"; export { Q as K };', 'import { K } from "./consts";', 'K'],
        ['export default "NOT_AVAILABLE";', 'import K from "./consts";', 'K'],
      ];
      for (const [def, imp, use] of cases) {
        const r = forbid(fixture((root) => { fs.writeFileSync(path.join(root, 'src/consts.ts'), def + '\n'); edit(root, 'src/gadget-resolver.ts', (s) => s + '\n' + imp + '\nconst a = { status: ' + use + ' };\n'); }));
        expect(r.status, def).toBe(1);
      }
    });
    it('a pathological self-referential expression fails closed (exit 2) instead of hanging', () => {
      const body = 'let a0 = "x";\n' + Array.from({ length: 40 }, (_, i) => `const a${i + 1} = a${i} + a${i};`).join('\n') + '\nconst z = { status: a40 };';
      const r = forbid(fixture((root) => edit(root, 'src/gadget-resolver.ts', (s) => s + '\n' + body + '\n')));
      expect(r.status).toBe(2); // terminates and fails closed (budget exhausted)
    });
    it('catches an imported constant (one-hop relative import) and a namespace-imported constant', () => {
      const r1 = forbid(fixture((root) => {
        fs.writeFileSync(path.join(root, 'src/consts.ts'), 'export const K = "UNKNOWN";\n');
        edit(root, 'src/gadget-resolver.ts', (s) => s + '\nimport { K } from "./consts";\nconst a = { status: K };\n');
      }));
      expect(r1.status).toBe(1);
      const r2 = forbid(fixture((root) => {
        fs.writeFileSync(path.join(root, 'src/consts.ts'), 'export const K = "NOT_AVAILABLE";\n');
        edit(root, 'src/gadget-resolver.ts', (s) => s + '\nimport * as C from "./consts";\nconst a = { status: C.K };\n');
      }));
      expect(r2.status).toBe(1);
    });
    for (const line of BAD) it(`catches: ${line}`, () => { expect(emit(line).status).toBe(1); });
    const OK = [
      `if (raw.status === 'UNKNOWN') {}`,
      `if (raw.status !== "NOT_AVAILABLE") {}`,
      'if (raw.status === `NOT_AVAILABLE`) {}',
      `if ('UNKNOWN' === raw.status) {}`,
      `const a = { riskTier: 'UNKNOWN' };`,
      `const a = { riskTier: x || 'UNKNOWN' };`,
      `const snapshotKind = s?.snapshotKind || 'UNKNOWN';`,
      `const a = { snapshotKindNormalized: s?.k || 'UNKNOWN' };`,
      `type T = { riskTier: 'LOW' | 'UNKNOWN' };`,
      `const a = { backendGitShaShort: SHA || 'unknown' };`,
      `const m = payload.marker || 'UNKNOWN_MARKER';`,
      `const a = { status: 'AVAILABLE' };`,
      `const p = ["OK", "FINE"]; const a = { status: p.join("") };`,
      `const a = { snapshotKind: ["UNK", "NOWN"].join("") };`,
    ];
    for (const line of OK) it(`allows: ${line}`, () => { expect(emit(line).status).toBe(0); });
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
  it('FAILS when the backbone entry no longer exports runNow or scheduled', () => {
    for (const name of ['runNow', 'scheduled']) {
      const r = contract(fixture((root) => edit(root, 'src/backbone/forge-entry.ts', (s) => s.replace(new RegExp(`export\\s+async\\s+function\\s+${name}\\b`), `async function ${name}`))));
      expect(r.status, name).toBe(1);
      expect(r.stderr).toContain(`does not export ${name}`);
    }
  });
  it('FAILS when no manifest function exposes the resolver handler, or the gadget stops referencing it', () => {
    const a = contract(fixture((root) => editManifest(root, (m) => { m.modules.function = m.modules.function.filter((f: any) => f.handler !== 'gadget-resolver.handler'); })));
    expect(a.status).toBe(1); expect(a.stderr).toContain('resolvers unreachable');
    const b = contract(fixture((root) => edit(root, 'manifest.yml', (s) => s.replace(/get-status-snapshot-fn/g, 'other-fn'))));
    expect(b.status).toBe(1);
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
      (m.modules.scheduledTrigger ??= []).push({ key: 'ft-backbone-scheduler', function: 'ftBackboneScheduled', interval: 'hour' });
    })));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('WIRED(ft-backbone-scheduler:hour)');
  });
  it('FAILS when a backbone trigger uses an unsupported interval', () => {
    const r = contract(fixture((root) => editManifest(root, (m) => {
      m.modules.function.push({ key: 'ftBackboneScheduled', handler: 'backbone/forge-entry.scheduled' });
      (m.modules.scheduledTrigger ??= []).push({ key: 'ft-backbone-scheduler', function: 'ftBackboneScheduled', interval: 'second' });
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
  const proofCopy = (mutate: (root: string) => void) => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-proof-'));
    fs.mkdirSync(path.join(copy, 'tools'));
    fs.copyFileSync(PROOF, path.join(copy, 'tools/proof_backbone_l0.mjs'));
    fs.cpSync(path.join(APP, 'src/backbone'), path.join(copy, 'src/backbone'), { recursive: true });
    fs.copyFileSync(path.join(APP, 'manifest.yml'), path.join(copy, 'manifest.yml'));
    mutate(copy);
    return spawnSync('node', [path.join(copy, 'tools/proof_backbone_l0.mjs')], { encoding: 'utf8' });
  };
  for (const term of ['UNKNOWN', 'INITIALIZING', 'NOT_AVAILABLE']) {
    it(`still FAILS when contract.ts declares the forbidden value ${term} (retained check, all three tokens)`, () => {
      const r = proofCopy((c) => fs.appendFileSync(path.join(c, 'src/backbone/contract.ts'), `\nexport const X = "${term}";\nexport const ${term} = "${term}";\nconst o = { ${term}: "${term}" };\n`));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`forbidden string "${term}"`);
    });
  }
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
