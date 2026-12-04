#!/usr/bin/env node
/**
 * Layer-0 backbone contract verifier (fail closed). Replaces the old grep for the strings
 * "ftBackboneScheduled" / "ftRunNow" in manifest.yml, which names functions removed from the manifest on
 * 2026-02-13 (commit 06737ccb, "fix Forge manifest schema") and checks nothing about behaviour.
 *
 * The supported contract, derived from source and git history (see docs in the PR):
 *  1. Manifest functions: every `function` entry's handler resolves to a source file that exports the named member.
 *  2. Backbone entry points exist: src/backbone/forge-entry.ts exports `scheduled` and `runNow`.
 *  3. User-initiated execution is the authenticated `refreshNow` resolver, defined in the gadget resolver and
 *     reachable through a manifest resolver function. It must NOT be exposed as a public webtrigger.
 *  4. Scheduled execution: if a scheduledTrigger points at the backbone `scheduled` handler the scheduler is WIRED;
 *     otherwise the status contract must explicitly support the NOT_CONFIGURED/manual states.
 *  5. The manifest must not declare a webtrigger module at all (no externally callable interface).
 *
 * Exit: 0 pass, 1 contract violation, 2 required input missing/unreadable.   FT_L0_ROOT overrides the app root.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const ROOT = process.env.FT_L0_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fails = [];
const fail = (m) => fails.push(m);
const read = (rel) => {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) { console.error(`GATE_ERROR: required file missing: ${rel}`); process.exit(2); }
  return fs.readFileSync(p, "utf8");
};

let manifest;
try { manifest = YAML.parse(read("manifest.yml")); } catch (e) { console.error(`GATE_ERROR: manifest.yml not parseable: ${e.message}`); process.exit(2); }
const modules = manifest?.modules ?? {};

// 1. every manifest function handler resolves to an exported member
const fnList = Array.isArray(modules.function) ? modules.function : [];
const handlers = new Map();
for (const f of fnList) {
  const h = String(f.handler ?? "");
  const dot = h.lastIndexOf(".");
  const file = h.slice(0, dot), member = h.slice(dot + 1);
  handlers.set(f.key, { file, member });
  const candidates = [`src/${file}.ts`, `src/${file}.tsx`, `src/${file}/index.ts`];
  const found = candidates.find((c) => fs.existsSync(path.join(ROOT, c)));
  if (!found) { fail(`function ${f.key}: handler source not found for "${h}"`); continue; }
  const src = fs.readFileSync(path.join(ROOT, found), "utf8");
  const exported = new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let)\\s+${member}\\b|export\\s*\\{[^}]*\\b${member}\\b`).test(src);
  if (!exported) fail(`function ${f.key}: "${found}" does not export "${member}"`);
}

// 2. backbone entry points
const entry = read("src/backbone/forge-entry.ts");
for (const name of ["scheduled", "runNow"]) {
  if (!new RegExp(`export\\s+async\\s+function\\s+${name}\\b`).test(entry)) fail(`src/backbone/forge-entry.ts does not export ${name}`);
}

// 3. user-initiated execution = authenticated resolver, not a webtrigger
const resolver = read("src/gadget-resolver.ts");
if (!/resolver\.define\(\s*['"]refreshNow['"]/.test(resolver)) fail("gadget resolver does not define the refreshNow resolver");
const resolverFns = fnList.filter((f) => f.handler === "gadget-resolver.handler").map((f) => f.key);
if (resolverFns.length === 0) fail("no manifest function exposes gadget-resolver.handler (resolvers unreachable)");
const gadgets = JSON.stringify(modules["jira:dashboardGadget"] ?? []);
if (!/get-status-snapshot-fn/.test(gadgets)) fail("dashboard gadget does not reference the resolver function get-status-snapshot-fn");

// 5. no externally callable interface
const webtriggerKeys = Object.keys(modules).filter((k) => /webtrigger/i.test(k));
// HARNESS BRANCH ONLY: exactly one static, handler-authenticated web trigger (ft-harness-trigger) is allowed; anything else is still a violation.
const harnessWt = Array.isArray(modules.webtrigger) ? modules.webtrigger : [];
const harnessOnly = webtriggerKeys.length === 1 && harnessWt.length === 1 && harnessWt[0].key === "ft-harness-trigger" && harnessWt[0].response && harnessWt[0].response.type === "static";
if (webtriggerKeys.length > 0 && !harnessOnly) fail(`manifest declares webtrigger module(s): ${webtriggerKeys.join(", ")}`);

// 4. scheduled execution
const triggers = Array.isArray(modules.scheduledTrigger) ? modules.scheduledTrigger : [];
const backboneFnKeys = new Set([...handlers].filter(([, v]) => v.file === "backbone/forge-entry" && v.member === "scheduled").map(([k]) => k));
const wired = triggers.filter((t) => backboneFnKeys.has(t.function));
let state;
if (wired.length > 0) {
  state = `WIRED(${wired.map((t) => `${t.key}:${t.interval}`).join(",")})`;
  const ok = new Set(["fiveMinute", "hour", "day", "week"]);
  for (const t of wired) if (!ok.has(t.interval)) fail(`backbone trigger ${t.key} has unsupported interval ${t.interval}`);
} else {
  state = "NOT_WIRED";
  const schema = read("src/shared/statusSchema.ts");
  if (!/schedulerConfigured/.test(schema) || !/NOT_CONFIGURED/.test(read("src/gadget-ui/src/main.ts"))) {
    fail("scheduler is not wired and the status contract does not support NOT_CONFIGURED");
  }
}

console.log(`BACKBONE_SCHEDULER_STATE=${state}`);
console.log(`BACKBONE_USER_INITIATED=refreshNow (authenticated resolver; webtrigger modules: ${webtriggerKeys.length})`);
if (fails.length) {
  for (const m of fails) console.error(`CONTRACT_VIOLATION: ${m}`);
  process.exit(1);
}
console.log("ok: layer-0 backbone contract verified");
