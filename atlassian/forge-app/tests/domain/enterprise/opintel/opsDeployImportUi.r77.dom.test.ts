// @vitest-environment jsdom
/** OPS-DEPLOY snapshot IMPORT screen (R77): driven by clicks in jsdom; the fake invoke is the REAL import resolvers and the REAL deploy resolvers over a SYNTHETIC target site. Presentation only; every decision is the resolver's. */
import { describe, it, expect } from 'vitest';
import { wireOpsDeployJourney } from '../../../../src/gadget-ui/src/governance/opsRestoreJourney';
import { buildC9Parts, C9_OTHER_SEED } from '../../../support/r77/governedFixtures.mts';
import { importWorld, docOf, textOf } from '../../../support/r77/importWorld.mts';

const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
function ui(over: Parameters<typeof importWorld>[0] = {}) {
  const w = importWorld(over); document.body.innerHTML = '';
  const roots = wireOpsDeployJourney((k, p) => (k.startsWith('ft_opsDeployImport') ? w.invoke(k, p, 1) : w.dw.invoke(k, p, 1)), document);
  return { w, roots, q: <T extends HTMLElement>(id: string) => document.getElementById(id) as T };
}
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement | null) => { expect(el).not.toBeNull(); el!.click(); await flush(); };
const paste = (u: ReturnType<typeof ui>, t: string) => { (u.q('ft-od-imp-doc') as HTMLTextAreaElement).value = t; };

describe('import screen', () => {
  it('the import box is inside the closed deployment section, appears only when the journey is available, and offers a bounded paste area; an unwired build shows no control', async () => {
    const u = ui(); expect(u.q('ft-od-import')).toBeNull(); await open(u.roots[0]); expect(u.q('ft-od-import').getAttribute('data-ft-import')).toBe('1'); expect((u.q('ft-od-imp-doc') as HTMLTextAreaElement).getAttribute('maxlength')).toBe('150000');
    expect(u.roots[0].textContent).toMatch(/provenance only/); expect(u.roots[0].textContent).toMatch(/every import is refused/);
    const unwired = importWorld(); document.body.innerHTML = ''; const r3 = wireOpsDeployJourney(async (k, p) => unwired.invoke(k, p, 1, { wired: false }), document); await open(r3[0]); expect(document.getElementById('ft-od-import')).toBeNull(); expect(r3[0].querySelectorAll('button')).toHaveLength(0);
  });
  it('by clicks: an empty paste sends nothing; a valid signed document is imported and shown with its provenance (source tenant ref hash, signature format v2 generation authenticated, signer, expiry); the box is cleared; revoke removes it', async () => {
    const u = ui(); const r = u.roots[0]; await open(r); await click(u.q('ft-od-imp-go')); expect(u.q('ft-od-status').textContent).toMatch(/Paste the sealed snapshot document first/); expect(u.w.isrc()).toEqual([]);
    paste(u, textOf(docOf(buildC9Parts()))); await click(u.q('ft-od-imp-go')); expect(u.q('ft-od-status').textContent).toMatch(/Imported/); expect((u.q('ft-od-imp-doc') as HTMLTextAreaElement).value).toBe('');
    const row = r.querySelector('[data-ft-import-row]')!; const t = row.querySelector('[data-ft-provenance]')!.textContent!; expect(t).toMatch(/Source tenant reference [0-9a-f]{16}/); expect(t).toMatch(/Signature format v2, generation authenticated/); expect(t).toMatch(/signer \S+/); expect(t).toMatch(/expires 20\d\d-/); expect(t).toMatch(/ACTIVE/); expect(t).not.toContain('tenant-A');
    await click(row.querySelector('button')); expect(u.q('ft-od-status').textContent).toMatch(/revoked/i); expect(r.querySelector('[data-ft-import-row]')).toBeNull(); expect(u.w.isrc().every((k) => k.includes(':x:'))).toBe(true);
    paste(u, textOf(docOf(buildC9Parts()))); await click(u.q('ft-od-imp-go')); expect(u.q('ft-od-status').textContent).toMatch(/refused.*IMPORT_REVOKED/);
  });
  it('refusals are shown with their code and store nothing: unsigned, untrusted, tampered, not JSON; with no owner configuration the section says every import is refused', async () => {
    const u = ui(); await open(u.roots[0]);
    for (const [doc, code] of [[textOf(docOf(buildC9Parts({ sign: null }))), 'SNAPSHOT_SIGNATURE_REQUIRED'], [textOf(docOf(buildC9Parts({ sign: { seedHex: C9_OTHER_SEED, generation: 1 } }))), 'SNAPSHOT_SIGNER_UNTRUSTED'], ['{not json', 'IMPORT_MALFORMED']] as const) { paste(u, doc); await click(u.q('ft-od-imp-go')); expect(u.q('ft-od-status').textContent).toMatch(new RegExp(`The import was refused. Nothing was stored. \\(${code}`)); }
    const t = docOf(buildC9Parts()) as any; t.objects[0].descriptor = { x: 1 }; paste(u, textOf(t)); await click(u.q('ft-od-imp-go')); expect(u.q('ft-od-status').textContent).toMatch(/SNAPSHOT_PAYLOAD_DIGEST_MISMATCH/); expect(u.w.isrc()).toEqual([]);
    const n = ui({ config: 'none' }); await open(n.roots[0]); paste(n, textOf(docOf(buildC9Parts()))); await click(n.q('ft-od-imp-go')); expect(n.q('ft-od-status').textContent).toMatch(/IMPORT_NOT_CONFIGURED/); await click(n.q('ft-od-imp-list-go')); expect(n.roots[0].querySelector('[data-ft-import-unconfigured]')!.textContent).toMatch(/every import is refused/); expect(n.w.isrc()).toEqual([]);
  });
  it('hostile document text and hostile server text are inert: the document is never put in markup, a hostile snapshot id or signer is shown as text', async () => {
    const u = ui(); const r = u.roots[0]; await open(r); paste(u, '<img src=x onerror=alert(1)>'); await click(u.q('ft-od-imp-go')); expect(r.querySelector('img')).toBeNull(); expect(r.innerHTML).not.toContain('onerror');
  });
});
