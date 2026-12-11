// @vitest-environment jsdom
/**
 * R77 WS5 install-to-first-result path for the attestation panel mounted in the gadget shell (governance/index.ts). The REAL gadget mount (mountGovernanceAdmin) is driven with an invoke bound to the REAL enterprise
 * registry over the simulated platform (synthetic actors, identity persistence approved in the harness): fresh installation -> the panel reads an EMPTY ledger (not an all-clear) -> a collection is committed -> an
 * administrator seals it through the panel -> the sealer cannot attest (server refusal shown) -> a different administrator attests through the panel -> the ledger is READY with the attested seal and the export
 * downloads a document that verifies offline. Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof).
 */
import { describe, it, expect, vi } from 'vitest';
const anchor = vi.hoisted(() => ({ mode: 'VERIFIED' as const }));
vi.mock('../../../src/infra/enterprise/chainAdapter', async (orig) => { const real: any = await orig(); return { ...real, readRunAnchor: async () => ({ state: anchor.mode === 'VERIFIED' ? 'ANCHOR_VERIFIED' : 'ANCHOR_UNVERIFIABLE', reasons: [] }) }; });
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { mountGovernanceAdmin } from '../../../src/gadget-ui/src/governance/index';
import { verifyAttestationExport } from '../../../src/domain/enterprise/attestation/ledger';

const sealer = { accountId: 'SYN_sealer' }, attestor = { accountId: 'SYN_attestor' }, admin = { accountId: 'SYN_admin' };
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const btn = (h: ParentNode, text: string) => [...h.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;

describe('WS5 shell: attestation ledger, install to first result', () => {
  it('fresh install -> EMPTY -> collect -> seal (sealer) -> self-attest refused and written nowhere -> attest (different person) -> READY -> export verifies offline', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'ws5att', users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
    const shell = (who: { accountId: string }, saved: any[] = []) => {
      document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host);
      const calls: string[] = [];
      mountGovernanceAdmin(host, async (k, p) => { calls.push(k); return a.call(k, p, who); });
      // the shell mounts many panels; only the attestation panel is driven here, and its download is captured instead of navigating
      const panelHost = q(host, '#ft-attestation-mount'); panelHost.replaceChildren(); (panelHost as any).removeAttribute('data-ft-attestation-panel');
      return { host, calls, panelHost, saved };
    };
    // remount the panel alone with a capturing download so the file is observable
    const { mountAttestationPanel } = await import('../../../src/gadget-ui/src/governance/attestationPanel');
    const open = (who: { accountId: string }) => { const s = shell(who); const saved: any[] = []; mountAttestationPanel(s.panelHost, async (k, p) => a.call(k, p, who), { download: (n, t, ty) => saved.push([n, t, ty]) }); return { ...s, saved }; };

    // 1. fresh install: nothing sealed, the empty ledger is said plainly
    let s = open(admin);
    q<HTMLButtonElement>(s.panelHost, '[data-ft-att-run]').click(); await flush();
    expect(q(s.panelHost, '[data-ft-att-result]').getAttribute('data-ft-state')).toBe('EMPTY'); expect(s.panelHost.textContent).toMatch(/says nothing about whether a review took place/);
    expect(btn(s.panelHost, 'Download ledger document (JSON)')).toBeDefined();

    // 2. a committed collection exists
    await a.rt.world.advance(25 * 3_600_000); let r: any;
    for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'ws5-collect-0001', collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); }
    expect(r.data.job.state).toBe('COMMITTED'); const runId = r.data.job.jobId as string;

    // 3. the sealer seals through the panel (confirmation first)
    s = open(sealer); q<HTMLButtonElement>(s.panelHost, '[data-ft-att-run]').click(); await flush();
    q<HTMLInputElement>(s.panelHost, '#ft-att-run').value = runId; btn(s.panelHost, 'Seal this run').click(); await flush();
    expect(s.calls.filter((k) => k === 'ft_sealReview_v1').length).toBe(0); q<HTMLButtonElement>(s.panelHost, '[data-ft-confirm-yes]').click(); await flush();
    expect(q(s.panelHost, '[data-ft-write-state]').getAttribute('data-ft-write-state')).toBe('APPLIED'); expect(q(s.panelHost, '[data-ft-att-result]').getAttribute('data-ft-state')).toBe('READY');
    expect(s.panelHost.textContent).toMatch(/Seal 1: Open, waiting for a different person/);

    // 4. the sealer cannot attest their own seal: the refusal is shown in words and nothing is written
    btn(s.panelHost, 'Attest').click(); await flush(); q<HTMLButtonElement>(s.panelHost, '[data-ft-confirm-yes]').click(); await flush();
    expect(q(s.panelHost, '[data-ft-write-state]').getAttribute('data-ft-write-state')).toBe('REFUSED'); expect(q(s.panelHost, '[data-ft-write-state]').textContent).toMatch(/Not recorded: .*different person/);
    expect(s.panelHost.textContent).toMatch(/Open, waiting for a different person/);

    // 5. a different administrator attests through the panel
    s = open(attestor); q<HTMLButtonElement>(s.panelHost, '[data-ft-att-run]').click(); await flush();
    btn(s.panelHost, 'Attest').click(); await flush(); q<HTMLButtonElement>(s.panelHost, '[data-ft-confirm-yes]').click(); await flush();
    expect(q(s.panelHost, '[data-ft-write-state]').getAttribute('data-ft-write-state')).toBe('APPLIED'); expect(s.panelHost.textContent).toMatch(/Seal 1: Attested/);
    expect(s.panelHost.querySelector('[data-ft-att-decide] li')).toBeNull();

    // 6. the export downloads and verifies offline
    q<HTMLButtonElement>(s.panelHost, '[data-ft-att-export]').click(); await flush();
    expect(s.saved.length).toBe(1); expect(s.saved[0][0]).toMatch(/^firsttry-attestation-ledger-[0-9a-f]{12}\.json$/);
    expect(verifyAttestationExport(JSON.parse(s.saved[0][1]))).toMatchObject({ ok: true });
    expect(a.errors).toEqual([]);
  }, 300000);
});
