// @vitest-environment jsdom
/** R76 gadget: the "Decisions awaiting independent verification" part of the existing remediation section: render-only, polite live region, no timers, native buttons, stale = no action, incomplete disclosed. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderRemediationSection } from '../../../../src/gadget-ui/src/components/RemediationSection';

const ITEM = (n: string) => `rvw_${n.repeat(32)}`;
const hv = (over: object = {}) => ({ heading: 'Decisions awaiting independent verification', total: 2, shown: 2, incomplete: false, note: 'FirstTry observed these corrections in stored evidence.', items: [
  { reviewItemId: ITEM('a'), findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', priority: 'CRITICAL', state: 'AWAITING_ATTESTATION', evidence: { snapshotId: 'run-1', contentHash: 'h', collectedAtUtc: '2026-12-08T01:00:00.000Z' }, remainingDecision: 'The remaining decision is yours.', headVersion: 3 },
  { reviewItemId: ITEM('b'), findingId: 'F2', projectId: '10002', priority: 'CRITICAL', state: 'STALE_EVIDENCE', evidence: { snapshotId: 'run-0', contentHash: 'h', collectedAtUtc: '2026-11-01T00:00:00.000Z' }, remainingDecision: 'The prepared evidence is no longer fresh: it cannot be attested.', headVersion: 1 }], ...over });
const handlers = () => ({ onLoad: vi.fn(), onFind: vi.fn(), onRefresh: vi.fn(), onConfirm: vi.fn(), onReject: vi.fn(), onVerify: vi.fn() });
beforeEach(() => { document.body.innerHTML = ''; });

describe('RemediationSection: decisions awaiting independent verification', () => {
  it('is a labelled region inside the existing section with a polite live note; only the fresh item has an action, wired to the existing verification with the prepared snapshot and head version', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: hv() }, false);
    const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement; expect(sec.hidden).toBe(false);
    expect(sec.getAttribute('aria-labelledby')).toBe('ft-hv-title'); expect(sec.querySelector('h4')!.textContent).toBe('Decisions awaiting independent verification');
    expect(sec.querySelector('[data-ft-hv-note]')!.getAttribute('aria-live')).toBe('polite'); expect(sec.querySelector('[data-ft-hv-note]')!.textContent).toMatch(/^2 item\(s\) await independent verification/);
    const rows = sec.querySelectorAll('[data-item]'); expect(rows).toHaveLength(2); expect(rows[1].getAttribute('data-hv-state')).toBe('STALE_EVIDENCE'); expect(rows[1].querySelector('button')).toBeNull(); expect(rows[1].textContent).toMatch(/Stale evidence/);
    const btns = sec.querySelectorAll('button'); expect(btns).toHaveLength(1); expect(btns[0].getAttribute('type')).toBe('button');
    btns[0].click(); expect(h.onVerify).toHaveBeenCalledWith(ITEM('a'), 'run-1', 3); expect((btns[0] as HTMLButtonElement).disabled).toBe(true);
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
    const main = readFileSync('src/gadget-ui/src/main.ts', 'utf8'); expect(main).toMatch(/safeInvoke\('ft_submitVerification_v1'/);
  });
});

describe('R76b RemediationSection: the verification policy and the independence requirement', () => {
  const rich = (reviewer: Record<string, unknown>, over: Record<string, unknown> = {}) => hv({ policy: { source: 'CUSTOMER', version: 3, summary: "Your installation's verification policy (version 3) is in force.", fallbackReason: null }, total: 1, shown: 1, items: [{ ...hv().items[0],
    requirement: { humanRequired: true, independenceRequired: true, controlClass: 'SECURITY_EXPOSURE', mandatory: true, reasons: ['MANDATORY_CONTROL_CLASS:SECURITY_EXPOSURE'] },
    whyIndependent: 'Independent review is required: it is a security exposure (a mandatory control class).', whoCannotReview: 'The person who planned, owned or confirmed the corrective task, or who accepted the risk, cannot be the independent reviewer.', reviewer, ...over }] });
  it('shows the policy summary, WHY independent review is needed, who cannot review and (for this viewer) whether they can; the single action stays', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: rich({ state: 'INDEPENDENT', text: 'You can review this: you are not recorded as having planned, owned or confirmed the correction or accepted the risk.', canAttest: true }) }, false);
    const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement;
    expect(sec.querySelector('[data-ft-hv-note]')!.textContent).toContain("Your installation's verification policy (version 3) is in force.");
    expect(sec.querySelector('[data-ft-hv-why]')!.textContent).toMatch(/^Independent review is required: it is a security exposure/); expect(sec.querySelector('[data-ft-hv-who]')!.textContent).toMatch(/cannot be the independent reviewer/);
    expect(sec.querySelector('[data-ft-hv-you]')!.getAttribute('data-hv-reviewer')).toBe('INDEPENDENT');
    const btns = sec.querySelectorAll('button'); expect(btns).toHaveLength(1); btns[0].click(); expect(h.onVerify).toHaveBeenCalledWith(ITEM('a'), 'run-1', 3);
  });
  it('a viewer who cannot review (self-review or independence undeterminable) sees why and gets NO action button; text is never parsed as markup', () => {
    const h = handlers(); const s = renderRemediationSection(h); document.body.appendChild(s.root);
    for (const state of ['SELF_REVIEW', 'UNDETERMINABLE']) {
      s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: rich({ state, text: `<b onclick=x>${state}</b> You cannot review this.`, canAttest: false }) }, false);
      const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement; expect(sec.querySelectorAll('button')).toHaveLength(0); expect(sec.querySelector('b')).toBeNull();
      expect(sec.querySelector('[data-ft-hv-you]')!.getAttribute('data-hv-reviewer')).toBe(state); expect(sec.querySelector('[data-ft-hv-you]')!.textContent).toContain('You cannot review this.');
    }
    expect(h.onVerify).not.toHaveBeenCalled();
  });
  it('an item that needs no independent person shows no policy sentences (older payloads without the new fields still render)', () => {
    const s = renderRemediationSection(handlers()); document.body.appendChild(s.root);
    s.showList({ rows: [], nextCursor: null, total: 0, humanVerification: hv() }, false);
    const sec = s.root.querySelector('[data-ft-human-verification]') as HTMLElement; expect(sec.querySelector('[data-ft-hv-why]')).toBeNull(); expect(sec.querySelector('[data-ft-hv-who]')).toBeNull(); expect(sec.querySelectorAll('button')).toHaveLength(1);
  });
});
