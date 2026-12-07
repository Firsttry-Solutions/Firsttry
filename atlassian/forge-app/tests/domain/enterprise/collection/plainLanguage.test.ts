/** First-run content review (R68, UX): every sentence a new administrator reads in the first-run guide, the preflight and the job guidance is checked for plain language (no internal terms, short sentences)
 * and accessibility basics (every step and check has a title and a state word; titles are unique; a blocked or required item always names a next step). Pure. */
import { describe, it, expect } from 'vitest';
import { buildPreflight, type PreflightInput } from '../../../../src/domain/enterprise/collection/preflight';
import { buildFirstRunGuide } from '../../../../src/domain/enterprise/collection/firstRun';
import { buildJobGuidance } from '../../../../src/domain/enterprise/collection/jobGuidance';
import { projectReviewDisplay, sharingDisplay } from '../../../../src/domain/enterprise/inventory/display';
import { summariseSharing } from '../../../../src/domain/enterprise/inventory/sharing';

const JARGON = /\b(kill switch|checkpoint(ed|s)?|datasets?|shards?|chunks?|payload|idempotent|hash-verified|committed|eligible|UNLICENSED|quota|resolver|manifest|format 5|asApp|asUser|enum)\b/i;
const MAX_WORDS = 32;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const sentences = (s: string) => s.split(/(?<=[.!?])\s+/).filter(Boolean);
function check(label: string, text: string) {
  expect(JARGON.test(text), `${label}: internal term in "${text}"`).toBe(false);
  for (const sn of sentences(text)) expect(words(sn), `${label}: sentence too long (${words(sn)} words): "${sn}"`).toBeLessThanOrEqual(MAX_WORDS);
}
const base: PreflightInput = { adminVerified: true, entitlement: 'LICENSED', collectionEnabled: true, scheduleEnabled: false, activeJobCount: 0, indicators: [], hasCommittedRun: false };
const variants: PreflightInput[] = [base, { ...base, adminVerified: false }, { ...base, adminVerified: null }, { ...base, collectionEnabled: false }, { ...base, entitlement: 'UNLICENSED' }, { ...base, entitlement: null }, { ...base, activeJobCount: 2 }, { ...base, indicators: ['WAITING_FOR_QUOTA'] }, { ...base, hasCommittedRun: true }];

