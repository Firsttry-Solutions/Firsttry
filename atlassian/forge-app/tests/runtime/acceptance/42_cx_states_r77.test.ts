// @vitest-environment jsdom
/** R77 CX (lane D): explicit evidence states, accessibility attributes, no overclaim wording, and docs/manifest parity for the scheduled-function statements. Render-only components; synthetic input. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderReview } from '../../../src/gadget-ui/src/components/ReviewPanel';
import { STATE_WORDS, stateWords, integrityMeaning, DELETION_LIMIT, renderStateLegend, renderUnavailable } from '../../../src/gadget-ui/src/components/stateExplain';

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
/** Words that would claim more than the evidence supports. "not tamper-evident" (a negation) is the only allowed use of that phrase. */
const OVERCLAIM = /(?<!not )(?<!is not )tamper[- ]?(evident|proof)|complete(ly)? (data )?(deletion|erasure|delet)|fully (deleted|erased)|\bcompliant\b|\bcertified\b|guarantee/i;
const view = (rows: Array<{ state: string; label: string; detail: string }>) => ({ id: 'access', title: 'Effective access', statement: 'Read with the permissions the app holds.', sections: [{ heading: 'Admins', rows }, { heading: 'Empty section', rows: [] }] });

describe('state vocabulary', () => {
  it('every state has text, a symbol and a meaning; symbols are distinct so status is never colour only', () => {
    const syms = Object.values(STATE_WORDS).map((w) => w.symbol); expect(new Set(syms).size).toBe(syms.length);
    for (const [k, w] of Object.entries(STATE_WORDS)) { expect(w.text.length).toBeGreaterThan(2); expect(w.meaning.length).toBeGreaterThan(20); expect(w.meaning).not.toMatch(OVERCLAIM); expect(k).toMatch(/^[A-Z_]+$/); }
    for (const k of ['OBSERVED', 'ATTENTION', 'UNKNOWN', 'NOT_AVAILABLE', 'PARTIAL', 'NOT_PERMITTED']) expect(STATE_WORDS[k]).toBeDefined();
  });
  it('an unknown, malformed or prototype-key state fails closed to UNKNOWN, never to a better state', () => {
    for (const bad of ['GREEN', '', undefined, null, 7, '__proto__', 'constructor', 'toString']) expect(stateWords(bad).key).toBe('UNKNOWN');
  });
  it('integrity and deletion sentences never claim tamper evidence for an unpinned digest or complete deletion', () => {
    expect(integrityMeaning(false)).toMatch(/not tamper-evident/); expect(integrityMeaning(false)).toMatch(/not anchored/);
    expect(integrityMeaning(true)).not.toMatch(OVERCLAIM); expect(integrityMeaning(true)).toMatch(/does not show who changed it/);
    expect(DELETION_LIMIT).not.toMatch(OVERCLAIM); expect(DELETION_LIMIT).toMatch(/does not cover copies you already downloaded/);
  });
});

