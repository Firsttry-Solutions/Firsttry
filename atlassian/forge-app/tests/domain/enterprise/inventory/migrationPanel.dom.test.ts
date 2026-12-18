// @vitest-environment jsdom
/** R77 migration readiness panel: explicit states, size limit, accessibility, no overclaim. Render and wiring only. */
import { describe, it, expect, vi } from 'vitest';
import { mountMigrationReadiness, MR_MAX_BYTES, NOT_COVERED, NO_GAPS_WORDS } from '../../../../src/gadget-ui/src/migrationReadiness';

const display = (title = 'Migration readiness from two inventory files') => ({ id: 'migrationreadiness', title, statement: 'S', sections: [{ heading: 'H', rows: [{ state: 'UNKNOWN', label: 'Workflows', detail: 'not read' }] }] });
const file = (name: string, size: number, text = '{"a":1}') => { const f = new File([text], name, { type: 'application/json' }); Object.defineProperty(f, 'size', { value: size }); return f; };
const setFiles = (i: HTMLInputElement, f: File) => Object.defineProperty(i, 'files', { value: [f], configurable: true });
const mount = (invoke: any, extra: any = {}) => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const m = mountMigrationReadiness(host, invoke, { readFile: async (f: File) => f.text(), ...extra }); return m.root; };
const tick = () => new Promise((r) => setTimeout(r, 0));
const click = (root: HTMLElement, t: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === t)!.dispatchEvent(new Event('click'));
const state = (root: HTMLElement) => root.querySelector('[data-ft-state]')!.getAttribute('data-ft-state');

