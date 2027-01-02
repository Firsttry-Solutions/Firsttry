// @vitest-environment jsdom
// The REAL render functions of the dashboard (renderL0Dashboard, renderStatusBanner) with hostile values in every field they show: the values appear as text, nothing is created from them.
import { describe, it, expect, vi } from 'vitest';
vi.mock('@forge/bridge', () => ({ invoke: vi.fn(async () => ({ ok: false })), view: { getContext: vi.fn(async () => ({})) }, requestJira: vi.fn() }));
import { renderL0Dashboard, type L0DashboardState } from '../../src/gadget-ui/src/l0_snapshot_mapper';
import { renderStatusBanner } from '../../src/gadget-ui/src/snapshot_ui/renderStatusBanner';

const HOSTILE = ['<img src=x onerror=alert(1)>', '"><script>alert(2)</script>', "' onmouseover='alert(3)", '<a href="javascript:alert(4)">x</a>', '</div><div id="injected">', '<svg onload=alert(5)>'];
// The structure (every element with its attribute NAMES) must not depend on the value: a hostile value renders the same tree as a harmless one, with no handler attribute and no injected id.
const sig = (root: Element) => [root, ...root.querySelectorAll('*')].map((e) => `${e.tagName}[${[...e.attributes].map((a) => a.name).sort().join(',')}]`).join('|');
const bad = (root: Element) => [...root.querySelectorAll('*')].flatMap((e) => [...e.attributes].filter((a) => /^on/i.test(a.name) || a.name === 'srcdoc').map((a) => `${e.tagName}.${a.name}`)).concat([...root.querySelectorAll('#injected')].map(() => '#injected'));
// the same text with the markup characters taken out (so any branch the code takes on the text is the same for both)
const benignOf = (v: string) => v.replace(/[<>"'&`]/g, '');
const base = (over: Partial<L0DashboardState>): L0DashboardState => ({ status: 'AVAILABLE', reasonCode: 'PROOF_OK', snapshotId: 'SNAP-1', createdAtUtc: '2026-01-01T00:00:00.000Z', schemaVersion: 'v1', error: null, note: 'n', ...over } as L0DashboardState);

describe('renderL0Dashboard with hostile values', () => {
  for (const v of HOSTILE) {
    it(`AVAILABLE: snapshot id, created time and schema version ${JSON.stringify(v).slice(0, 30)} are text`, () => {
      const mk = (x: string) => renderL0Dashboard(base({ snapshotId: x, createdAtUtc: x, schemaVersion: x, metadata: { coverage: { declaration: x, note: x } } as any }));
      const root = mk(v); document.body.innerHTML = ''; document.body.appendChild(root);
      expect(bad(root)).toEqual([]); expect(root.textContent).toContain(v); expect(sig(root)).toBe(sig(mk(benignOf(v))));
    });
    it(`NO_SNAPSHOT / INVALID_SNAPSHOT / HARD_ERROR: the error text ${JSON.stringify(v).slice(0, 30)} is text`, () => {
      for (const [status, reasonCode] of [['NO_SNAPSHOT', 'STATE_NO_SNAPSHOT'], ['INVALID_SNAPSHOT', 'STATE_INVALID_SNAPSHOT'], ['HARD_ERROR', 'STATE_HARD_ERROR']] as const) {
        const mk = (x: string) => renderL0Dashboard(base({ status, reasonCode, error: x, snapshotId: x, createdAtUtc: x, note: x }));
        const root = mk(v); document.body.innerHTML = ''; document.body.appendChild(root);
        expect(bad(root), status).toEqual([]); expect(sig(root), status).toBe(sig(mk(benignOf(v))));
      }
    });
  }
  it('the code elements carry the value as text (Reason / Error / Snapshot ID / Created)', () => {
    const v = '<b>x</b>&amp;';
    for (const [status, reasonCode] of [['INVALID_SNAPSHOT', 'STATE_INVALID_SNAPSHOT'], ['HARD_ERROR', 'STATE_HARD_ERROR']] as const) {
      const root = renderL0Dashboard(base({ status, reasonCode, error: v })); const codes = [...root.querySelectorAll('code')].map((c) => c.textContent);
      expect(codes).toContain(v); expect(root.querySelector('code b')).toBeNull();
    }
  });
});
describe('renderStatusBanner with hostile values', () => {
  it('the banner text is built without markup from values (red / yellow / green)', () => {
    for (const color of ['red', 'yellow', 'green'] as const) {
      const mk = (x: string) => renderStatusBanner({ color, message: x, legacyData: { x } } as any); const el = mk(HOSTILE[1]); const ref = mk(benignOf(HOSTILE[1])); if (!el || !ref) continue;
      document.body.innerHTML = ''; document.body.appendChild(el); expect(bad(el)).toEqual([]); expect(sig(el)).toBe(sig(ref));
    }
  });
});