describe('review panel states and accessibility', () => {
  const rows = [
    { state: 'OBSERVED', label: 'a', detail: 'd' }, { state: 'PARTIAL', label: 'b', detail: 'd' }, { state: 'NOT_PERMITTED', label: 'c', detail: 'd' }, { state: 'UNKNOWN', label: 'e', detail: 'd' }, { state: 'NOT_AVAILABLE', label: 'f', detail: 'd' },
  ];
  it('each row leads with a state word and symbol; the legend lists exactly the states present; names and keyboard focus are exposed', () => {
    const n = renderReview(view(rows))!; document.body.appendChild(n);
    const lead = [...n.querySelectorAll('li > strong')].map((s) => s.textContent);
    expect(lead).toEqual(['✓ Available: a', '◐ Partial: b', '⊘ Not permitted: c', '? Unverified: e', '– Not collected: f']);
    const dts = [...n.querySelectorAll('details[data-ft-legend] dt')].map((d) => d.textContent); expect(dts.length).toBe(5); expect(dts).toContain('⊘ Not permitted');
    expect(n.querySelector('details > summary')!.textContent).toBe('What these states mean');
    expect(n.getAttribute('aria-labelledby')).toBe(n.querySelector('h3')!.id); expect(n.getAttribute('tabindex')).toBe('-1'); n.focus(); expect(document.activeElement).toBe(n);
    const ul = n.querySelector('ul')!; expect(ul.getAttribute('aria-labelledby')).toBe(n.querySelector('h4')!.id);
    expect(n.textContent).not.toMatch(OVERCLAIM);
  });
  it('an empty section says it is not a statement that none exist; an unknown state or malformed view renders nothing instead of something invented', () => {
    const n = renderReview(view(rows))!; expect(n.textContent).toMatch(/None observed\. This is not a statement that none exist/);
    expect(renderReview(view([{ state: 'GREEN', label: 'x', detail: 'y' }]))).toBeNull(); expect(renderReview(view([{ state: '__proto__', label: 'x', detail: 'y' }]))).toBeNull(); expect(renderReview({})).toBeNull();
  });
  it('server text is rendered as text, never as markup', () => {
    const n = renderReview(view([{ state: 'OBSERVED', label: '<img src=x onerror=alert(1)>', detail: '<b>d</b>' }]))!; expect(n.querySelector('img')).toBeNull(); expect(n.querySelector('li b')).toBeNull();
  });
  it('legend is omitted when there are no rows', () => { expect(renderStateLegend([])).toBeNull(); });
});

describe('explicit unavailable panel', () => {
  it('names UNKNOWN or NOT_PERMITTED, the reason and the next step, in a polite status region, focusable; never colour only', () => {
    for (const st of ['UNKNOWN', 'NOT_PERMITTED'] as const) {
      const p = renderUnavailable('Review', st, 'The review could not be shown.', 'Show the review again.'); document.body.appendChild(p);
      expect(p.getAttribute('data-ft-unavailable')).toBe(st); expect(p.getAttribute('aria-labelledby')).toBe(p.querySelector('h3')!.id);
      const live = p.querySelector('[role="status"]')!; expect(live.getAttribute('aria-live')).toBe('polite');
      expect(live.textContent).toContain(`${STATE_WORDS[st].symbol} ${STATE_WORDS[st].text}: The review could not be shown.`); expect(live.textContent).toContain('Next step: Show the review again.');
      p.focus(); expect(document.activeElement).toBe(p); expect(p.textContent).not.toMatch(OVERCLAIM);
    }
  });
  it('main.ts shows it instead of leaving the review area empty', () => {
    const m = read('src/gadget-ui/src/main.ts'); expect(m).toMatch(/if \(nodes\.length === 0\) nodes\.push\(renderUnavailable\('Review'/);
  });
});

describe('docs and manifest parity (D4)', () => {
  const triggers = [...read('manifest.yml').matchAll(/^\s{4}- key: (ft-[a-z-]+)\n\s+function: [a-z-]+\n\s+interval: (\w+)/gm)].map((m) => `${m[1]}:${m[2]}`);
  it('the manifest declares exactly the one hourly pump trigger the docs describe', () => { expect(triggers).toEqual(['ft-collection-pump:hour']); });
  it('LIMITATIONS, README and SECURITY do not describe a daily drift function or a weekly trigger as declared, and do describe the pump', () => {
    for (const f of ['docs/LIMITATIONS.md', 'README.md', 'SECURITY.md']) {
      const t = read(f); expect(t, f).not.toMatch(/FT_DRIFT_COLLECTION_NOT_IMPLEMENTED/); expect(t, f).not.toMatch(/Two scheduled triggers are declared/); expect(t, f).not.toMatch(/the daily drift function records/i);
      expect(t, f).toMatch(/ft-collection-pump/);
      // a line that mentions tamper evidence, certification, compliance or guarantees may only do so to deny or disclaim it
      for (const line of t.split('\n').filter((l) => !l.startsWith('#'))) if (/tamper[- ]?evident|\bcertif|\bcompliant\b|guarantee/i.test(line)) expect(line, `${f}: ${line.slice(0, 80)}`).toMatch(/\b(not|no|never|disclaimer|earlier version)\b|does not|holds non/i);
    }
  });
});
