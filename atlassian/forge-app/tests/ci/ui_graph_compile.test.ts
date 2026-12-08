/**
 * Packaged gadget UI compile gate (ratchet). The UI sources resolve @forge/bridge from src/gadget-ui/node_modules (bridge 3.x), whose
 * types differ from the root bridge 7.x: without that install the result would depend on the environment. The gate therefore needs
 * `npm ci` in src/gadget-ui. Locally it skips when that install is absent; CI sets FT_REQUIRE_UI_GRAPH=1 after installing it, which
 * turns an absent install into a failure (never a silent skip). Baseline: tests/ci/handler_graph_baseline.json.
 */
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';

const ROOT = join(__dirname, '../..');
const hasUiDeps = existsSync(join(ROOT, 'src/gadget-ui/node_modules/@forge/bridge'));
const required = process.env.FT_REQUIRE_UI_GRAPH === '1';

describe('packaged gadget UI compile gate', () => {
  it('has the gadget-ui dependencies installed when required', () => {
    if (required) expect(hasUiDeps, 'run npm ci in src/gadget-ui before this gate').toBe(true);
  });
  it.runIf(hasUiDeps)('the packaged gadget UI sources (excluding test files) compile with no new diagnostic', () => {
    const uiRoot = join(ROOT, 'src/gadget-ui');
    const cfg = ts.getParsedCommandLineOfConfigFile(join(uiRoot, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined });
    expect(cfg).toBeTruthy();
    const isTest = (f: string) => /\/__tests__\//.test(f) || /\.(test|spec)\.tsx?$/.test(f);
    const roots = cfg!.fileNames.filter((f) => !f.includes('/node_modules/') && !isTest(f));
    expect(roots.length, 'the UI source set is not empty').toBeGreaterThan(5);
    const program = ts.createProgram({ rootNames: roots, options: { ...cfg!.options, noEmit: true } });
    const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.file === undefined || (!d.file.fileName.includes('/node_modules/') && !isTest(d.file.fileName)));
    const msgs = diags.map((d) => `${d.file ? d.file.fileName.slice(ROOT.length + 1) : '(global)'} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 160)}`);
    // Diagnostics about the build-generated modules (./build/*.gen, ui_build_meta) depend on which generator step has run (pretest vs
    // build:gadget) and are covered by the build identity gates; they are not source type debt, so they are excluded here.
    const generated = (m: string) => /["'.\/]build\/[A-Za-z_.]*(gen|backend_build|ui_build_meta)/.test(m);
    const found = [...new Set(msgs.filter((m) => !generated(m)))].sort();
    // Same ratchet as the handler graph: known historical UI diagnostics are recorded; none may be added; the list may only shrink.
    const baseline: string[] = JSON.parse(readFileSync(join(__dirname, 'handler_graph_baseline.json'), 'utf8')).known_historical_ui_diagnostics;
    expect(found.filter((k) => !baseline.includes(k)), 'new diagnostics in the packaged UI sources').toEqual([]);
    expect(baseline.filter((k) => !found.includes(k)), 'stale UI baseline entries (debt paid: remove them)').toEqual([]);
  }, 180_000);
});
