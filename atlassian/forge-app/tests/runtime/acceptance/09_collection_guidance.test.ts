// @vitest-environment jsdom
/** R68 objective 4000 (UX-001): the guidance reaches the REAL resolver output (start, job status, collection status) and the admin UI panel renders it accessibly and renders nothing invented. */
import { describe, it, expect, vi } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { renderCollectionGuidance } from '../../../src/gadget-ui/src/components/CollectionGuidancePanel';
import { buildJobGuidance } from '../../../src/domain/enterprise/collection/jobGuidance';

describe('guidance in the resolver output', () => {
  it('start, job status and collection status carry the same server-built guidance; a COMMITTED job makes no completeness claim', async () => {
    const a = makeAcceptance();
    const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0901', collectionKind: 'SHALLOW' });
    expect(r.data.job.guidance).toMatchObject({ code: expect.stringMatching(/^(COMMITTED|PARTIAL_COMMITTED)$/), nextEligibleAtMs: null });
    const s = await a.call('ft_getCollectionJobStatus_v1', { jobId: r.data.job.jobId });
    expect(s.data.guidance).toEqual(r.data.job.guidance);
    expect(JSON.stringify(s.data.guidance)).not.toMatch(/complete(ly)? (assessed|secure)|all data|guarantee/i);
    const c = await a.call('ft_getCollectionStatus_v1', {});
    expect(c.ok).toBe(true); expect(Array.isArray(c.data.activeJobs)).toBe(true);
    for (const j of c.data.activeJobs) expect(j.guidance).toMatchObject({ code: expect.any(String), title: expect.any(String), nextStep: expect.any(String) });
  });
});

describe('guidance panel (render only, accessible)', () => {
  const g = buildJobGuidance({ state: 'WAITING_QUOTA', terminal: false, terminalReason: null, resumeAfterMs: 2_000_000, deadlineAtMs: 9_000_000 }, 1_000_000);
  it('renders a labelled region with a polite live status, heading, words plus a symbol, a time element and a native keyboard-reachable button; text is never markup', () => {
    const onRefresh = vi.fn();
    const n = renderCollectionGuidance({ ...g, detail: '<img src=x onerror=alert(1)> ' + g.detail }, { onRefresh })!;
    document.body.appendChild(n);
    expect(n.tagName).toBe('SECTION'); expect(n.getAttribute('aria-labelledby')).toBe('ft-cg-title');
    expect(n.querySelector('h3#ft-cg-title')!.textContent).toContain('Waiting for Jira API capacity');
    const live = n.querySelector('[role="status"][aria-live="polite"]')!; expect(live.textContent).toContain('Next step:');
    expect(n.querySelector('img')).toBeNull();
    expect(n.querySelector('time')!.getAttribute('datetime')).toBe(new Date(2_000_000).toISOString());
    expect(n.querySelector('h3 [aria-hidden="true"]')!.textContent).toMatch(/\S/);
    const b = n.querySelector('button')!; expect(b.getAttribute('type')).toBe('button'); expect(b.tabIndex).toBe(0);
    b.click(); expect(onRefresh).toHaveBeenCalledTimes(1);
  });
  it('malformed or absent guidance renders nothing; no refresh handler means no button; no eligible time means no time element', () => {
    for (const bad of [null, undefined, {}, { code: 1, title: 'x', detail: 'x', nextStep: 'x', nextEligibleAtMs: null }, { code: 'A', title: 'x', detail: 'x', nextStep: 'x', nextEligibleAtMs: 1.5 }]) expect(renderCollectionGuidance(bad)).toBeNull();
    const n = renderCollectionGuidance(buildJobGuidance({ state: 'RUNNING', terminal: false, terminalReason: null, resumeAfterMs: null, deadlineAtMs: 9_000_000 }, 1_000_000))!;
    expect(n.querySelector('button')).toBeNull(); expect(n.querySelector('time')).toBeNull();
  });
});