describe('first-run content: plain language and accessibility', () => {
  it('preflight: every check has a title, a state word, plain sentences, and a required action always names a next step; titles are unique', () => {
    for (const v of variants) {
      const p = buildPreflight(v); check('preflight statement', p.statement);
      expect(new Set(p.checks.map((c) => c.title)).size).toBe(p.checks.length);
      for (const c of p.checks) {
        expect(['READY', 'ACTION_REQUIRED', 'UNKNOWN']).toContain(c.state); expect(c.title.length).toBeGreaterThan(3);
        check(`check ${c.id} title`, c.title); check(`check ${c.id} detail`, c.detail); if (c.nextStep) check(`check ${c.id} next`, c.nextStep);
        if (c.state === 'ACTION_REQUIRED') expect(c.nextStep, `${c.id} needs a next step`).toBeTruthy();
      }
    }
  });
  it('guide: every step has a title and state; a blocked step explains itself; the statement is plain', () => {
    for (const v of variants) for (const hasDeepRun of [false, true]) for (const snapshotCount of [0, 2]) {
      const g = buildFirstRunGuide({ preflight: buildPreflight(v), activeJobCount: v.activeJobCount, hasDeepRun, snapshotCount });
      check('guide statement', g.statement); expect(new Set(g.steps.map((s) => s.title)).size).toBe(g.steps.length);
      for (const s of g.steps) { expect(s.title.length).toBeGreaterThan(3); expect(s.state).toMatch(/^[A-Z]+$/); check(`step ${s.id} title`, s.title); check(`step ${s.id} detail`, s.detail); if (s.state === 'BLOCKED') expect(s.detail.length).toBeGreaterThan(20); }
    }
  });
  it('job guidance: every state gives a plain title, detail and next step', () => {
    const now = 1_000_000, ahead = now + 60_000;
    const cases: Array<[string, boolean, string | null, number | null]> = [['QUEUED', false, null, null], ['RUNNING', false, null, null], ['CHECKPOINTED', false, null, null], ['WAITING_QUOTA', false, null, ahead], ['RETRYING', false, null, ahead], ['PARTIAL', true, 'DEADLINE_EXCEEDED', null], ['COMMITTED', true, 'COMPLETE', null], ['COMMITTED', true, 'PARTIAL_COMMITTED', null], ['FAILED', true, 'INTEGRITY_FAILURE', null], ['FAILED', true, 'X', null], ['ABANDONED', true, 'EXPIRED', null]];
    for (const [state, terminal, terminalReason, resumeAfterMs] of cases) {
      const g = buildJobGuidance({ state, terminal, terminalReason, resumeAfterMs, deadlineAtMs: now + 1e9 }, now);
      check(`${state} title`, g.title); check(`${state} detail`, g.detail); check(`${state} next`, g.nextStep); expect(g.nextStep.length).toBeGreaterThan(10);
    }
    for (const g of [buildJobGuidance({ state: 'RUNNING', terminal: false, terminalReason: null, resumeAfterMs: null, deadlineAtMs: now - 1 }, now), buildJobGuidance({ state: 'NOPE', terminal: false, terminalReason: null, resumeAfterMs: null, deadlineAtMs: now }, now)]) { check('edge detail', g.detail); check('edge next', g.nextStep); }
  });
  it('new reviews: headings are unique and every row carries a state word and plain text (filters and dashboards, project review)', () => {
    const sec = summariseSharing('FILTER', [{ id: '1', name: 'A', scopes: ['ALL_USERS'], ownerActive: false }, { id: '2', name: 'a', scopes: ['PRIVATE'], ownerActive: null }], { complete: false, reason: 'PAGE_BUDGET', unreadable: 0, totalReported: 9 });
    const d = sharingDisplay({ filters: sec, dashboards: summariseSharing('DASHBOARD', [], { complete: true, reason: null, unreadable: 0, totalReported: 0 }) });
    const p = projectReviewDisplay({ status: 'OK', evidence: { runId: 'r', collectedAtUtc: 't' }, project: { key: 'ABC', name: 'Abc', style: 'classic', schemeName: 'S' }, browse: { anyone: false, anyLoggedIn: true, groups: [], roles: [], directUserGrants: 0 }, administer: { anyone: false, anyLoggedIn: false, groups: [{ name: 'g', via: 'direct' }], roles: ['Administrators'], directUserGrants: 1 }, findings: [] });
    for (const x of [d, p]) {
      check('statement', x.statement); const heads = x.sections.map((s) => s.heading); expect(new Set(heads).size).toBe(heads.length);
      for (const s of x.sections) for (const r of s.rows) { expect(['OBSERVED', 'ATTENTION', 'UNKNOWN', 'NOT_AVAILABLE']).toContain(r.state); check(`row ${r.label}`, `${r.label}. ${r.detail}`.replace(/\(\d+\)/g, '')); }
    }
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
describe('legacy governance panel wording (r64 M02, partial retirement)', () => {
  it('no customer-visible "Scoreboard" title remains and the panel states that it is not a compliance score', () => {
    const root = join(__dirname, '../../../../src/gadget-ui/src');
    const panel = readFileSync(join(root, 'components/EnterpriseGovernancePanel.ts'), 'utf8'), copy = readFileSync(join(root, 'customerCopy.ts'), 'utf8');
    expect(panel).not.toMatch(/textContent = '[^']*Scoreboard/); expect(copy).not.toMatch(/governanceScoreboardTitle: '[^']*Scoreboard/);
    expect(panel).toMatch(/It is not a compliance score and not a pass mark for any standard/);
  });
});

import { eclDisplayStatus } from '../../../../src/gadget-ui/src/components/EnterpriseGovernancePanel';
describe('governance panel status words (r64 M02): one plain word per distinct backend state', () => {
  it('maps each backend state to its own word, never PASS or FAIL, never collapsing partial, not ready or not assessed into met or not met; severity words pass through', () => {
    const cases: Array<[any, string]> = [[{ pass: true }, 'MET'], [{ pass: false }, 'NOT MET'], [{ pass: true, status: 'PASS' }, 'MET'], [{ pass: false, status: 'FAIL' }, 'NOT MET'], [{ pass: false, status: 'NOT_READY' }, 'NOT READY'],
      [{ pass: false, status: 'PARTIAL' }, 'PARTIAL'], [{ pass: false, status: 'NOT_EVALUATED' }, 'NOT ASSESSED'], [{ pass: false, status: 'NOT_APPLICABLE' }, 'NOT APPLICABLE'], [undefined, 'UNKNOWN'], [{ pass: true, status: 'HIGH' }, 'HIGH']];
    for (const [e, want] of cases) { const got = eclDisplayStatus(e); expect(got).toBe(want); expect(got).not.toMatch(/^(PASS|FAIL)$/); }
    expect(new Set(cases.slice(0, 9).map(([e]) => eclDisplayStatus(e))).size).toBeGreaterThanOrEqual(6);
  });
});

describe('older score view wording (r64 M02)', () => {
  it('the component table says MET, NOT MET or NOT ASSESSED, never PASS, FAIL or NOT EVALUATED', () => {
    const src = readFileSync(join(__dirname, '../../../../src/gadget-ui/src/l0_snapshot_mapper.ts'), 'utf8');
    expect(src).toMatch(/\\u2713 MET/); expect(src).toMatch(/\\u2717 NOT MET/); expect(src).toMatch(/\\u25CB NOT ASSESSED/);
    expect(src).not.toMatch(/textContent = [^;]*(" PASS"|" FAIL"|NOT EVALUATED)/); expect(src).not.toMatch(/Checks marked NOT EVALUATED/);
  });
});
