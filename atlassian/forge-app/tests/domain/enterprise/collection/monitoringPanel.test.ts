// @vitest-environment jsdom
/** R76 monitoring switches panel: render-only, accessible, calls the handler with exactly the changed switch; a malformed value renders nothing; text is never markup. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderMonitoringSwitches } from '../../../../src/gadget-ui/src/components/MonitoringSwitchesPanel';
import { monitoringView, ESSENTIAL_STEP_NAMES } from '../../../../src/infra/enterprise/pumpStatus';
import { DEFAULT_FLAGS } from '../../../../src/domain/enterprise/collection/controlFlags';

const rec = (steps: any = {}) => ({ v: 1 as const, updatedAtUtc: '2026-12-08T10:00:00.000Z', deferred: [], steps });
const failing = { code: 'RATE_LIMITED', count: 3, firstFailedAtUtc: 'a', lastFailedAtUtc: 'b', lastSuccessAtUtc: '2026-12-07T10:00:00.000Z', cursor: null };
describe('monitoring switches panel', () => {
  it('renders the server view: a labelled checkbox per switch (master + features) with descriptions; a toggle reports exactly that change; failures are in words', () => {
    const view = monitoringView({ ...DEFAULT_FLAGS, scheduleEnabled: true, features: { exceptionEvaluation: true, remediationVerification: false, briefingGeneration: true, reevaluation: true, campaignRecurrence: true } }, rec({ 'H.reconcileRemediationHistory': failing }));
    const got: any[] = []; const r = renderMonitoringSwitches(view, { onChange: (p) => got.push(p) })!; document.body.appendChild(r.root);
    const boxes = [...r.root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]; expect(boxes).toHaveLength(6);
    for (const b of boxes) { expect(r.root.querySelector(`label[for="${b.id}"]`)?.textContent).toBeTruthy(); expect(document.getElementById(b.getAttribute('aria-describedby')!)?.textContent).toBeTruthy(); }
    expect(boxes.find((b) => b.id === 'ft-mon-remediationVerification')!.checked).toBe(false); expect(boxes.find((b) => b.id === 'ft-mon-master')!.checked).toBe(true);
    const rv = boxes.find((b) => b.id === 'ft-mon-remediationVerification')!; rv.checked = true; rv.dispatchEvent(new Event('change')); expect(got).toEqual([{ features: { remediationVerification: true } }]);
    const m = boxes.find((b) => b.id === 'ft-mon-master')!; m.checked = false; m.dispatchEvent(new Event('change')); expect(got[1]).toEqual({ scheduleEnabled: false });
    expect(r.root.querySelector('[data-ft-mon-steps]')!.textContent).toMatch(/H\.reconcileRemediationHistory \(essential\): failed 3 time\(s\) in a row, code RATE_LIMITED; last success 2026-12-07/);
    expect(r.status.getAttribute('aria-live')).toBe('polite'); expect(r.root.textContent).toMatch(/cannot be switched off/);
  });
  it('no failures: says so; malformed or hostile data renders nothing or plain text', () => {
    const ok = renderMonitoringSwitches(monitoringView(DEFAULT_FLAGS, rec()), { onChange: () => undefined })!; expect(ok.root.textContent).toMatch(/no failures recorded/); expect(ok.root.textContent).toMatch(/OFF: FirstTry makes no scheduled Jira calls/);
    for (const bad of [null, undefined, {}, { masterEnabled: 'yes', features: [], steps: [] }]) expect(renderMonitoringSwitches(bad, { onChange: () => undefined })).toBeNull();
    const v: any = monitoringView(DEFAULT_FLAGS, rec()); v.masterDetail = '<img src=x onerror=alert(1)>'; v.features[0].key = 'bad key!'; const n = renderMonitoringSwitches(v, { onChange: () => undefined })!;
    expect(n.root.querySelector('img')).toBeNull(); expect(n.root.querySelectorAll('input')).toHaveLength(5);   // the hostile key is not rendered as a switch
  });
  it('the view marks essential steps from the registry list and the panel source holds no timer', () => {
    const v = monitoringView(DEFAULT_FLAGS, rec(Object.fromEntries([...ESSENTIAL_STEP_NAMES, 'E.evaluateExceptions'].map((n) => [n, failing]))));
    expect(v.steps.filter((s) => s.essential).map((s) => s.step).sort()).toEqual([...ESSENTIAL_STEP_NAMES].sort());
    expect(readFileSync('src/gadget-ui/src/components/MonitoringSwitchesPanel.ts', 'utf8')).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
  });
});
