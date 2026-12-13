#!/usr/bin/env node
/**
 * Requirement and competitor traceability matrix generator (R76). Deterministic: the same source tree and arguments give byte-identical output; there is no clock and no randomness.
 *
 *   node tools/gen_traceability_matrix.mjs [--sha <sha>] [--ci-run <url> --ci-result PASS|FAIL] [--check]
 *
 * Writes docs/enterprise/traceability_matrix_r76.json, docs/enterprise/TRACEABILITY_MATRIX_R76.md and docs/enterprise/COMPETITOR_COVERAGE_R76.md.
 *  --sha     the commit the facts were derived from (header "as of SHA"). Default: the sha already in the JSON file, else `git rev-parse HEAD`.
 *            To refresh after changes: commit them, then run with --sha $(git rev-parse HEAD) and commit the regenerated files (they then name their parent commit).
 *  --ci-*    attach exact-SHA CI evidence (only sets the top-level ci block and the per-row ciEvidence for rows that have a test; absent = UNKNOWN).
 *  --out-dir write the four outputs into this directory instead of docs/enterprise (determinism proof: run twice into two directories and compare).
 *  --check   write nothing; exit 1 when a file on disk differs from what would be generated.
 *
 * Inputs: docs/enterprise/TRACEABILITY_139_ROWS.md (the 139 rows, never altered), TRACEABILITY_E01_E16.md (epic status), REQUIREMENTS_EXTENSION_X01_X23.md (XP rows),
 * tools/traceability_r76_overlay.json (curated judgement: epics, declared entry points, competitor mapping, R76-xx additions) and the SOURCE (module registry, manifest,
 * gadget UI, pump step table, tier table). Every entry point declared in the overlay is re-verified against source; a declared entry that does not resolve, or a forced state
 * whose proof checks fail, stops the generator (exit 3) instead of producing a quietly wrong matrix.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(import.meta.url);
const P = (...a) => path.join(ROOT, ...a);
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
const read = (p) => fs.readFileSync(p, 'utf8');
const exists = (r) => fs.existsSync(path.resolve(ROOT, r));
const args = process.argv.slice(2);
const argv = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const CHECK = args.includes('--check');
const OUT_DIR = argv('--out-dir');

// Production baseline: the commit that built the Marketplace production version. Input constant: change it only when a new version is released to production.
const PRODUCTION_SHA = '4628a27964d657f3c7ce93b8353c1ee453f6b36e';
const PRODUCTION_VERSION = '3.0.0';

const OUT_JSON = P('docs/enterprise/traceability_matrix_r76.json');
const OUT_MD = P('docs/enterprise/TRACEABILITY_MATRIX_R76.md');
const OUT_COMP = P('docs/enterprise/COMPETITOR_COVERAGE_R76.md');
const OUT_CLASS = P('docs/enterprise/RESOLVER_REACHABILITY_CLASSIFICATION.md');
const errors = [];
const err = (m) => errors.push(m);

// ---------------------------------------------------------------- source scanning helpers
const stripTs = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
const stripYml = (s) => s.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');
function walk(dir, accept) {
  const out = [];
  const go = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '__tests__') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) go(p); else if (accept(p)) out.push(p);
    }
  };
  go(dir);
  return out;
}
// Generated build-identity files are git-ignored and exist only after a build: they must never influence the output (the matrix has to be identical with or without them).
const isGenerated = (p) => /(^|\/)src\/build\//.test(p.split(path.sep).join('/')) || /\.gen\.ts$/.test(p) || /ui_build_meta\.(ts|json)$/.test(p) || /\/\.build_meta/.test(p);
const isSrcCode = (p) => /\.(ts|tsx)$/.test(p) && !/\.test\./.test(p) && !/\.d\.ts$/.test(p) && !isGenerated(p);

// ---------------------------------------------------------------- registry facts (the real module objects, transpiled in memory; nothing is written)
function loadRegistry() {
  let ts;
  try { ts = req('typescript'); } catch { throw new Error('typescript is required (npm ci in atlassian/forge-app)'); }
  const Module = req('node:module');
  const prevTs = Module._extensions['.ts'];
  const prevLoad = Module._load;
  Module._extensions['.ts'] = (m, f) => {
    const out = ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: f });
    m._compile(out.outputText, f);
  };
  // Generated build-identity modules (`*.gen`) are not committed: a stub is enough because only the registry data is read.
  Module._load = function (request, ...rest) {
    if (/\.gen$/.test(request)) return new Proxy({}, { get: () => 'STUB' });
    return prevLoad.call(this, request, ...rest);
  };
  try {
    const mods = req(P('src/resolvers/enterprise/modules.ts')).ENTERPRISE_MODULES;
    const tiers = req(P('src/domain/enterprise/capabilityTiers.ts'));
    const keys = {};
    for (const m of mods) {
      for (const k of Object.keys(m.resolvers)) {
        const c = m.classification[k];
        keys[k] = { module: m.name, class: c.class, capability: c.capability, feature: c.feature ?? null, attribution: c.attribution ?? 'UNDECLARED', tier: c.class === 'ADMIN_LICENSED' ? 'PAID' : 'FREE_FLOOR' };
      }
    }
    return { keys, modules: mods.map((m) => ({ name: m.name, keys: Object.keys(m.resolvers).sort() })), capabilityTier: { ...tiers.CAPABILITY_TIER }, featurePolicy: JSON.parse(JSON.stringify(tiers.FEATURE_POLICY)) };
  } finally {
    Module._extensions['.ts'] = prevTs; if (!prevTs) delete Module._extensions['.ts'];
    Module._load = prevLoad;
  }
}

// ---------------------------------------------------------------- other facts
const shippedKeys = [...stripTs(read(P('src/gadget-resolver.ts'))).matchAll(/resolver\.define\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]).sort();
const pumpSteps = (() => {
  const src = read(P('src/infra/enterprise/pumpMaintenance.ts'));
  const block = src.slice(src.indexOf('export const PUMP_STEP_TIERS'));
  const out = {};
  for (const m of block.matchAll(/'([A-Z]\.[A-Za-z]+)':\s*Object\.freeze\(\{\s*capability:\s*'([A-Z_]+)',\s*tier:\s*'([A-Z_]+)'/g)) out[m[1]] = { capability: m[2], tier: m[3] };
  return out;
})();
const gadgetFiles = walk(P('src/gadget-ui/src'), isSrcCode);
const gadgetText = new Map(gadgetFiles.map((f) => [rel(f), stripTs(read(f))]));
const callersOf = (key) => [...gadgetText.entries()].filter(([, t]) => t.includes(`'${key}'`) || t.includes(`"${key}"`) || t.includes(`\`${key}\``)).map(([f]) => f).sort();
const componentMounted = (name) => {
  const file = `src/gadget-ui/src/components/${name}.ts`;
  if (!exists(file)) return null;
  const importers = [...gadgetText.entries()].filter(([f, t]) => f !== file && new RegExp(`from\\s+['"][^'"]*/${name}['"]`).test(t)).map(([f]) => f).sort();
  return importers;
};
const manifestText = read(P('manifest.yml'));
const parseManifest = (text) => {
  const lines = stripYml(text).split('\n');
  const out = {}; let inModules = false; let section = null; let cur = null;
  for (const l of lines) {
    if (/^modules:/.test(l)) { inModules = true; continue; }
    if (/^\S/.test(l) && !/^modules:/.test(l)) inModules = false;
    if (!inModules) continue;
    let m = /^ {2}([A-Za-z:]+):\s*$/.exec(l);
    if (m) { section = m[1]; continue; }
    m = /^ {4}- key:\s*(\S+)/.exec(l);
    if (m && section) { cur = { key: m[1], section }; out[m[1]] = cur; continue; }
    m = /^ {6}(function|handler|resource|queue):\s*(\S+)/.exec(l);
    if (m && cur) cur[m[1]] = m[2];
    m = /^ {8}function:\s*(\S+)/.exec(l);
    if (m && cur) cur.resolverFunction = m[1];
  }
  return out;
};
const manifest = parseManifest(manifestText);
const handlerRx = (h) => [h.slice(0, h.lastIndexOf('.')), new RegExp(`export\\s+(const|async function|function)\\s+${h.slice(h.lastIndexOf('.') + 1)}\\b`)];
const handlerExported = (h) => { const [file, rx] = handlerRx(h); const f = `src/${file}.ts`; return exists(f) && rx.test(read(P(f))); };
const pumpOptInUiCallers = callersOf('ft_setCollectionFlags_v1');
const flagsSrc = exists('src/domain/enterprise/collection/controlFlags.ts') ? read(P('src/domain/enterprise/collection/controlFlags.ts')) : '';
const pumpOptInDefaultOff = /scheduleEnabled:\s*false/.test(flagsSrc);
const manifestLicensing = /^\s*licensing:/m.test(stripYml(manifestText));

