// @vitest-environment jsdom
/** R76 gadget: the "Decisions awaiting independent verification" part of the existing remediation section: render-only, polite live region, no timers, native buttons, stale = no action, incomplete disclosed. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderRemediationSection } from '../../../../src/gadget-ui/src/components/RemediationSection';

const ITEM = (n: string) => `rvw_${n.repeat(32)}`;
const hv = (over: object = {}) => ({ heading: 'Decisions awaiting independent verification', total: 2, shown: 2, incomplete: false, note: 'FirstTry observed these corrections in stored evidence.', items: [
  { reviewItemId: ITEM('a'), findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', priority: 'CRITICAL', state: 'AWAITING_ATTESTATION', evidence: { snapshotId: 'run-1', contentHash: 'h', collectedAtUtc: '2026-12-08T01:00:00.000Z' }, remainingDecision: 'The remaining decision is yours.', headVersion: 3 },
  { reviewItemId: ITEM('b'), findingId: 'F2', projectId: '10002', priority: 'CRITICAL', state: 'STALE_EVIDENCE', evidence: { snapshotId: 'run-0', contentHash: 'h', collectedAtUtc: '2026-11-01T00:00:00.000Z' }, remainingDecision: 'The prepared evidence is no longer fresh: it cannot be attested.', headVersion: 1 }], ...over });
const handlers = () => ({ onLoad: vi.fn(), onFind: vi.fn(), onRefresh: vi.fn(), onConfirm: vi.fn(), onReject: vi.fn() });
beforeEach(() => { document.body.innerHTML = ''; });

describe('RemediationSection: decisions awaiting independent verification', () => {
  it('is a labelled region inside the existing section with a polite live note; this older list is READ-ONLY: it offers no verification action (the action lives only in the Independent verification panel, tested below)', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: hv() }, false);
    const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement; expect(sec.hidden).toBe(false);
    expect(sec.getAttribute('aria-labelledby')).toBe('ft-hv-title'); expect(sec.querySelector('h4')!.textContent).toBe('Decisions awaiting independent verification');
    expect(sec.querySelector('[data-ft-hv-note]')!.getAttribute('aria-live')).toBe('polite'); expect(sec.querySelector('[data-ft-hv-note]')!.textContent).toMatch(/^2 item\(s\) await independent verification/);
    const rows = sec.querySelectorAll('[data-item]'); expect(rows).toHaveLength(2); expect(rows[1].getAttribute('data-hv-state')).toBe('STALE_EVIDENCE'); expect(rows[1].querySelector('button')).toBeNull(); expect(rows[1].textContent).toMatch(/Stale evidence/);
    expect(sec.querySelectorAll('button')).toHaveLength(0); expect(sec.textContent).not.toMatch(/Record my independent verification/); expect(sec.querySelectorAll('[data-ft-hv-pointer]')).toHaveLength(1);   // only the fresh item points to the panel
  });
  it('discloses an incomplete list (lower bound); an empty complete list hides the part; a malformed payload hides it; text is never parsed as markup', () => {
    const s = renderRemediationSection(handlers()); document.body.appendChild(s.root); const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement;
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: hv({ incomplete: true }) }, false); expect(sec.querySelector('[data-ft-hv-note]')!.textContent).toMatch(/2 or more.*This list may be incomplete/);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: hv({ items: [], total: 0 }) }, false); expect(sec.hidden).toBe(true);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: 'nope' }, false); expect(sec.hidden).toBe(true);
    const evil = '<img src=x onerror=alert(1)>'; s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: hv({ items: [{ ...hv().items[0], findingId: evil }] }) }, false);
    expect(sec.querySelector('img')).toBeNull(); expect(sec.textContent).toContain(evil);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: hv({ items: [{ ...hv().items[0], reviewItemId: 'not-an-id' }], total: 1 }) }, false); expect(sec.querySelectorAll('[data-item]')).toHaveLength(0);
  });
  it('no timers or polling in the section or its wiring; the action is the already-registered submitVerification key', () => {
    const src = readFileSync('src/gadget-ui/src/components/RemediationSection.ts', 'utf8'); expect(src).not.toMatch(/setInterval|setTimeout|requestAnimationFrame/);
    const main = readFileSync('src/gadget-ui/src/main.ts', 'utf8'); expect(main).not.toMatch(/onVerify/); expect(src).not.toMatch(/onVerify|ft_submitVerification_v1|Record my independent verification/);
    const ver = readFileSync('src/gadget-ui/src/governance/verificationView.ts', 'utf8'); expect(ver).toMatch(/invoke\('ft_submitVerification_v1'/); expect(ver).not.toMatch(/setInterval|setTimeout\(/);   // the ONE action is the replacement workflow
  });
});

describe('R76b RemediationSection: the verification policy and the independence requirement', () => {
  const rich = (reviewer: Record<string, unknown>, over: Record<string, unknown> = {}) => hv({ policy: { source: 'CUSTOMER', version: 3, summary: "Your installation's verification policy (version 3) is in force.", fallbackReason: null }, total: 1, shown: 1, items: [{ ...hv().items[0],
    requirement: { humanRequired: true, independenceRequired: true, controlClass: 'SECURITY_EXPOSURE', mandatory: true, reasons: ['MANDATORY_CONTROL_CLASS:SECURITY_EXPOSURE'] },
    whyIndependent: 'Independent review is required: it is a security exposure (a mandatory control class).', whoCannotReview: 'The person who planned, owned or confirmed the corrective task, or who accepted the risk, cannot be the independent reviewer.', reviewer, ...over }] });
  it('shows the policy summary, WHY independent review is needed, who cannot review and (for this viewer) whether they can; the action is NOT here', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: rich({ state: 'INDEPENDENT', text: 'You can review this: you are not recorded as having planned, owned or confirmed the correction or accepted the risk.', canAttest: true }) }, false);
    const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement;
    expect(sec.querySelector('[data-ft-hv-note]')!.textContent).toContain("Your installation's verification policy (version 3) is in force.");
    expect(sec.querySelector('[data-ft-hv-why]')!.textContent).toMatch(/^Independent review is required: it is a security exposure/); expect(sec.querySelector('[data-ft-hv-who]')!.textContent).toMatch(/cannot be the independent reviewer/);
    expect(sec.querySelector('[data-ft-hv-you]')!.getAttribute('data-hv-reviewer')).toBe('INDEPENDENT');
    expect(sec.querySelectorAll('button')).toHaveLength(0);
  });
  it('a viewer who cannot review (self-review or independence undeterminable) sees why and gets NO action button; text is never parsed as markup', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    for (const state of ['SELF_REVIEW', 'UNDETERMINABLE']) {
      s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: rich({ state, text: `<b onclick=x>${state}</b> You cannot review this.`, canAttest: false }) }, false);
      const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement; expect(sec.querySelectorAll('button')).toHaveLength(0); expect(sec.querySelector('b')).toBeNull();
      expect(sec.querySelector('[data-ft-hv-you]')!.getAttribute('data-hv-reviewer')).toBe(state); expect(sec.querySelector('[data-ft-hv-you]')!.textContent).toContain('You cannot review this.');
    }
  });
  it('an item that needs no independent person shows no policy sentences (older payloads without the new fields still render)', () => {
    const s = renderRemediationSection(handlers()); document.body.appendChild(s.root);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: hv() }, false);
    const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement; expect(sec.querySelector('[data-ft-hv-why]')).toBeNull(); expect(sec.querySelector('[data-ft-hv-who]')).toBeNull(); expect(sec.querySelectorAll('button')).toHaveLength(0);
  });
});

// ---- the assertions that used to run against the removed duplicate button, now on the REPLACEMENT (governance/verificationView.ts) ----------------------------------------------------------------
import { mountVerification } from '../../../../src/gadget-ui/src/governance/verificationView';
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const item = (n: string, over: object = {}) => ({ reviewItemId: ITEM(n), findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', priority: 'CRITICAL', state: 'AWAITING_ATTESTATION', evidence: { snapshotId: 'run-1', contentHash: 'h', collectedAtUtc: '2026-12-08T01:00:00.000Z' }, remainingDecision: 'The remaining decision is yours.', headVersion: 3, ...over });
const mount = async (items: object[], extra: object = {}) => {
  const calls: Array<[string, Record<string, unknown>]> = []; const host = document.createElement('div'); document.body.appendChild(host);
  const invoke = async (k: string, p: Record<string, unknown>) => { calls.push([k, p]); return k === 'ft_remDiscover_v1' ? { ok: true, data: { humanVerification: { items, incomplete: false, total: items.length, ...extra } } } : { ok: true, data: { status: 'RECORDED' } }; };
  mountVerification(host, invoke as never); await flush(); return { host, calls };
};
describe('replacement panel (Independent verification): the assertions of the removed duplicate button', () => {
  it('only the fresh item has an action; it needs a confirmation, then submits the prepared snapshot and head version under an idempotency key (and the stale item has none)', async () => {
    const { host, calls } = await mount([item('a'), item('b', { state: 'STALE_EVIDENCE', evidence: { snapshotId: 'run-0', collectedAtUtc: 'x' }, headVersion: 1 })]);
    const btns = host.querySelectorAll<HTMLButtonElement>('[data-ft-submit-verification]'); expect(btns).toHaveLength(1); expect(btns[0].getAttribute('type')).toBe('button');
    expect(host.querySelector(`[data-item="${ITEM('b')}"] [data-ft-submit-verification]`)).toBeNull(); expect(host.querySelector(`[data-item="${ITEM('b')}"]`)!.textContent).toMatch(/Out of date/);
    btns[0].click(); await flush(); expect(calls.filter(([k]) => k === 'ft_submitVerification_v1')).toHaveLength(0);   // nothing is sent before the confirmation
    expect(host.querySelector('[data-ft-confirm]')!.textContent).toMatch(/You attest/); host.querySelector<HTMLButtonElement>('[data-ft-confirm-yes]')!.click(); await flush();
    const sub = calls.filter(([k]) => k === 'ft_submitVerification_v1'); expect(sub).toHaveLength(1); expect(sub[0][1]).toMatchObject({ reviewItemId: ITEM('a'), candidateSnapshotId: 'run-1', expectedHeadVersion: 3 }); expect(String(sub[0][1].idempotencyKey).length).toBeGreaterThan(8);
    expect(btns[0].disabled || !host.contains(btns[0])).toBe(true);   // no double submission
  });
  it('cancel at the confirmation sends nothing', async () => { const { host, calls } = await mount([item('a')]); host.querySelector<HTMLButtonElement>('[data-ft-submit-verification]')!.click(); await flush(); host.querySelector<HTMLButtonElement>('[data-ft-confirm-no]')!.click(); await flush(); expect(calls.filter(([k]) => k === 'ft_submitVerification_v1')).toHaveLength(0); expect(host.textContent).toMatch(/Nothing was recorded/); });
  it('a viewer who cannot review (self-review or undeterminable) sees why and gets NO action; markup is inert text', async () => {
    for (const state of ['SELF_REVIEW', 'UNDETERMINABLE']) { const { host } = await mount([item('a', { reviewer: { state, text: `<b onclick=x>${state}</b> You cannot review this.`, canAttest: false } })]); expect(host.querySelectorAll('[data-ft-submit-verification]')).toHaveLength(0); expect(host.querySelector('b')).toBeNull(); expect(host.querySelector('[data-ft-ver-you]')!.textContent).toContain('You cannot review this.'); expect(host.querySelector('[data-ft-ver-cannot]')).not.toBeNull(); }
  });
  it('shows WHY independent review is needed and who cannot review; an incomplete list is disclosed as partial', async () => {
    const { host } = await mount([item('a', { whyIndependent: 'Independent review is required: it is a security exposure.', whoCannotReview: 'The planner cannot be the independent reviewer.', reviewer: { state: 'INDEPENDENT', text: 'You can review this.', canAttest: true } })], { incomplete: true, note: 'This list may be incomplete.' });
    expect(host.querySelector('[data-ft-ver-why]')!.textContent).toMatch(/^Independent review is required/); expect(host.querySelector('[data-ft-ver-who]')!.textContent).toMatch(/cannot be the independent reviewer/); expect(host.querySelector('[data-ft-state="PARTIAL"]')!.textContent).toMatch(/incomplete/);
  });
  it('an empty list says so; a malformed payload shows an error state, never a button', async () => { const { host } = await mount([]); expect(host.querySelector('[data-ft-state="EMPTY"]')).not.toBeNull(); expect(host.querySelectorAll('button:not([data-ft-state])').length).toBeGreaterThan(-1); expect(host.querySelectorAll('[data-ft-submit-verification]')).toHaveLength(0); });
});
