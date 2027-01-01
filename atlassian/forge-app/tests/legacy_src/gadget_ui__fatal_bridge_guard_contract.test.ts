// @vitest-environment jsdom
// Contract of ensureForgeBridgeOrRenderFatal: a NAMED export, async, resolving to { ok, probe }. ok is true when the bridge's invoke is a function; otherwise a fatal panel is rendered into
// the container and ok is false. The earlier version expected a plain boolean, which the function stopped returning when the real bridge probe was added (outdated expectation).
import { describe, it, expect, vi, beforeEach } from 'vitest';

beforeEach(() => { vi.resetModules(); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });
const load = async (invoke: unknown) => { vi.doMock('@forge/bridge', () => ({ invoke })); return import('../../src/gadget-ui/src/_FATAL_MISSING_FORGE_BRIDGE'); };

describe('_FATAL_MISSING_FORGE_BRIDGE canonical contract', () => {
  it('is a named export (not a default export) and keeps its name', async () => {
    const mod = await load(() => Promise.resolve({}));
    expect(typeof mod.ensureForgeBridgeOrRenderFatal).toBe('function'); expect(mod.ensureForgeBridgeOrRenderFatal.name).toBe('ensureForgeBridgeOrRenderFatal'); expect((mod as any).default).toBeUndefined();
  });
  it('resolves { ok: true } and renders nothing when the bridge invoke is a function', async () => {
    const { ensureForgeBridgeOrRenderFatal } = await load(() => Promise.resolve({}));
    const container = document.createElement('div');
    const r = await ensureForgeBridgeOrRenderFatal(container);
    expect(r.ok).toBe(true); expect(r.probe.invokeType).toBe('function'); expect(container.childNodes.length).toBe(0);
  });
  it('resolves { ok: false } and renders the fatal panel into the container when invoke is missing', async () => {
    const { ensureForgeBridgeOrRenderFatal } = await load(undefined);
    const container = document.createElement('div');
    const r = await ensureForgeBridgeOrRenderFatal(container);
    expect(r.ok).toBe(false); expect(r.probe.pingOk).toBe(false); expect(r.probe.pingErr).toBe('invoke not available'); expect(container.childNodes.length).toBeGreaterThan(0); expect((container.textContent ?? '').length).toBeGreaterThan(20);
  });
});