// ---------------------------------------------------------------- production baseline (what the Marketplace production version actually contains)
// Every row's PRODUCTION_DEPLOYED flag is derived from the production commit's git tree, never from a status column. When the commit object is unavailable
// (shallow clone) the generator reuses the presence map it recorded in the committed JSON for the SAME production SHA; the output is identical either way.
const prodGit = (a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const prodAvailable = (() => { try { prodGit(['cat-file', '-e', `${PRODUCTION_SHA}^{commit}`]); return true; } catch { return false; } })();
const prodPrefix = prodAvailable ? prodGit(['rev-parse', '--show-prefix']).trim() : '';
const prodShow = (r) => { try { return prodGit(['show', `${PRODUCTION_SHA}:${prodPrefix}${r}`]); } catch { return null; } };
const prodRecorded = (() => { try { return JSON.parse(read(OUT_JSON)).productionBaseline ?? null; } catch { return null; } })();
const prodRecordedOk = prodRecorded && prodRecorded.sha === PRODUCTION_SHA;
const prodUsed = { entries: {}, files: {} };
const prodTree = prodAvailable ? (() => {
  const files = prodGit(['ls-tree', '-r', '--name-only', PRODUCTION_SHA, '--', 'src']).split('\n').filter(Boolean); // paths relative to the app directory (cwd)
  const fileSet = new Set(files);
  const gadgetFiles = files.filter((f) => f.startsWith('src/gadget-ui/src/') && /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) && !/\.d\.ts$/.test(f) && !isGenerated(f));
  const gadgetText = new Map(gadgetFiles.map((f) => [f, stripTs(prodShow(f) ?? '')]));
  const resolverSrc = stripTs(prodShow('src/gadget-resolver.ts') ?? '');
  return {
    fileSet, gadgetText,
    shippedKeys: [...resolverSrc.matchAll(/resolver\.define\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
    manifest: parseManifest(prodShow('manifest.yml') ?? ''),
  };
})() : null;
const prodHandlerExported = (h) => { const [file, rx] = handlerRx(h); const t = prodShow(`src/${file}.ts`); return t !== null && rx.test(t); };
function prodEntryPresentLive(e) {
  const name = e.name;
  if (e.spec[0] === 'r' || e.spec[0] === 's') {
    const defined = prodTree.shippedKeys.includes(name);
    const called = [...prodTree.gadgetText.values()].some((t) => t.includes(`'${name}'`) || t.includes(`"${name}"`) || t.includes(`\`${name}\``));
    return defined && called;
  }
  if (e.spec[0] === 'm') {
    const m = prodTree.manifest[name];
    if (!m || !['jira:dashboardGadget', 'jira:adminPage'].includes(m.section)) return false;
    const fn = prodTree.manifest[m.resolverFunction];
    return Boolean(fn && fn.handler && prodHandlerExported(fn.handler));
  }
  if (e.spec[0] === 'g') {
    const file = `src/gadget-ui/src/components/${name}.ts`;
    return prodTree.fileSet.has(file) && [...prodTree.gadgetText.entries()].some(([f, t]) => f !== file && new RegExp(`from\\s+['"][^'"]*/${name}['"]`).test(t));
  }
  return false; // pump steps and anything else: the production manifest declares no scheduledTrigger
}
const prodEntryPresent = (e) => {
  if (e.spec in prodUsed.entries) return prodUsed.entries[e.spec];
  let v;
  if (prodAvailable) v = prodEntryPresentLive(e);
  else if (prodRecordedOk && e.spec in prodRecorded.entries) v = prodRecorded.entries[e.spec];
  else { err(`PRODUCTION_BASELINE_UNAVAILABLE entry ${e.spec}: commit ${PRODUCTION_SHA} not in this clone and no recorded presence`); v = false; }
  prodUsed.entries[e.spec] = v; return v;
};
const prodFilePresent = (f) => {
  if (f in prodUsed.files) return prodUsed.files[f];
  let v;
  if (prodAvailable) v = prodTree.fileSet.has(f);
  else if (prodRecordedOk && f in prodRecorded.files) v = prodRecorded.files[f];
  else { err(`PRODUCTION_BASELINE_UNAVAILABLE file ${f}`); v = false; }
  prodUsed.files[f] = v; return v;
};
const prodManifestDeclaresLicensing = prodAvailable ? /^\s*licensing:/m.test(stripYml(prodShow('manifest.yml') ?? '')) : (prodRecordedOk ? prodRecorded.manifestDeclaresLicensing : null);

// static import closure of the shipped entries (over-approximation: lazy require() and dynamic import() count; `import type` does not)
function closure(entries) {
  const seen = new Set(); const stack = entries.filter(exists).map((e) => path.resolve(ROOT, e));
  const resolveSpec = (from, spec) => {
    const base = path.resolve(path.dirname(from), spec.replace(/\.js$/, ''));
    for (const c of [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), base]) if (fs.existsSync(c) && fs.statSync(c).isFile() && !isGenerated(c)) return c;
    return null;
  };
  while (stack.length) {
    const f = stack.pop(); if (seen.has(f)) continue; seen.add(f);
    const s = stripTs(read(f)).split('\n').filter((l) => !/^\s*(import|export)\s+type\b/.test(l)).join('\n');
    for (const m of s.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g)) { const r = resolveSpec(f, m[1]); if (r) stack.push(r); }
  }
  return new Set([...seen].map(rel));
}
const bundle = closure(['src/gadget-resolver.ts', 'src/enterprise/scheduled.ts', 'src/enterprise/consumer.ts', 'src/gadget-ui/src/main.ts']);
const portability = (() => {
  const files = walk(P('src/domain'), (p) => /\.(ts|tsx)$/.test(p) && !isGenerated(p));
  const n = files.filter((f) => /from\s+['"]@forge\//.test(read(f)) || /require\(\s*['"]@forge\//.test(read(f))).length;
  return { srcDomainFiles: files.length, srcDomainForgeImports: n };
})();

// ---------------------------------------------------------------- parse the committed documents
const cells = (l) => l.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
const doc139 = read(P('docs/enterprise/TRACEABILITY_139_ROWS.md')).split('\n').filter((l) => /^\| [FCDSGPMLXQ]\d\d \|/.test(l)).map(cells);
const docE = read(P('docs/enterprise/TRACEABILITY_E01_E16.md')).split('\n').filter((l) => /^\| E\d\d \|/.test(l)).map(cells);
const docXP = read(P('docs/enterprise/REQUIREMENTS_EXTENSION_X01_X23.md')).split('\n').filter((l) => /^\| XP\d\d \|/.test(l)).map(cells);
const overlay = JSON.parse(read(P('tools/traceability_r76_overlay.json')));
const registry = loadRegistry();
const ticks = (s) => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const uniq = (a) => [...new Set(a)];

// ---------------------------------------------------------------- entry resolution
function resolveEntry(spec) {
  const [kind, name] = [spec.slice(0, 1), spec.slice(2)];
  const e = { spec, name, kind: null, resolved: false, reach: 'NONE', callers: [], class: null, capability: null, tier: null, attribution: null, gates: [], detail: '' };
  if (kind === 'r' || kind === 's') {
    const k = registry.keys[name];
    const shipped = shippedKeys.includes(name);
    if (k) Object.assign(e, { kind: 'ENTERPRISE_RESOLVER_KEY', resolved: true, class: k.class, capability: k.capability, tier: k.tier, attribution: k.attribution, detail: `module ${k.module}` });
    else if (shipped) Object.assign(e, { kind: 'SHIPPED_RESOLVER_KEY', resolved: true, class: 'SHIPPED', capability: null, tier: 'FREE_FLOOR', attribution: 'NONE', detail: 'defined in src/gadget-resolver.ts' });
    if (e.resolved) {
      e.callers = callersOf(name);
      e.reach = e.callers.length ? 'UI' : 'API_ONLY';
      if (e.tier === 'PAID') e.gates.push('LICENCE_NOT_ENABLED');
      if (e.attribution === 'PERSON_ATTRIBUTED_WRITE') e.gates.push('IDENTITY_PERSISTENCE_OFF');
    }
  } else if (kind === 'm') {
    const m = manifest[name];
    if (m) {
      e.kind = 'MANIFEST_MODULE'; e.detail = `manifest.yml ${m.section}`;
      if (m.section === 'jira:dashboardGadget' || m.section === 'jira:adminPage') {
        const fn = manifest[m.resolverFunction];
        e.resolved = Boolean(fn && fn.handler && handlerExported(fn.handler)); e.reach = e.resolved ? 'UI' : 'NONE'; e.tier = 'FREE_FLOOR';
      } else if (m.section === 'scheduledTrigger') {
        const fn = manifest[m.function];
        e.resolved = Boolean(fn && fn.handler && handlerExported(fn.handler)); e.reach = e.resolved ? 'PUMP' : 'NONE'; e.tier = 'FREE_FLOOR+PAID (per step)';
        if (pumpOptInDefaultOff && pumpOptInUiCallers.length === 0) e.gates.push('PUMP_OPT_IN_OFF_NO_UI');
      }
    }
  } else if (kind === 'p') {
    const s = pumpSteps[name];
    if (s) {
      Object.assign(e, { kind: 'PUMP_STEP', resolved: true, reach: 'PUMP', capability: s.capability, tier: s.tier, detail: 'src/infra/enterprise/pumpMaintenance.ts PUMP_STEP_TIERS' });
      if (pumpOptInDefaultOff && pumpOptInUiCallers.length === 0) e.gates.push('PUMP_OPT_IN_OFF_NO_UI');
      if (s.tier === 'PAID') e.gates.push('LICENCE_NOT_ENABLED');
    }
  } else if (kind === 'g') {
    const imp = componentMounted(name);
    if (imp) { Object.assign(e, { kind: 'GADGET_COMPONENT', resolved: imp.length > 0, reach: imp.length > 0 ? 'UI' : 'NONE', callers: imp, tier: 'FREE_FLOOR', detail: `src/gadget-ui/src/components/${name}.ts` }); }
  }
  if (!e.kind) e.kind = 'UNKNOWN';
  if (kind === 'm' && !e.resolved && e.kind === 'MANIFEST_MODULE') e.detail += ' (handler not found)';
  e.gates = uniq(e.gates);
  return e;
}

function checkProof(c) {
  if (c.kind === 'present') return exists(c.file) && new RegExp(c.pattern).test(stripTs(read(P(c.file))) + (c.file.endsWith('.yml') ? stripYml(read(P(c.file))) : ''));
  if (c.kind === 'absent') {
    const rx = new RegExp(c.pattern, 'i');
    for (const p of c.paths) {
      const abs = P(p);
      const files = fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? walk(abs, isSrcCode) : [abs];
      for (const f of files) { if (!fs.existsSync(f)) continue; const t = f.endsWith('.yml') ? stripYml(read(f)) : stripTs(read(f)); if (rx.test(t)) return false; }
    }
    return true;
  }
  if (c.kind === 'portability') return portability.srcDomainForgeImports === c.expect;
  return false;
}

// ---------------------------------------------------------------- row assembly
const STATES = ['CANDIDATE_REACHABLE', 'IMPLEMENTED_UNREACHABLE', 'DEFAULT_OFF', 'DESIGN_ONLY', 'PLANNED', 'NOT_STARTED', 'NOT_A_CUSTOMER_FEATURE'];
const ENTERPRISE_EPICS = new Set(['E03', 'E04', 'E07', 'E08', 'E09', 'E10', 'E11', 'E12', 'E14', 'E15']);
const NS_ORDER = ['F', 'C', 'D', 'S', 'G', 'P', 'M', 'L', 'X', 'Q', 'XP', 'R76'];
const nsOf = (id) => (id.startsWith('R76-') ? 'R76' : id.startsWith('XP') ? 'XP' : id[0]);
const epicTitle = (e) => (e === 'ALL' ? 'Cross-cutting (all E01-E16)' : overlay.epics[e].title);
const epicProblem = (e) => (e === 'ALL' ? overlay.crossProblem : overlay.epics[e].problem);

function buildRow(base) {
  const entries = uniq(base.entrySpecs).map(resolveEntry);
  for (const e of entries) if (!e.resolved && !base.forced) err(`UNRESOLVED_ENTRY ${base.id}: ${e.spec}`);
  const resolved = entries.filter((e) => e.resolved);
  if (!base.forced) for (const c of base.checks ?? []) if (!checkProof(c)) err(`STALE_PROOF_CHECK ${base.id}: ${JSON.stringify(c)}`);
  const customerPath = resolved.filter((e) => ['UI', 'PUMP'].includes(e.reach));
  const implSrc = base.implementation.filter((p) => p.startsWith('src/') && !p.endsWith('/'));
  const implIn = implSrc.map((p) => (p === 'src/domain' ? null : bundle.has(p)));
  const implInShippedBundle = implSrc.length === 0 ? 'n/a' : implIn.every((v) => v === true) ? 'ALL' : implIn.some((v) => v === true) ? 'SOME' : 'NONE';
  let state; let reason;
  if (base.type === 'PROCESS' && !base.forced) { state = 'NOT_A_CUSTOMER_FEATURE'; reason = 'Release, CI, legal, commercial or hosted-acceptance gate; not a feature a customer reaches.'; }
  else if (base.forced) {
    for (const c of base.forced.checks) if (!checkProof(c)) err(`STALE_FORCED_STATE ${base.id}: check failed ${JSON.stringify(c)}`);
    state = base.forced.state; reason = base.forced.why;
  } else if (resolved.length) {
    const open = customerPath.filter((e) => e.gates.length === 0);
    if (open.length) { state = 'CANDIDATE_REACHABLE'; reason = `Candidate source: customer entry point resolves and is not gated: ${open.map((e) => e.name).join(', ')}.`; }
    else if (customerPath.length) { state = 'DEFAULT_OFF'; reason = `Customer entry point exists (${customerPath.map((e) => e.name).join(', ')}) but is disabled by default: ${uniq(customerPath.flatMap((e) => e.gates)).join(', ')}.`; }
    else { state = 'IMPLEMENTED_UNREACHABLE'; reason = `Registered resolver key(s) with no gadget caller (API only, not customer-invokable): ${resolved.map((e) => e.name).join(', ')}${uniq(resolved.flatMap((e) => e.gates)).length ? `; also gated by ${uniq(resolved.flatMap((e) => e.gates)).join(', ')}` : ''}.`; }
  } else {
    const s = base.status;
    if (/^NOT_STARTED/.test(s)) { state = 'NOT_STARTED'; reason = 'No implementation and no entry point.'; }
    else if (/^(BLOCKED|FEASIBILITY)/.test(s)) { state = implSrc.length ? 'IMPLEMENTED_UNREACHABLE' : 'DESIGN_ONLY'; reason = 'Blocked or feasibility only; no entry point.'; }
    else { state = implSrc.length ? 'IMPLEMENTED_UNREACHABLE' : 'DESIGN_ONLY'; reason = 'Code or design exists but no declared entry point resolves.'; }
  }
  // production baseline (maturity dimension, independent of the state): a row is PRODUCTION_DEPLOYED only when it is candidate-reachable AND every ungated customer
  // entry point that makes it reachable also exists in the production commit's tree (key defined AND called by the production gadget, or manifest module + exported handler, or mounted component)
  const openEntries = state === 'CANDIDATE_REACHABLE' ? customerPath.filter((e) => e.gates.length === 0) : [];
  const prodEntryChecks = openEntries.map((e) => ({ spec: e.spec, inProductionTree: prodEntryPresent(e) }));
  // The tree check is NECESSARY, not sufficient: an old resolver key can sit behind a requirement that only the candidate fulfils (e.g. a new notice row in an export). So the row must also (a) have all its
  // implementation files in the production tree and (b) carry no status that says the requirement is candidate-only, not started, deferred or blocked (an r64 status, when present, must claim 3.0.0).
  const treeEntriesPresent = openEntries.length > 0 && prodEntryChecks.every((c) => c.inProductionTree);
  const implProd = implSrc.map((f) => prodFilePresent(f));
  const implInProductionTree = implSrc.length === 0 ? 'n/a' : implProd.every(Boolean) ? 'ALL' : implProd.some(Boolean) ? 'SOME' : 'NONE';
  const claimsProd = typeof base.r64Status === 'string' && /DONE-in-3\.0\.0/.test(base.r64Status);
  const hasR64Claim = typeof base.r64Status === 'string';
  const statusAllows = !hasR64Claim || (claimsProd && !/PARTIAL|NOT STARTED|DEFERRED|BLOCKED|DONE-in-candidate/.test(base.r64Status));
  const productionDeployed = treeEntriesPresent && implInProductionTree !== 'SOME' && implInProductionTree !== 'NONE' && statusAllows;
  const r64Check = productionDeployed ? 'CONSISTENT' : claimsProd && !treeEntriesPresent ? 'R64_CLAIMS_3.0.0_NOT_VERIFIED_IN_PRODUCTION_TREE' : treeEntriesPresent ? 'ENTRY_IN_PRODUCTION_TREE_BUT_REQUIREMENT_NOT_CLAIMED_OR_IMPLEMENTATION_ABSENT' : 'CONSISTENT';
  // authorisation
  const keyed = resolved.filter((e) => e.capability || e.tier);
  const tiers = uniq(keyed.map((e) => e.tier).filter(Boolean));
  const tierSummary = tiers.length ? tiers.join(' + ') : base.tierProposed && base.tierProposed !== 'n/a' ? `PROPOSED: ${base.tierProposed}` : 'n/a';
  const authorisation = {
    tier: tierSummary,
    capabilities: uniq(keyed.map((e) => e.capability).filter(Boolean)).sort(),
    classes: uniq(keyed.map((e) => e.class).filter(Boolean)).sort(),
    attribution: uniq(keyed.map((e) => e.attribution).filter(Boolean)).sort(),
    role: keyed.some((e) => e.class === 'ADMIN' || e.class === 'ADMIN_LICENSED') ? 'Jira administrator (live ADMINISTER probe); delegated role slots where granted' : keyed.some((e) => e.class === 'SHIPPED') ? 'Jira administrator for admin actions (shipped adminOnly); viewers get summary only' : 'n/a',
  };
  // commercial relevance (PROPOSED: pricing and packaging are undecided, L09 BLOCKED)
  const epicsSet = new Set(base.epics);
  const ent = [...epicsSet].some((e) => ENTERPRISE_EPICS.has(e));
  let commercial;
  if (base.type === 'PROCESS') commercial = 'N/A (process or gate)';
  else if (tierSummary.startsWith('PROPOSED: PAID')) commercial = ent ? 'ENTERPRISE (proposed premium candidate)' : 'PREMIUM_CANDIDATE (proposed)';
  else if (tierSummary.startsWith('PROPOSED: FREE_FLOOR')) commercial = 'FREE_FLOOR (proposed)';
  else if (tierSummary === 'FREE_FLOOR') commercial = 'FREE_FLOOR';
  else if (tierSummary.includes('PAID')) commercial = tierSummary === 'PAID' ? (ent ? 'ENTERPRISE (premium candidate)' : 'PREMIUM_CANDIDATE') : 'FREE_FLOOR + PREMIUM_CANDIDATE';
  else commercial = 'N/A';
  // evidence
  const tests = uniq(base.tests).sort();
  const missingFiles = uniq([...base.implementation, ...tests, ...base.docs]).filter((p) => !exists(p)).sort();
  const ci = overlay.__ci && overlay.__ci.result && tests.length ? `SUITE_${overlay.__ci.result} at ${overlay.__ci.sha}: ${overlay.__ci.run}` : 'UNKNOWN';
  const entryPoint = resolved.length ? resolved.map((e) => (e.reach === 'UI' ? (e.kind === 'GADGET_COMPONENT' ? `gadget component ${e.name} (mounted by ${e.callers.map((c) => path.basename(c)).join(', ')})` : e.kind === 'MANIFEST_MODULE' ? `manifest ${e.name}` : `resolver ${e.name} <- gadget ${e.callers.map((c) => path.basename(c)).join(', ')}`) : e.reach === 'PUMP' ? (e.kind === 'PUMP_STEP' ? `pump step ${e.name}` : `manifest scheduledTrigger ${e.name}`) : `resolver ${e.name} (no gadget caller)`)).join('; ') : base.forced && base.forced.entryText ? base.forced.entryText : 'none';
  return {
    id: base.id, namespace: nsOf(base.id), rowType: base.type, title: base.title, requirement: base.requirement, customerProblem: base.problem,
    epics: base.epics, primaryEpic: base.epics[0], competitor: base.competitor, source: base.source,
    state, stateReason: reason, gates: uniq(customerPath.flatMap((e) => e.gates).concat(resolved.flatMap((e) => e.gates))).sort(), status139: base.status, r64Status: base.r64Status ?? null,
    productionDeployed,
    productionTreeCheck: { productionSha: PRODUCTION_SHA, entries: prodEntryChecks, treeEntriesPresent, implementationFilesInProductionTree: implInProductionTree, r64StatusClaim: base.r64Status ?? null, r64Consistency: r64Check },
    releasedIn: productionDeployed ? `${PRODUCTION_VERSION} (entry point verified in production tree ${PRODUCTION_SHA.slice(0, 8)})` : `NOT VERIFIED IN PRODUCTION ${PRODUCTION_VERSION} (candidate source and/or not a customer-reachable ungated entry)`,
    maturity: { IMPLEMENTED: !['NOT_STARTED', 'DESIGN_ONLY', 'PLANNED', 'NOT_A_CUSTOMER_FEATURE'].includes(state), LOCALLY_REACHABLE: state === 'CANDIDATE_REACHABLE' && tests.length > 0, CI_PROVEN: false, HOSTED_PROVEN: false, PRODUCTION_DEPLOYED: productionDeployed, CUSTOMER_VALIDATED: false },
    implementation: base.implementation, implInShippedBundle, docs: base.docs,
    entryPoint, entries: entries.map((e) => ({ spec: e.spec, kind: e.kind, resolved: e.resolved, reach: e.reach, callers: e.callers, class: e.class, capability: e.capability, tier: e.tier, attribution: e.attribution, gates: e.gates })),
    authorisation, localEvidence: tests, ciEvidence: ci, hostedEvidence: 'NONE', missingFiles,
    knownLimitations: base.limitations, remainingWork: base.remaining, commercialRelevance: commercial,
  };
}

const rows = [];
// 139 original rows (ids, order and text come from the committed 139-row document; nothing is altered)
for (const c of doc139) {
  const id = c[0]; const o = overlay.rows[id];
  if (!o) { err(`NO_OVERLAY ${id}`); continue; }
  const ptr = ticks(c[4]); const evid = ticks(c[5]); const evKeys = uniq([...c[5].matchAll(/ft_\w+_v\d+/g)].map((m) => m[0]));
  const tests = ptr.filter((p) => /(^|\.\.\/)*tests\//.test(p)).concat(evid.filter((p) => /^tests\//.test(p))).concat(o.tests ?? []);
  const implementation = ptr.filter((p) => !/(^|\.\.\/)*tests\//.test(p)).concat(evid.filter((p) => /^src\//.test(p))).concat(o.impl ?? []);   // overlay impl/tests/note append evidence found after the immutable 139-row document was written; the document is never edited
  const specs = [...(o.entries ?? []), ...evKeys.map((k) => `r:${k}`)];
  rows.push(buildRow({
    id, type: o.type, title: c[1], requirement: c[1], problem: epicProblem(o.epics[0]) + (o.type === 'CAPABILITY' ? '' : ''), epics: o.epics, competitor: o.competitor ?? [], source: 'TRACEABILITY_139_ROWS.md',
    status: c[3], r64Status: o.r64Status, entrySpecs: specs, forced: o.forced, implementation: uniq(implementation).sort(), tests, docs: [], tierProposed: o.tierProposed,
    limitations: c[6], remaining: [o.forced ? `${c[6]}` : c[6], o.note].filter(Boolean).join(' '),
  }));
}
// XP rows
for (const c of docXP) {
  const id = c[0]; const o = overlay.xp[id];
  if (!o) { err(`NO_OVERLAY ${id}`); continue; }
  const status = c[4].replace(/\*/g, '');
  rows.push(buildRow({
    id, type: o.type ?? 'CAPABILITY', title: c[1], requirement: c[1], problem: epicProblem(o.epics[0]), epics: o.epics, competitor: o.competitor ?? [], source: 'REQUIREMENTS_EXTENSION_X01_X23.md',
    status: status.split(':')[0].trim(), r64Status: null, entrySpecs: o.entries ?? [], forced: o.forced, implementation: o.impl ?? [], tests: o.tests ?? [], docs: [], tierProposed: o.tierProposed,
    limitations: status.length > 260 ? `${status.slice(0, 257)}...` : status, remaining: ["See the status text; hosted evaluation outstanding for every XP row.", o.note].filter(Boolean).join(" "),
  }));
}
// R76 additions
for (const o of overlay.r76) {
  rows.push(buildRow({
    id: o.id, type: o.type, title: o.title, requirement: o.title, problem: o.problem, epics: o.epics, competitor: o.competitor ?? [], source: o.source,
    status: o.forced ? 'FORCED' : 'NEW', r64Status: null, entrySpecs: o.entries, forced: o.forced, checks: o.checks, implementation: o.impl, tests: o.tests, docs: o.docs, tierProposed: o.tierProposed,
    limitations: o.limitations, remaining: o.remaining,
  }));
}
for (const r of rows) if (r.missingFiles.length) err(`MISSING_FILES ${r.id}: ${r.missingFiles.join(', ')}`);
// order: epic order, then namespace order, then id
const epicOrder = [...Array.from({ length: 16 }, (_, i) => `E${String(i + 1).padStart(2, '0')}`), 'ALL'];
rows.sort((a, b) => epicOrder.indexOf(a.primaryEpic) - epicOrder.indexOf(b.primaryEpic) || NS_ORDER.indexOf(a.namespace) - NS_ORDER.indexOf(b.namespace) || (a.id < b.id ? -1 : 1));
if (errors.length) { console.error(errors.join('\n')); process.exit(3); }

// ---------------------------------------------------------------- epic rows and summaries
const countBy = (arr, f) => arr.reduce((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {});
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
const epics = epicOrder.filter((e) => e !== 'ALL').map((e) => {
  const d = docE.find((c) => c[0] === e);
  const mem = rows.filter((r) => r.primaryEpic === e);
  return { id: e, title: overlay.epics[e].title, customerProblem: overlay.epics[e].problem, statusInE01E16Doc: d ? d[4].replace(/\*/g, '') : 'UNKNOWN', missingPieceInE01E16Doc: d ? d[5] : 'UNKNOWN', keysInE01E16Doc: d ? d[2] : 'UNKNOWN', memberRows: mem.length, derivedStates: sortObj(countBy(mem, (r) => r.state)) };
});
const stateCounts = Object.fromEntries(STATES.map((s) => [s, rows.filter((r) => r.state === s).length]));
const sha = argv('--sha') ?? (fs.existsSync(OUT_JSON) ? JSON.parse(read(OUT_JSON)).asOfSha : null) ?? (() => { try { return execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim(); } catch { return 'UNKNOWN'; } })();
const ci = argv('--ci-run') ? { sha, run: argv('--ci-run'), result: argv('--ci-result') ?? 'UNKNOWN' } : (fs.existsSync(OUT_JSON) && JSON.parse(read(OUT_JSON)).ci && JSON.parse(read(OUT_JSON)).ci.sha === sha ? JSON.parse(read(OUT_JSON)).ci : { sha: null, run: null, result: null });
if (ci.sha) overlay.__ci = ci;
for (const r of rows) { r.ciEvidence = ci.sha && ci.result && r.localEvidence.length ? `SUITE_${ci.result} at ${ci.sha}: ${ci.run}` : 'UNKNOWN'; r.maturity.CI_PROVEN = ci.result === 'PASS' && r.localEvidence.length > 0 && r.maturity.LOCALLY_REACHABLE; }
const MATURITY = ['IMPLEMENTED', 'LOCALLY_REACHABLE', 'CI_PROVEN', 'HOSTED_PROVEN', 'PRODUCTION_DEPLOYED', 'CUSTOMER_VALIDATED'];
const maturityCounts = Object.fromEntries(MATURITY.map((m) => [m, rows.filter((r) => r.maturity[m]).length]));
for (const r of rows) r.maturityLabel = r.maturity.PRODUCTION_DEPLOYED ? 'PRODUCTION_DEPLOYED' : r.maturity.CI_PROVEN ? 'CI_PROVEN' : r.maturity.LOCALLY_REACHABLE ? 'LOCALLY_REACHABLE' : r.maturity.IMPLEMENTED ? 'IMPLEMENTED' : 'NOT_IMPLEMENTED';
const maturityLabelCounts = sortObj(countBy(rows, (r) => r.maturityLabel));

const facts = {
  enterpriseModules: registry.modules.map((m) => ({ name: m.name, keyCount: m.keys.length })), enterpriseKeyCount: Object.keys(registry.keys).length,
  shippedResolverKeys: shippedKeys, pumpSteps, gadgetInvokedEnterpriseKeys: Object.keys(registry.keys).filter((k) => callersOf(k).length).sort(),
  gadgetUncalledEnterpriseKeys: Object.keys(registry.keys).filter((k) => !callersOf(k).length).sort(),
  manifestFunctions: Object.values(manifest).filter((m) => m.section === 'function').map((m) => ({ key: m.key, handler: m.handler, handlerExported: handlerExported(m.handler) })),
  pumpOptInDefaultOff, pumpOptInHasGadgetCaller: pumpOptInUiCallers.length > 0, manifestDeclaresLicensing: manifestLicensing, portability, bundleSize: bundle.size,
  capabilityTier: registry.capabilityTier, freeFloorFeatures: Object.keys(registry.featurePolicy).filter((k) => registry.featurePolicy[k].tier === 'FREE').sort(), paidFeatures: Object.keys(registry.featurePolicy).filter((k) => registry.featurePolicy[k].tier === 'PAID').sort(),
};
// R76d: every enterprise key without a gadget caller must be classified (tools/resolver_reachability_classification.json); a stale entry (key now called, or no longer registered) fails too. Proof checks must hold.
const classFile = JSON.parse(read(P('tools/resolver_reachability_classification.json')));
for (const k of facts.gadgetUncalledEnterpriseKeys) if (!classFile.keys[k]) err(`UNCLASSIFIED_RESOLVER_KEY ${k}`);
for (const [k, v] of Object.entries(classFile.keys)) {
  if (!facts.gadgetUncalledEnterpriseKeys.includes(k)) err(`STALE_CLASSIFICATION ${k}: key has a gadget caller or is not registered`);
  if (v.proof && !checkProof({ kind: 'present', file: v.proof.file, pattern: v.proof.pattern })) err(`CLASSIFICATION_PROOF_FAILED ${k}: ${v.proof.file} /${v.proof.pattern}/`);
}
facts.resolverClassification = { byCategory: sortObj(countBy(Object.values(classFile.keys), (v) => v.category)), byStatus: sortObj(countBy(Object.values(classFile.keys), (v) => v.status)) };
const json = {
  schema: 'firsttry.traceability_matrix_r76/1', asOfSha: sha, generatedBy: 'tools/gen_traceability_matrix.mjs', note: overlay.asOfNote, ci,
  states: STATES, maturityDimensions: MATURITY, productionBaseline: { sha: PRODUCTION_SHA, version: PRODUCTION_VERSION, manifestDeclaresLicensing: prodManifestDeclaresLicensing, entries: sortObj(prodUsed.entries), files: sortObj(prodUsed.files) },
  summary: { totalRows: rows.length, byState: stateCounts, byMaturityDimension: maturityCounts, byHighestMaturity: maturityLabelCounts, productionDeployedRows: rows.filter((r) => r.productionDeployed).map((r) => r.id), r64ClaimsNotVerifiedInProduction: rows.filter((r) => r.productionTreeCheck.r64Consistency === 'R64_CLAIMS_3.0.0_NOT_VERIFIED_IN_PRODUCTION_TREE').map((r) => r.id), treeEntryOnlyRows: rows.filter((r) => r.productionTreeCheck.r64Consistency.startsWith('ENTRY_IN_PRODUCTION_TREE')).map((r) => r.id), byNamespace: sortObj(countBy(rows, (r) => r.namespace)), byTier: sortObj(countBy(rows, (r) => r.authorisation.tier)), originalRows139: rows.filter((r) => !['XP', 'R76'].includes(r.namespace)).length },
  facts, epics, rows,
};
const jsonText = `${JSON.stringify(json, null, 2)}\n`;

// ---------------------------------------------------------------- markdown
const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const list = (a, n = 3) => (a.length === 0 ? 'none' : a.slice(0, n).map((x) => `\`${x}\``).join('<br>') + (a.length > n ? `<br>(+${a.length - n} more in JSON)` : ''));
function rowTable(rs) {
  const out = ['| ID | Requirement and customer problem | Competitor / pain point | Implementation | Customer entry point | Authorisation and tier | State | Prod 3.0.0 | Local evidence | CI | Hosted | Limitations / remaining work | Commercial |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const r of rs) {
    out.push(`| ${r.id} | ${esc(r.title.length > 170 ? `${r.title.slice(0, 167)}...` : r.title)}<br>_Problem:_ ${esc(r.customerProblem)}${r.epics.length > 1 ? `<br>_Epics:_ ${r.epics.join(', ')}` : ''} | ${r.competitor.length ? r.competitor.join(', ') : 'none mapped'} | ${list(r.implementation)}<br>_in candidate bundle:_ ${r.implInShippedBundle} | ${esc(r.entryPoint)} | ${esc(r.authorisation.tier)}${r.authorisation.capabilities.length ? `<br>${r.authorisation.capabilities.join(', ')}` : ''} | **${r.state}**<br>${esc(r.stateReason)}${r.gates.length ? `<br>gates: ${r.gates.join(', ')}` : ''}<br>status: ${esc(r.status139)} | ${r.productionDeployed ? 'yes' : 'no'}${r.productionTreeCheck.r64Consistency.startsWith('R64_CLAIMS') ? '<br>(r64 claim not verified)' : r.productionTreeCheck.r64Consistency.startsWith('ENTRY_IN') ? '<br>(old key only; requirement is candidate)' : ''} | ${list(r.localEvidence)} | ${r.ciEvidence} | ${r.hostedEvidence} | ${esc(r.knownLimitations.length > 420 ? `${r.knownLimitations.slice(0, 417)}...` : r.knownLimitations)}<br>_Remaining:_ ${esc(r.remainingWork.length > 300 ? `${r.remainingWork.slice(0, 297)}...` : r.remainingWork)} | ${r.commercialRelevance} |`);
  }
  return out.join('\n');
}
const nsCounts = json.summary.byNamespace;
const md = [];
md.push('# Requirement and competitor traceability matrix R76', '');
md.push(`**As of SHA: \`${sha}\`** (the commit the facts below were derived from; refresh instructions at the end). Generated by \`tools/gen_traceability_matrix.mjs\` from source and the committed documents. **Do not edit by hand**; edit the overlay (\`tools/traceability_r76_overlay.json\`) or the source and re-run the generator. Machine-readable twin: \`docs/enterprise/traceability_matrix_r76.json\`. Competitor view: \`docs/enterprise/COMPETITOR_COVERAGE_R76.md\`.`, '');
md.push(`CI evidence at this SHA: ${ci.sha ? `${ci.result} (${ci.run})` : '**UNKNOWN** (no exact-SHA CI run attached; the CI column is left to fill)'}. Hosted evidence: **NONE** for every row (no hosted run exists; Q05 is BLOCKED). Production baseline: ${PRODUCTION_VERSION} = \`${PRODUCTION_SHA.slice(0, 8)}\` (free, no \`licensing\` block). Every claim below about the candidate is unreleased unless the row's Prod 3.0.0 column says yes.`, '');
md.push('This matrix is additive: the 139 original rows (F, C, D, S, G, P, M, L, X, Q), the 16 epics E01-E16 and the XP01-XP23 extension rows keep their IDs and are never narrowed. Rows added by this matrix use the new namespace `R76-xx` (see "Gaps in the current matrix").', '');
md.push('## How to read the states', '');
md.push('| State | Rule used by the generator |', '|---|---|');
md.push('| CANDIDATE_REACHABLE | A declared customer entry point resolves in the CANDIDATE source AND is not gated: a gadget/admin-page module in `manifest.yml`, a gadget component imported by the gadget bundle, or a resolver key that is registered (enterprise registry or `gadget-resolver.ts`) AND is invoked by a gadget source file, with no default-off gate. This is a statement about the unreleased candidate tree only. It does NOT mean released or deployed: the separate `Prod 3.0.0` flag on every row says whether the entry point also exists in the production tree. (Formerly labelled SHIPPED_REACHABLE, which wrongly implied release.) |');
md.push('| IMPLEMENTED_UNREACHABLE | Code exists but no customer entry point: a resolver key with no gadget caller (API only, not invokable by a customer), or output nothing reads. |');
md.push('| DEFAULT_OFF | An entry point exists but is disabled by default: paid keys while the production manifest has no `licensing` block, person-attributed writes while identity persistence is OFF, the hourly pump while its opt-in is OFF and has no gadget switch, or a fixed-OFF constant/build flag. |');
md.push('| DESIGN_ONLY / PLANNED / NOT_STARTED | Documented design only / required and blocked or scheduled but unbuilt / nothing built. |');
md.push('| NOT_A_CUSTOMER_FEATURE | Added state (not one of the six owner states): a release, CI, legal, commercial or hosted-acceptance gate or a code-structure rule. Its original status stays in the `status` line. |');
md.push('', '## Maturity dimension (independent of the state)', '', `Production baseline: version **${PRODUCTION_VERSION}** = commit \`${PRODUCTION_SHA.slice(0, 8)}\` (not on main). The generator reads that commit's git tree and sets PRODUCTION_DEPLOYED for a row only when the row is CANDIDATE_REACHABLE and every ungated customer entry point that makes it reachable (resolver key defined AND called by the production gadget, manifest module with an exported handler, or mounted component) also exists in the production tree. Presence of an entry point in the tree is NOT proof of identical behaviour; hosted behaviour is NOT verified. The production manifest declares a \`licensing\` block: **${prodManifestDeclaresLicensing}**.`, '', '| Maturity level | Meaning | Rows |', '|---|---|---|', `| IMPLEMENTED | Code exists in the candidate (state is not NOT_STARTED, DESIGN_ONLY, PLANNED or NOT_A_CUSTOMER_FEATURE); gated or API-only rows count | ${maturityCounts.IMPLEMENTED} |`, `| LOCALLY_REACHABLE | CANDIDATE_REACHABLE and local test evidence is cited (harness only) | ${maturityCounts.LOCALLY_REACHABLE} |`, `| CI_PROVEN | Exact-SHA CI PASS attached (\`--ci-run\`) for a LOCALLY_REACHABLE row | ${maturityCounts.CI_PROVEN} |`, `| HOSTED_PROVEN | A hosted run on an authenticated site | ${maturityCounts.HOSTED_PROVEN} |`, `| PRODUCTION_DEPLOYED | Entry point verified in the production ${PRODUCTION_VERSION} tree (see above) | ${maturityCounts.PRODUCTION_DEPLOYED} |`, `| CUSTOMER_VALIDATED | Genuine customer validation | ${maturityCounts.CUSTOMER_VALIDATED} |`, '', `Highest level per row (ladder PRODUCTION_DEPLOYED > CI_PROVEN > LOCALLY_REACHABLE > IMPLEMENTED): ${Object.entries(maturityLabelCounts).map(([k, v]) => `${k} ${v}`).join(', ')}. Rows whose r64 status column says DONE-in-3.0.0 but whose entry point is not verified in the production tree: ${json.summary.r64ClaimsNotVerifiedInProduction.length ? json.summary.r64ClaimsNotVerifiedInProduction.join(', ') : 'none'} (the claim is kept visible in the JSON as \`productionTreeCheck.r64Consistency\`, never silently accepted). Rows whose old entry key exists in production but whose requirement is candidate-only or whose implementation files are absent from production (so NOT deployed): ${json.summary.treeEntryOnlyRows.join(', ') || 'none'}.`, '');
md.push('', 'For PARTIAL rows the state describes the delivered part only; the limitations column says what is missing. Paid capabilities are `DEFAULT_OFF` in the production configuration because the production `manifest.yml` declares no `licensing` block and the licence fallback is compiled out (`LICENCE_FALLBACK_BUILD.enabled = false`); nothing was activated. Tier and commercial columns are PROPOSED: pricing and packaging are undecided (L09 BLOCKED). Role for every registry key: Jira administrator through a live ADMINISTER probe; delegated role slots can hold a capability where an administrator granted them (`assurance/authorize.ts`).', '');
md.push('## Summary', '');
md.push(`Total rows: **${rows.length}** = ${json.summary.originalRows139} original matrix rows + ${nsCounts.XP ?? 0} XP extension rows + ${nsCounts.R76 ?? 0} new R76 rows.`, '');
md.push('| State | Rows |', '|---|---|', ...STATES.map((s) => `| ${s} | ${stateCounts[s]} |`), `| TOTAL | ${rows.length} |`, '');
md.push('| Namespace | Rows |', '|---|---|', ...Object.entries(nsCounts).map(([k, v]) => `| ${k} | ${v} |`), '');
const matrix = {};
for (const r of rows) { matrix[r.namespace] ??= {}; matrix[r.namespace][r.state] = (matrix[r.namespace][r.state] ?? 0) + 1; }
md.push(`| Namespace | ${STATES.join(' | ')} |`, `|---|${STATES.map(() => '---').join('|')}|`, ...Object.keys(matrix).sort((a, b) => NS_ORDER.indexOf(a) - NS_ORDER.indexOf(b)).map((k) => `| ${k} | ${STATES.map((s) => matrix[k][s] ?? 0).join(' | ')} |`), '');
md.push('Rollup by epic (primary epic of each row; a row listing several epics appears once, under its first):', '', '| Epic | Title | Status in TRACEABILITY_E01_E16.md | Rows | CANDIDATE_REACHABLE | IMPLEMENTED_UNREACHABLE | DEFAULT_OFF | DESIGN/PLANNED/NOT_STARTED | NOT_A_CUSTOMER_FEATURE |', '|---|---|---|---|---|---|---|---|---|');
for (const e of epics) { const d = e.derivedStates; md.push(`| ${e.id} | ${e.title} | ${esc(e.statusInE01E16Doc)} | ${e.memberRows} | ${d.CANDIDATE_REACHABLE ?? 0} | ${d.IMPLEMENTED_UNREACHABLE ?? 0} | ${d.DEFAULT_OFF ?? 0} | ${(d.DESIGN_ONLY ?? 0) + (d.PLANNED ?? 0) + (d.NOT_STARTED ?? 0)} | ${d.NOT_A_CUSTOMER_FEATURE ?? 0} |`); }
const allRows = rows.filter((r) => r.primaryEpic === 'ALL');
md.push(`| ALL | Cross-cutting rules and gates | n/a | ${allRows.length} | ${allRows.filter((r) => r.state === 'CANDIDATE_REACHABLE').length} | ${allRows.filter((r) => r.state === 'IMPLEMENTED_UNREACHABLE').length} | ${allRows.filter((r) => r.state === 'DEFAULT_OFF').length} | ${allRows.filter((r) => ['DESIGN_ONLY', 'PLANNED', 'NOT_STARTED'].includes(r.state)).length} | ${allRows.filter((r) => r.state === 'NOT_A_CUSTOMER_FEATURE').length} |`, '');
md.push('## Computed reachability facts (re-derived from source at the SHA above)', '');
md.push(`- Enterprise resolver keys registered: **${facts.enterpriseKeyCount}** in ${facts.enterpriseModules.length} modules (${facts.enterpriseModules.map((m) => `${m.name} ${m.keyCount}`).join(', ')}); shipped (non-registry) keys defined in \`src/gadget-resolver.ts\`: ${shippedKeys.length}.`);
md.push(`- Enterprise keys invoked by a gadget source file: **${facts.gadgetInvokedEnterpriseKeys.length}**; registered but never invoked by the gadget (API only): **${facts.gadgetUncalledEnterpriseKeys.length}**: ${facts.gadgetUncalledEnterpriseKeys.map((k) => `\`${k}\``).join(', ')}.`);
md.push(`- Pump steps (\`PUMP_STEP_TIERS\`): ${Object.entries(pumpSteps).map(([k, v]) => `${k} (${v.tier})`).join(', ')}. The hourly pump opt-in default is ${pumpOptInDefaultOff ? 'OFF' : 'ON (check)'}; a gadget caller for the opt-in key \`ft_setCollectionFlags_v1\` exists: **${facts.pumpOptInHasGadgetCaller}**.`);
md.push(`- Manifest declares a \`licensing\` block: **${manifestLicensing}**. Manifest functions: ${facts.manifestFunctions.map((f) => `${f.key} -> ${f.handler} (exported: ${f.handlerExported})`).join('; ')}.`);
md.push(`- Free-floor features (\`capabilityTiers.ts\`): ${facts.freeFloorFeatures.join(', ')}. Paid features: ${facts.paidFeatures.join(', ')}.`);
md.push(`- Portability (XP21): \`src/domain\` ${portability.srcDomainFiles} TS files, ${portability.srcDomainForgeImports} import \`@forge\`. Static import closure of the shipped entries (backend handlers + gadget main): ${bundle.size} source files.`, '');
md.push('## Gaps in the current matrix', '');
md.push('The 139-row matrix and TRACEABILITY_E01_E16.md predate several owner directives (R71-R76) and do not map the capabilities below (a search of `TRACEABILITY_139_ROWS.md` for each term returns no row). They are added as new rows, IDs unchanged elsewhere:', '');
md.push('| New row | Capability | Epics | State | Why it was missing |', '|---|---|---|---|---|');
for (const r of rows.filter((x) => x.namespace === 'R76').sort((a, b) => (a.id < b.id ? -1 : 1))) md.push(`| ${r.id} | ${esc(r.title)} | ${r.epics.join(', ')} | ${r.state} | ${esc(r.source)} |`);
md.push('', 'Also recorded as gaps (not rows): (1) XP01-XP23 had statuses but no entry-point or tier mapping until now; (2) three-way mismatch risk: `TRACEABILITY_E01_E16.md` text still describes 45 and 74 keys in places while the registry now holds ' + facts.enterpriseKeyCount + '; the JSON here is the computed count; (3) the older matrix classes (CI_PROVEN, LOCAL_PROVEN ...) measure test evidence, not customer reachability: many LOCAL_PROVEN governance rows are API-only here.', '');
md.push('## Matrix by epic', '');
for (const e of epicOrder) {
  const rs = rows.filter((r) => r.primaryEpic === e);
  md.push(`### ${e === 'ALL' ? 'Cross-cutting (all E01-E16)' : `${e} ${overlay.epics[e].title}`}`, '');
  if (e !== 'ALL') { const ep = epics.find((x) => x.id === e); md.push(`Customer problem: ${ep.customerProblem}`, '', `Epic status in TRACEABILITY_E01_E16.md: **${esc(ep.statusInE01E16Doc)}**. Missing piece there: ${esc(ep.missingPieceInE01E16Doc)}`, '', `Rows: ${rs.length}. Derived states: ${Object.entries(ep.derivedStates).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}.`, ''); }
  if (rs.length) md.push(rowTable(rs), '');
}
md.push('## Refresh and verification', '');
md.push('1. Commit the source or overlay change. 2. `cd atlassian/forge-app && node tools/gen_traceability_matrix.mjs --sha $(git rev-parse HEAD)` (needs `npm ci` for the `typescript` package; reads source only, no network). 3. Commit the three regenerated files. 4. To attach CI evidence once an exact-SHA run exists: add `--ci-run <url> --ci-result PASS`. Running the generator twice with the same arguments gives identical output; `--check` exits 1 when a file differs. The test `tests/docs/traceability_matrix_r76.test.ts` asserts the 139 IDs and E01-E16 are present, every CANDIDATE_REACHABLE row has an entry point that resolves in the registry, gadget, manifest or pump table, no row claims PRODUCTION_DEPLOYED unless its entry points exist in the production commit tree (checked independently via git), a regeneration is byte-identical (also to a second output directory via `--out-dir`), and the JSON and Markdown agree.', '');
md.push('Not verified by this document: the Marketplace listing itself (the production baseline is the git tree of the production commit named above, and tree presence is not behavioural equivalence), any hosted behaviour, any exact-SHA CI result, competitor facts beyond `firsttry-private/r68/competitor_register.md`.', '');
const mdText = `${md.join('\n')}\n`;

// ---------------------------------------------------------------- competitor markdown
const byRef = {};
for (const r of rows) for (const c of r.competitor) (byRef[c] ??= []).push(r);
const bestState = (rs) => (rs.some((r) => r.state === 'CANDIDATE_REACHABLE') ? 'CANDIDATE_REACHABLE' : rs.some((r) => r.state === 'DEFAULT_OFF') ? 'DEFAULT_OFF' : rs.some((r) => r.state === 'IMPLEMENTED_UNREACHABLE') ? 'IMPLEMENTED_UNREACHABLE' : rs.length ? rs.map((r) => r.state)[0] : 'NOT_STARTED (no row)');
const cmd = [];
cmd.push('# Competitor capability and pain-point coverage R76', '');
cmd.push(`**As of SHA: \`${sha}\`.** Generated by \`tools/gen_traceability_matrix.mjs\` (do not edit). Source of every competitor and pain-point statement: \`firsttry-private/r68/competitor_register.md\` (public Marketplace pages fetched 2026-12-07; V = verified on the fetched page, S = search-result summary of a listing, H = hypothesis). Nothing is added from elsewhere.`, '');
cmd.push(`Rules: no competitor weakness is claimed; an absent feature in the register means "not found on the fetched page", never "the competitor lacks it". **No superiority claim is made**: no comparative evidence exists (register section 4: no hands-on testing, no vendor-documentation review beyond listing pages). "Measured improvement" is filled only where the register records a measurement; otherwise UNKNOWN. All measurements are LOCAL_HARNESS (fake Jira, virtual time); hosted evidence is NONE. State and interface come from the traceability matrix (\`TRACEABILITY_MATRIX_R76.md\`) and describe the UNRELEASED CANDIDATE unless the production column says otherwise: production is version ${PRODUCTION_VERSION} (commit \`${PRODUCTION_SHA.slice(0, 8)}\`), and only rows whose entry point exists in that commit's tree count as production. A candidate-reachable row is not a shipped capability and must not be quoted as one in a listing or to a customer.`, '');
const cov = (c) => { const rs = (byRef[c.id] ?? []).filter((r) => r.state !== 'NOT_A_CUSTOMER_FEATURE'); const n = rs.filter((r) => r.state === 'CANDIDATE_REACHABLE').length; return { n, total: rs.length, prod: rs.filter((r) => r.productionDeployed).length }; };
cmd.push('| Register ID | Pain point or competitor capability | Evidence class | FirstTry rows (state) | Rows CANDIDATE_REACHABLE (unreleased candidate) / feature rows mapped | Rows in production 3.0.0 | Candidate interface | Customer problem solved (smallest improvement) | Measured improvement (evidence label) | Acceptance evidence (local tests) | Remaining / not claimed |', '|---|---|---|---|---|---|---|---|---|---|---|');
for (const c of overlay.competitors) {
  const rs = (byRef[c.id] ?? []).slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  const ifaces = uniq(rs.filter((r) => r.entries.some((e) => e.resolved)).map((r) => `${r.id}: ${r.entryPoint}`)).slice(0, 4);
  const tests = uniq(rs.flatMap((r) => r.localEvidence)).slice(0, 4);
  const rowList = rs.length ? rs.map((r) => `${r.id} (${r.state})`).join(', ') : (c.actionable === false ? 'none (not actionable for Cloud)' : 'none mapped');
  const k = cov(c);
  cmd.push(`| ${c.id} | ${esc(c.title)} | ${esc(c.cls)} | ${esc(rowList)} | ${k.total ? `${k.n}/${k.total}` : 'n/a'} | ${k.total ? `${k.prod}/${k.total}` : 'n/a'} | ${esc(ifaces.length ? ifaces.join('; ') : 'none')} | ${esc(c.solved)} | ${esc(c.measured)} (${c.label}) | ${tests.length ? tests.map((t) => `\`${t}\``).join('<br>') : 'none'} | ${esc(c.note)} |`);
}
cmd.push('', '## Reading the result', '');
const pp = overlay.competitors.filter((c) => c.kind === 'PAIN_POINT' && c.actionable !== false);
const full = pp.filter((c) => { const k = cov(c); return k.total > 0 && k.n === k.total; });
const part = pp.filter((c) => { const k = cov(c); return k.n > 0 && k.n < k.total; });
const none = pp.filter((c) => { const k = cov(c); return k.n === 0; });
const prodAny = pp.filter((c) => cov(c).prod > 0);
cmd.push(`- **Production ${PRODUCTION_VERSION} (what customers can use today):** of ${pp.length} actionable pain points, at least one mapped row exists in the production tree for **${prodAny.length}** (${prodAny.map((c) => `${c.id} ${cov(c).prod}/${cov(c).total}`).join(', ') || 'none'}); for every other pain point nothing mapped is in production. Everything else in this document is unreleased candidate functionality.`);
cmd.push(`- Candidate view: of ${pp.length} actionable pain points, every mapped feature row is CANDIDATE_REACHABLE for **${full.length}** (${full.map((c) => c.id).join(', ') || 'none'}); only some are for **${part.length}** (${part.map((c) => c.id).join(', ') || 'none'}); none is for **${none.length}** (${none.map((c) => c.id).join(', ') || 'none'}). "Reachable" means a customer entry point exists in the integrated candidate; it does not mean released to the Marketplace (see the production bullet above), and "all mapped rows reachable" does not mean the pain point is solved (see the remaining column).`);
cmd.push('- Typical reasons a mapped row is not reachable: it needs a paid licence (not enabled in the production manifest), a person-attributed identity (persistence OFF by default), or has no gadget screen (API only).');
cmd.push('- Measured improvements exist for: ' + overlay.competitors.filter((c) => c.measured !== 'UNKNOWN').map((c) => c.id).join(', ') + '. All are harness figures with assumed quotas where stated; none is a hosted measurement and none supports a comparison with another product.');
cmd.push('- Registered limits: P06 restore, P09 savings figures and P02 workflow/scheme reads need scopes or write access that are not requested or approved; they are recorded, not claimed.', '');
const compText = `${cmd.join('\n')}\n`;

// ---------------------------------------------------------------- write / check
const classMd = ['# Resolver reachability classification (R76d)', '', 'Generated by `tools/gen_traceability_matrix.mjs` from `tools/resolver_reachability_classification.json` and the gadget source. Do not edit by hand.', '',
  `Enterprise resolver keys registered: **${facts.enterpriseKeyCount}**; invoked by a gadget source file: **${facts.gadgetInvokedEnterpriseKeys.length}**; with no gadget caller: **${facts.gadgetUncalledEnterpriseKeys.length}**, each classified below. A button is built only for a customer-facing or privileged-administrator workflow; internal, scheduled, diagnostic and compatibility keys carry a proof that the capability is reached another way.`, '',
  `Scope of every statement here: the unreleased CANDIDATE tree. Production ${PRODUCTION_VERSION} (commit \`${PRODUCTION_SHA.slice(0, 8)}\`) ${prodFilePresent('src/resolvers/enterprise/modules.ts') ? 'contains the enterprise resolver registry' : 'does NOT contain the enterprise resolver registry (src/resolvers/enterprise/modules.ts is absent from its tree), so none of these keys is registered or callable in production'}; "no gadget caller" below is a property of the candidate and says nothing about a released capability.`, '',
  `By category: ${Object.entries(facts.resolverClassification.byCategory).map(([k, v]) => `${k} ${v}`).join(', ')}. By status: ${Object.entries(facts.resolverClassification.byStatus).map(([k, v]) => `${k} ${v}`).join(', ')}.`, '',
  '| Key | Category | Status | Justification | Proof (file / pattern) |', '|---|---|---|---|---|',
  ...Object.entries(classFile.keys).map(([k, v]) => `| \`${k}\` | ${v.category} | ${v.status} | ${esc(v.justification)} | ${v.proof ? `\`${v.proof.file}\` / \`${esc(v.proof.pattern)}\`` : 'none (workflow not built)'} |`), '',
  '## How the matrix state is derived (source-derived vs overlay-driven)', '',
  '- Source-derived: whether a registered key has a gadget caller (a quoted key in a non-test file under `src/gadget-ui/src`), whether a gadget component is imported, manifest modules and pump steps, the licence and identity gates of each key.',
  '- Overlay-driven (hand-maintained in `tools/traceability_r76_overlay.json` and the 139-row document): WHICH keys a row depends on (`entries`, plus every `ft_*_v1` named in the evidence column), the epic, the type, and `forced` states (a row whose state is pinned with a proof check). A row with no declared entry stays IMPLEMENTED_UNREACHABLE or DESIGN_ONLY however many screens exist, so a new gadget surface changes no row until the overlay names it.',
  '- The state also depends on gates: a row whose only entries are PAID or identity-gated becomes DEFAULT_OFF, never CANDIDATE_REACHABLE, once a screen exists.', ''];
const classText = classMd.join('\n') + '\n';
const outputs = [[OUT_JSON, jsonText], [OUT_MD, mdText], [OUT_COMP, compText], [OUT_CLASS, classText]].map(([f, t]) => [OUT_DIR && !CHECK ? path.join(path.resolve(OUT_DIR), path.basename(f)) : f, t]);
if (CHECK) {
  const bad = outputs.filter(([f, t]) => !fs.existsSync(f) || read(f) !== t).map(([f]) => rel(f));
  if (bad.length) { console.error(`traceability matrix out of date: ${bad.join(', ')}`); process.exit(1); }
  console.log('traceability matrix up to date');
} else {
  for (const [f, t] of outputs) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); }
  console.log(`wrote ${outputs.map(([f]) => rel(f)).join(', ')} (${rows.length} rows, as of ${sha})`);
  console.log(JSON.stringify(stateCounts));
}
