// @vitest-environment jsdom
/**
 * Bridge diagnostics panel (executed under a DOM environment).
 *
 * These 15 tests were previously skipped as "requires browser DOM" and, once un-skipped, proved STALE: they stubbed a global
 * `invoke` and asserted ping behaviour (pingAttempted, ping-timeout) that the implementation no longer has. The current
 * contract (src/gadget-ui/src/_FATAL_MISSING_FORGE_BRIDGE.ts): `invoke` is a named import from @forge/bridge (mocked here,
 * including the major-upgrade case where it is absent); the probe only checks that it is a function and never calls it;
 * on failure a fatal panel with copyable JSON diagnostics is rendered and nothing is thrown.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Mod = typeof import('../src/gadget-ui/src/_FATAL_MISSING_FORGE_BRIDGE');

async function load(invokeImpl: unknown): Promise<{ mod: Mod; invoke: unknown }> {
  vi.resetModules();
  vi.doMock('@forge/bridge', () => ({ invoke: invokeImpl }));
  const mod = await import('../src/gadget-ui/src/_FATAL_MISSING_FORGE_BRIDGE');
  return { mod, invoke: invokeImpl };
}

describe('p4_bridge_diagnostics_panel', () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    document.body.innerHTML = '';
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); vi.doUnmock('@forge/bridge'); });

  describe('probeForgeBridge() structured probe', () => {
    it('TEST 1: returns every required field when invoke is missing', async () => {
      const { mod } = await load(undefined);
      const p = await mod.probeForgeBridge('req-1');
      for (const f of ['uiReqId', 'ts', 'href', 'referrer', 'inIframe', 'invokeType', 'hasForgeGlobalBridgeScript', 'hasIframeResizerScript', 'pingAttempted', 'pingOk', 'pingErr']) {
        expect(p).toHaveProperty(f);
      }
      expect(p.uiReqId).toBe('req-1');
      expect(p.invokeType).toBe('undefined');
    });
    it('TEST 2: missing invoke is reported factually (pingOk false, explicit error, no ping attempted)', async () => {
      const { mod } = await load(undefined);
      const p = await mod.probeForgeBridge('req-2');
      expect(p.pingAttempted).toBe(false);
      expect(p.pingOk).toBe(false);
      expect(p.pingErr).toBe('invoke not available');
    });
    it('TEST 3: a function invoke is accepted WITHOUT being called (the probe never pings)', async () => {
      const invoke = vi.fn();
      const { mod } = await load(invoke);
      const p = await mod.probeForgeBridge('req-3');
      expect(p.invokeType).toBe('function');
      expect(p.pingOk).toBe(true);
      expect(p.pingAttempted).toBe(false);
      expect(p.pingErr).toBeNull();
      expect(invoke).not.toHaveBeenCalled();
    });
    it('TEST 4: a non-function invoke (e.g. an object after an SDK shape change) is rejected', async () => {
      const { mod } = await load({ default: () => {} });
      const p = await mod.probeForgeBridge('req-4');
      expect(p.invokeType).toBe('object');
      expect(p.pingOk).toBe(false);
    });
    it('TEST 5: detects the Forge global-bridge and iframe-resizer scripts in the document', async () => {
      const s1 = document.createElement('script'); s1.src = 'https://example.invalid/global-bridge.js';
      const s2 = document.createElement('script'); s2.src = 'https://example.invalid/iframeResizer.js';
      document.head.append(s1, s2);
      const { mod } = await load(vi.fn());
      const p = await mod.probeForgeBridge('req-5');
      expect(p.hasForgeGlobalBridgeScript).toBe(true);
      expect(p.hasIframeResizerScript).toBe(true);
    });
  });

  describe('ensureForgeBridgeOrRenderFatal() contract', () => {
    it('TEST 6: { ok: true, probe } and no panel when the bridge is present', async () => {
      const { mod } = await load(vi.fn());
      const r = await mod.ensureForgeBridgeOrRenderFatal(container);
      expect(r.ok).toBe(true);
      expect(r.probe.pingOk).toBe(true);
      expect(container.querySelector('#forge-bridge-fatal-error-panel')).toBeNull();
    });
    it('TEST 7: { ok: false, probe } and no throw when the bridge is missing', async () => {
      const { mod } = await load(undefined);
      await expect(mod.ensureForgeBridgeOrRenderFatal(container)).resolves.toMatchObject({ ok: false });
      const r = await mod.ensureForgeBridgeOrRenderFatal(container);
      expect(r.probe.pingOk).toBe(false);
      expect(r.probe.pingErr).toBe('invoke not available');
    });
    it('TEST 8: renders the fatal panel with a title and JSON diagnostics', async () => {
      const { mod } = await load(undefined);
      await mod.ensureForgeBridgeOrRenderFatal(container);
      const panel = container.querySelector('#forge-bridge-fatal-error-panel');
      expect(panel).toBeTruthy();
      expect(panel!.querySelector('h1')!.textContent).toContain('Forge Bridge Unavailable');
      const pre = panel!.querySelector('pre')!.textContent!;
      expect(pre).toContain('"uiReqId"');
      expect(pre).toContain('"pingOk"');
      expect(() => JSON.parse(pre)).not.toThrow();
    });
    it('TEST 9: the fatal panel includes a copy button', async () => {
      const { mod } = await load(undefined);
      await mod.ensureForgeBridgeOrRenderFatal(container);
      expect(container.querySelector('button')!.textContent).toContain('Copy');
    });
    it('TEST 10: the copy button writes the diagnostics JSON to the clipboard', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const { mod } = await load(undefined);
      await mod.ensureForgeBridgeOrRenderFatal(container);
      (container.querySelector('button') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 20));
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(JSON.parse(writeText.mock.calls[0][0] as string)).toHaveProperty('pingOk', false);
    });
  });

  describe('console logging', () => {
    it('TEST 11: logs the [UI_BRIDGE_RUNTIME_PROOF] and [BRIDGE_READINESS_PROOF] markers', async () => {
      const { mod } = await load(vi.fn());
      await mod.ensureForgeBridgeOrRenderFatal(container);
      const logged = (console.log as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
      expect(logged.some((l) => l.includes('[UI_BRIDGE_RUNTIME_PROOF]'))).toBe(true);
      expect(logged.some((l) => l.includes('[BRIDGE_READINESS_PROOF]'))).toBe(true);
    });
    it('TEST 12: logs the [FORGE_BRIDGE_FATAL] marker when the bridge is missing, and not when present', async () => {
      const missing = await load(undefined);
      await missing.mod.ensureForgeBridgeOrRenderFatal(container);
      const errs = () => (console.error as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
      expect(errs().some((l) => l.includes('[FORGE_BRIDGE_FATAL]'))).toBe(true);
      (console.error as unknown as ReturnType<typeof vi.fn>).mockClear();
      const ok = await load(vi.fn());
      await ok.mod.ensureForgeBridgeOrRenderFatal(container);
      expect(errs().some((l) => l.includes('[FORGE_BRIDGE_FATAL]'))).toBe(false);
    });
  });

  describe('contract shape', () => {
    it('TEST 13: the probe has exactly the documented fields', async () => {
      const { mod } = await load(vi.fn());
      const p = await mod.probeForgeBridge('c');
      expect(Object.keys(p).sort()).toEqual(['hasForgeGlobalBridgeScript', 'hasIframeResizerScript', 'href', 'inIframe', 'invokeType', 'pingAttempted', 'pingErr', 'pingOk', 'referrer', 'ts', 'uiReqId']);
    });
    it('TEST 14: BridgeCheckResult has a boolean ok and a probe', async () => {
      const { mod } = await load(vi.fn());
      const r = await mod.ensureForgeBridgeOrRenderFatal(container);
      expect(typeof r.ok).toBe('boolean');
      expect(r.probe).toHaveProperty('uiReqId', 'ui-boot-check');
    });
    it('TEST 15: diagnostics contain no credentials or tokens (only environment facts)', async () => {
      const { mod } = await load(undefined);
      const r = await mod.ensureForgeBridgeOrRenderFatal(container);
      expect(JSON.stringify(r.probe)).not.toMatch(/token|secret|password|authorization|bearer/i);
    });
  });
});