describe('migration readiness panel', () => {
  it('always says what is NOT covered, discloses the unverified payload limit, labels every control, and requests nothing until asked', () => {
    const inv = vi.fn(); const root = mount(inv);
    expect(root.querySelector('[data-ft-not-covered]')!.textContent).toBe(NOT_COVERED); expect(NOT_COVERED).toMatch(/not the Jira Cloud Migration Assistant/); expect(NOT_COVERED).toMatch(/executes nothing/);
    expect(root.querySelector('#ft-mr-limit')!.textContent).toMatch(/not been verified/); expect(root.querySelector('#ft-mr-limit')!.textContent).toContain(`${MR_MAX_BYTES / (1024 * 1024)} MiB`);
    for (const id of ['ft-mr-source', 'ft-mr-target', 'ft-mr-ds', 'ft-mr-ids']) expect(root.querySelector(`label[for="${id}"]`), id).not.toBeNull();
    expect(root.querySelector('section')?.getAttribute('aria-labelledby') ?? root.getAttribute('aria-labelledby')).toBe('ft-mr-title'); expect(inv).not.toHaveBeenCalled(); expect(state(root)).toBe('IDLE');
    expect(/ready to migrate|migration is complete|fully compatible|safe to migrate/i.test(root.textContent!)).toBe(false);
  });
  it('refuses missing files and oversize pairs before any call; unreadable JSON is refused locally', async () => {
    const inv = vi.fn(); const root = mount(inv);
    click(root, 'Readiness report'); await tick(); expect(state(root)).toBe('REFUSED'); expect(root.textContent).toMatch(/Choose both files/);
    setFiles(root.querySelector('#ft-mr-source')!, file('a.json', MR_MAX_BYTES / 2 + 1)); setFiles(root.querySelector('#ft-mr-target')!, file('b.json', MR_MAX_BYTES / 2 + 1));
    click(root, 'Readiness report'); await tick(); expect(state(root)).toBe('REFUSED'); expect(root.textContent).toMatch(/Nothing was sent/);
    setFiles(root.querySelector('#ft-mr-source')!, file('a.json', 5, 'not json')); setFiles(root.querySelector('#ft-mr-target')!, file('b.json', 5));
    click(root, 'Readiness report'); await tick(); await tick(); expect(root.textContent).toMatch(/could not be read as an inventory file/); expect(inv).not.toHaveBeenCalled();
  });
  it('maps every server answer to an explicit state with honest wording', async () => {
    const answers: any[] = [
      { ok: true, data: { status: 'DISABLED', reason: 'FLAG_OFF' } },
      { ok: true, data: { status: 'NOT_ASSESSABLE', display: display() } },
      { ok: true, data: { status: 'ATTENTION_NEEDED', display: display() } },
      { ok: true, data: { status: 'NO_GAPS_IN_COMPARED_DATASETS', display: display() } },
      { ok: false, code: 'DOCUMENT_INVALID', reasons: ['SOURCE:LIST_HASH_MISMATCH'] },
      { ok: false, status: 'ERROR', message: 'boom' },
      { ok: true, data: { status: 'NO_GAPS_IN_COMPARED_DATASETS', display: { id: 'bad id' } } },
    ];
    const inv = vi.fn(async () => answers.shift()); const root = mount(inv);
    setFiles(root.querySelector('#ft-mr-source')!, file('a.json', 5)); setFiles(root.querySelector('#ft-mr-target')!, file('b.json', 5));
    const seen: string[] = [];
    for (let i = 0; i < 7; i++) { click(root, 'Readiness report'); await tick(); await tick(); await tick(); seen.push(state(root)!); }
    expect(seen).toEqual(['DISABLED', 'NOT_ASSESSABLE', 'ATTENTION', 'NO_GAPS', 'REFUSED', 'ERROR', 'ERROR']);
    expect(inv).toHaveBeenCalledTimes(7);
    const inv2 = vi.fn(async () => ({ ok: true, data: { status: 'NO_GAPS_IN_COMPARED_DATASETS', display: display() } })); const r2 = mount(inv2);
    setFiles(r2.querySelector('#ft-mr-source')!, file('a.json', 5)); setFiles(r2.querySelector('#ft-mr-target')!, file('b.json', 5)); click(r2, 'Readiness report'); await tick(); await tick(); await tick();
    expect(r2.querySelector('[data-ft-headline]')!.textContent).toBe(NO_GAPS_WORDS); expect(NO_GAPS_WORDS).toMatch(/not a statement that a migration is ready/); expect(r2.querySelector('[data-ft-legend]')).not.toBeNull();
    expect(r2.querySelector('[data-ft-review] ul li')!.textContent).toMatch(/Unverified/);
  });
  it('plan and remap send exactly the parsed files and validated lookup; invalid lookup is refused locally; download is the server result; text is never HTML', async () => {
    const dl = vi.fn(); const inv = vi.fn(async (k: string) => ({ ok: true, data: { status: 'OK', display: display('<img src=x onerror=alert(1)>') } })); const root = mount(inv, { download: dl });
    setFiles(root.querySelector('#ft-mr-source')!, file('a.json', 5, '{"s":1}')); setFiles(root.querySelector('#ft-mr-target')!, file('b.json', 5, '{"t":2}'));
    click(root, 'Dry-run plan'); await tick(); await tick(); await tick(); expect(inv).toHaveBeenLastCalledWith('ft_getMigrationPlan_v1', { source: { s: 1 }, target: { t: 2 } }); expect(state(root)).toBe('PLAN');
    expect(root.querySelector('img')).toBeNull(); expect(root.querySelector('[data-ft-headline]')!.textContent).toMatch(/nothing was changed/);
    (root.querySelector('#ft-mr-ids') as HTMLInputElement).value = ' customfield_1 , customfield_2 ,';
    click(root, 'Show id remap'); await tick(); await tick(); await tick(); expect(inv).toHaveBeenLastCalledWith('ft_getMigrationIdRemap_v1', { source: { s: 1 }, target: { t: 2 }, lookup: { dataset: 'fields', ids: ['customfield_1', 'customfield_2'] } });
    expect(state(root)).toBe('REMAP'); click(root, 'Download this result (JSON)'); expect(dl).toHaveBeenCalledWith('firsttry-migrationidremap.json', expect.stringContaining('"status": "OK"'), 'application/json');
    const calls = inv.mock.calls.length; (root.querySelector('#ft-mr-ids') as HTMLInputElement).value = Array.from({ length: 101 }, (_, i) => `i${i}`).join(',');
    click(root, 'Show id remap'); await tick(); expect(inv.mock.calls.length).toBe(calls); expect(root.querySelector('#ft-mr-ids')!.getAttribute('aria-invalid')).toBe('true');
  });
});
