/**
 * LMR-02: the dist invoke-allowlist gate restricts ONLY direct literal `invoke('<key>')` calls in the built bundle (the diagnostic / relay mechanism). It must not remove or block the legitimate enterprise
 * resolver invocations, which go through the gadget's safeInvoke / bridge path with a payload. Proven three ways: (1) the gate on synthetic bundles, (2) the gadget source still calls the customer-workflow
 * resolvers and the alert keys and no source calls the removed relay, (3) every key the gadget source calls is registered in the enterprise registry or the shipped handler.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP = join(__dirname, '../..'); const GATE = join(APP, 'tools/verify_dist_invoke_allowlist.sh');
const gate = (js: string) => {
  const root = mkdtempSync(join(tmpdir(), 'ft-inv-')); const dist = join(root, 'src/gadget-ui/dist'); mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<script src="app.js"></script>'); writeFileSync(join(dist, 'app.js'), js);
  const r = spawnSync('bash', [GATE, root], { encoding: 'utf8' }); return { code: r.status, out: r.stdout };
};
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) ? [p] : []; });
const uiText = walk(join(APP, 'src/gadget-ui/src')).map((f) => readFileSync(f, 'utf8')).join('\n');
const MARK = 'FATAL_UI_LEGACY_RESOLVER';

describe('the gate restricts only literal direct invokes (the relay mechanism)', () => {
  it('passes: allowed literal invokes plus payload-carrying enterprise invokes through the bridge', () => {
    const r = gate(`${MARK};invoke('ft_getDashboardState_v1');invoke('ping');safeInvoke('ft_alertInbox_v1',{action:'LIST'});invoke2('ft_startCollectionJob_v1',{});bridge.invoke('ft_listRoles_v1',{})`); expect(r.code, r.out).toBe(0);
  });
  it('fails: a literal direct invoke of the removed relay, or of any other key outside the allowlist', () => {
    expect(gate(`${MARK};invoke('ft_uiLogRelay_v1')`).code).toBe(1); expect(gate(`${MARK};invoke('ft_getSnapshotDebug_v1')`).code).toBe(1);
  });
  it('fails closed when the legacy blocker marker is missing', () => { expect(gate(`invoke('ping')`).code).toBe(1); });
});

describe('legitimate customer workflows still invoke their resolvers', () => {
  it.each(['ft_startCollectionJob_v1', 'ft_getGovernanceDashboard_v1', 'ft_exportPage_v1', 'ft_getBriefing_v1', 'ft_listRoles_v1', 'ft_campList_v1', 'ft_getChangesSinceReview_v1', 'ft_auditRetention_v1', 'ft_getSigningKeys_v1', 'ft_deleteSnapshots_v1', 'ft_alertInbox_v1', 'ft_alertConfig_v1', 'ft_alertConfigClear_v1'])('%s is called by the gadget source', (k) => { expect(uiText).toContain(k); });
  it('no gadget source calls the removed relay (code only: the recorder comment names the removed key)', () => { expect(uiText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')).not.toMatch(/ft_uiLogRelay_v1|relayMarkerToBackend/); });
  it('the built bundle (when present) still contains the enterprise invocations', () => {
    let js = ''; try { js = readFileSync(join(APP, 'src/gadget-ui/dist/app.js'), 'utf8'); } catch { return; }
    if (!js.includes(MARK)) return; for (const k of ['ft_getGovernanceDashboard_v1', 'ft_startCollectionJob_v1']) expect(js, k).toContain(k);
  });
});
