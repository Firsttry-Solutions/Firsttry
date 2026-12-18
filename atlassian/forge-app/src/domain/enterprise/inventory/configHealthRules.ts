/**
 * Deterministic configuration health rules over the stored extended datasets (R77 WS2; XP05 health, XP06 duplicate and unused leads). PURE: no Jira call, no storage, no score, no rating.
 *
 * Rule contract (pinned by tests):
 *  - A rule evaluates ONLY when every dataset it needs is COMPLETE in the current capture. Otherwise it returns UNKNOWN (a needed dataset is not COMPLETE) or NOT_COMPARABLE (the rule needs the previous
 *    capture and it is missing or not COMPLETE); it never returns a clean result from data that was not read in full.
 *  - NO_FINDING_IN_READ_DATA is the only clean outcome and it names the datasets it rests on. It is never "healthy", "unused: none" or "no change".
 *  - Every rule result names the datasets it needed that were NOT read in full (`unread`, with the state and the reason), and the report names every dataset that is not COMPLETE (`unreadDatasets`),
 *    including the surfaces no collector reads (usage by projects, automation, apps, ...), so "not listed" never reads as "not used".
 *  - Findings are LEADS: a name repeated, a scheme with nothing attached in the counts that were read. Use is never established; no saving is computed.
 *  - Deterministic: fixed rule order, items ordered by id (code-unit order), at most MAX_ITEMS items per rule with the exact total, and `rulesHash` binds the content.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import { EXTENDED_DATASET_PLAN, type CoverageState, type ExtendedDatasetId, type ExtendedEntry } from './extendedDatasets';
import type { ConfigComparison } from './extendedComparison';
import type { ReviewDisplay, ReviewRow } from './display';

export const MAX_ITEMS = 25;
export const MAX_RULE_INPUT_ITEMS = 5000;
export const DRIFT_ATTENTION_CHANGES = 20;
export const HEALTH_RULES_STATEMENT = 'Deterministic rules over the configuration datasets stored by FirstTry. A rule gives a result only from datasets that were read in full; otherwise it says UNKNOWN or NOT_COMPARABLE and names what was not read. A finding is a lead for review, never proof that an object is unused or redundant, and no saving or score is computed.';
/** Surfaces no collector reads: a finding or a clean result never covers them. */
export const NEVER_READ: ReadonlyArray<{ readonly dataset: string; readonly why: string }> = Object.freeze([
  { dataset: 'Use of workflows, schemes and screens by projects', why: 'project-to-scheme assignments are not stored with these datasets' },
  { dataset: 'Issue type to workflow mappings', why: 'only the number of mappings per workflow scheme is stored' },
  { dataset: 'Automation rules, filters, boards, dashboards and apps', why: 'not read' },
  { dataset: 'Issue data', why: 'not read: no field or workflow is ever measured by issue counts here' },
]);

export interface StoredCapture { readonly collectedAtUtc: string | null; readonly state: CoverageState; readonly reason: string | null; readonly items: readonly unknown[] }
export interface HealthRulesInput {
  readonly current: Readonly<Partial<Record<ExtendedDatasetId, StoredCapture | null>>>;
  /** Previous-vs-current comparison (CFG-CMP), or null when it was not computed. */
  readonly comparison: ConfigComparison | null;
}
export type RuleState = 'FINDING' | 'NO_FINDING_IN_READ_DATA' | 'UNKNOWN' | 'NOT_COMPARABLE';
export interface RuleItem { readonly id: string; readonly name: string }
export interface RuleResult {
  readonly ruleId: string; readonly xp: 'XP05' | 'XP06'; readonly title: string; readonly state: RuleState; readonly reason: string | null;
  readonly needs: readonly ExtendedDatasetId[]; readonly unread: ReadonlyArray<{ readonly dataset: ExtendedDatasetId; readonly state: CoverageState | 'MISSING'; readonly reason: string | null }>;
  readonly total: number | null; readonly items: readonly RuleItem[]; readonly omitted: number; readonly basis: string;
}
export interface HealthRulesReport {
  readonly schema: 'ft.config-health-rules@1'; readonly rules: readonly RuleResult[];
  readonly unreadDatasets: ReadonlyArray<{ readonly dataset: string; readonly state: string; readonly reason: string | null }>;
  readonly counts: { readonly findings: number; readonly unknown: number; readonly notComparable: number; readonly clean: number };
  readonly statement: string; readonly rulesHash: string;
}

const norm = (n: string): string => n.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const labelOf = (id: ExtendedDatasetId): string => EXTENDED_DATASET_PLAN.find((p) => p.id === id)?.label ?? id;
const stripControl = (v: string): string => { let out = ''; for (const ch of v) { const c = ch.charCodeAt(0); if (c > 0x1f && (c < 0x7f || c > 0x9f)) out += ch; } return out; };   // same set as [\u0000-\u001f\u007f-\u009f]
const entry = (raw: unknown): ExtendedEntry | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.i !== 'string' || !ID_RE.test(o.i) || typeof o.n !== 'string') return null;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
  return { i: o.i, n: stripControl(o.n).slice(0, 120), a: num(o.a), b: num(o.b), c: typeof o.c === 'string' ? o.c.slice(0, 60) : null };
};
const byId = (a: RuleItem, b: RuleItem): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

type Gate = { ok: true; rows: ExtendedEntry[] } | { ok: false; reason: string };
/** A dataset is usable only when COMPLETE, an array within the bound, and EVERY item is well formed (a malformed item means the read cannot be trusted as complete). */
function usable(c: StoredCapture | null | undefined): Gate {
  if (!c) return { ok: false, reason: 'NOT_COLLECTED' };
  if (c.state !== 'COMPLETE') return { ok: false, reason: c.state };
  if (!Array.isArray(c.items)) return { ok: false, reason: 'ITEMS_MALFORMED' };
  if (c.items.length > MAX_RULE_INPUT_ITEMS) return { ok: false, reason: 'SIDE_TOO_LARGE' };
  const rows: ExtendedEntry[] = []; const seen = new Set<string>();
  for (const raw of c.items) { const e = entry(raw); if (e === null || seen.has(e.i)) return { ok: false, reason: 'ITEMS_MALFORMED' }; seen.add(e.i); rows.push(e); }
  return { ok: true, rows };
}

interface RuleDef { readonly id: string; readonly xp: 'XP05' | 'XP06'; readonly title: string; readonly needs: readonly ExtendedDatasetId[]; readonly basis: string; readonly find: (g: Readonly<Partial<Record<ExtendedDatasetId, ExtendedEntry[]>>>) => { items: RuleItem[]; blocked?: string } }
const dupNames = (rows: readonly ExtendedEntry[]): RuleItem[] => {
  const m = new Map<string, ExtendedEntry[]>(); for (const r of rows) { const k = norm(r.n); if (k !== '') m.set(k, [...(m.get(k) ?? []), r]); }
  return [...m.values()].filter((v) => v.length > 1).flatMap((v) => v.map((r) => ({ id: r.i, name: r.n }))).sort(byId);
};
const DUP: ReadonlyArray<[ExtendedDatasetId, string]> = [['workflows', 'HR-DUP-WORKFLOW-NAME'], ['workflowSchemes', 'HR-DUP-WORKFLOW-SCHEME-NAME'], ['issueTypeSchemes', 'HR-DUP-ISSUETYPE-SCHEME-NAME'], ['screens', 'HR-DUP-SCREEN-NAME'], ['screenSchemes', 'HR-DUP-SCREEN-SCHEME-NAME'], ['notificationSchemes', 'HR-DUP-NOTIFICATION-SCHEME-NAME']];
const RULES: readonly RuleDef[] = Object.freeze([
  ...DUP.map(([ds, id]): RuleDef => ({ id, xp: 'XP06', title: `${labelOf(ds)} sharing a name (case and punctuation ignored)`, needs: [ds], basis: 'Same normalised name on two or more entries. A lead for a possible duplicate: the configuration behind the names is not compared, so redundancy is not established.', find: (g) => ({ items: dupNames(g[ds]!) }) })),
  { id: 'HR-SCREEN-SCHEME-NO-ISSUETYPE-SCREEN-SCHEME', xp: 'XP06', title: 'Screen schemes that no issue type screen scheme uses', needs: ['screenSchemes'], basis: 'The count of issue type screen schemes using the screen scheme, as reported by the platform, is 0. Use through other paths is not read, so this is a lead, not proof that the scheme is unused.', find: (g) => ({ items: g.screenSchemes!.filter((r) => r.b === 0).map((r) => ({ id: r.i, name: r.n })).sort(byId) }) },
  { id: 'HR-WORKFLOW-NO-TRANSITIONS', xp: 'XP05', title: 'Workflows with no transitions', needs: ['workflows'], basis: 'The stored transition count is 0 (transition counts only; rules and conditions are not stored).', find: (g) => ({ items: g.workflows!.filter((r) => r.b === 0).map((r) => ({ id: r.i, name: r.n })).sort(byId) }) },
  { id: 'HR-NOTIFICATION-SCHEME-NO-EVENTS', xp: 'XP05', title: 'Notification schemes with no configured events', needs: ['notificationSchemes'], basis: 'The stored event count is 0 (recipients are not stored).', find: (g) => ({ items: g.notificationSchemes!.filter((r) => r.a === 0).map((r) => ({ id: r.i, name: r.n })).sort(byId) }) },
  { id: 'HR-WORKFLOW-SCHEME-NO-MAPPINGS', xp: 'XP05', title: 'Workflow schemes with no issue type mappings', needs: ['workflowSchemes'], basis: 'The stored count of issue type mappings is 0, so only the default workflow applies (a lead to review, often intended).', find: (g) => ({ items: g.workflowSchemes!.filter((r) => r.a === 0).map((r) => ({ id: r.i, name: r.n })).sort(byId) }) },
  { id: 'HR-WORKFLOW-NOT-A-SCHEME-DEFAULT', xp: 'XP06', title: 'Workflows that are not the default workflow of any workflow scheme', needs: ['workflows', 'workflowSchemes'], basis: 'The workflow name is not the default workflow of any scheme read. It may still be mapped to issue types inside a scheme: only the NUMBER of mappings is stored, so when any scheme has mappings this rule cannot be answered and is UNKNOWN.',
    find: (g) => {
      if (g.workflowSchemes!.some((s) => s.a === null || s.a > 0)) return { items: [], blocked: 'ISSUE_TYPE_MAPPINGS_NOT_STORED' };
      const defaults = new Set(g.workflowSchemes!.map((s) => (s.c ?? '').toLowerCase()).filter((x) => x !== ''));
      return { items: g.workflows!.filter((w) => !defaults.has(w.n.toLowerCase())).map((r) => ({ id: r.i, name: r.n })).sort(byId) };
    } },
]);

const unreadOf = (needs: readonly ExtendedDatasetId[], cur: HealthRulesInput['current']) => needs.flatMap((d) => { const c = cur[d]; const g = usable(c); return g.ok === true ? [] : [{ dataset: d, state: (c ? c.state : 'MISSING') as CoverageState | 'MISSING', reason: g.reason }]; });

export function evaluateConfigHealthRules(input: HealthRulesInput): HealthRulesReport {
  const results: RuleResult[] = [];
  for (const r of RULES) {
    const unread = unreadOf(r.needs, input.current); const base = { ruleId: r.id, xp: r.xp, title: r.title, needs: r.needs, unread, basis: r.basis };
    if (unread.length > 0) { results.push({ ...base, state: 'UNKNOWN', reason: `NEEDED_DATASET_NOT_COMPLETE:${unread.map((u) => u.dataset).join(',')}`, total: null, items: [], omitted: 0 }); continue; }
    const rows: Partial<Record<ExtendedDatasetId, ExtendedEntry[]>> = {}; for (const d of r.needs) rows[d] = (usable(input.current[d]) as { ok: true; rows: ExtendedEntry[] }).rows;
    const f = r.find(rows);
    if (f.blocked) { results.push({ ...base, state: 'UNKNOWN', reason: f.blocked, total: null, items: [], omitted: 0 }); continue; }
    results.push({ ...base, state: f.items.length > 0 ? 'FINDING' : 'NO_FINDING_IN_READ_DATA', reason: null, total: f.items.length, items: f.items.slice(0, MAX_ITEMS), omitted: Math.max(0, f.items.length - MAX_ITEMS) });
  }
  // XP05 drift rule: needs the previous-vs-current comparison; a dataset that was not compared is NOT_COMPARABLE, never "no drift".
  const cmp = input.comparison;
  if (cmp === null) results.push({ ruleId: 'HR-CONFIG-DRIFT-VOLUME', xp: 'XP05', title: 'Configuration changes between the previous and the current capture', state: 'NOT_COMPARABLE', reason: 'COMPARISON_NOT_AVAILABLE', needs: [], unread: [], total: null, items: [], omitted: 0, basis: 'Counts added, removed and changed entries across the datasets that were compared.' });
  else {
    const compared = cmp.datasets.filter((d) => d.status === 'COMPARED'); const nc = cmp.datasets.filter((d) => d.status === 'NOT_COMPARABLE' && d.reason !== 'NOT_COMPARED_BY_DESIGN_WINDOWED_DATA');
    const changes = compared.reduce((n, d) => n + d.counts!.added + d.counts!.removed + d.counts!.changed, 0);
    const state: RuleState = compared.length === 0 ? 'NOT_COMPARABLE' : changes >= DRIFT_ATTENTION_CHANGES ? 'FINDING' : 'NO_FINDING_IN_READ_DATA';
    results.push({ ruleId: 'HR-CONFIG-DRIFT-VOLUME', xp: 'XP05', title: `Configuration changes between the previous and the current capture (attention from ${DRIFT_ATTENTION_CHANGES} changes)`, state, reason: compared.length === 0 ? 'NO_DATASET_COMPARED' : nc.length > 0 ? `PARTLY_COMPARED:${nc.length}_DATASET(S)_NOT_COMPARED` : null, needs: [], unread: nc.map((d) => ({ dataset: d.id, state: (d.after.state === 'COMPLETE' ? d.before.state : d.after.state) as CoverageState | 'MISSING', reason: d.reason })), total: compared.length === 0 ? null : changes, items: compared.filter((d) => d.counts!.added + d.counts!.removed + d.counts!.changed > 0).map((d) => ({ id: d.id, name: `${d.label}: ${d.counts!.added} added, ${d.counts!.removed} removed, ${d.counts!.changed} changed` })).sort(byId), omitted: 0, basis: 'Counts added, removed and changed entries across the datasets that were compared. A dataset that was not compared (listed under unread) says nothing about drift.' });
  }
  const unreadDatasets = [
    ...EXTENDED_DATASET_PLAN.map((p) => { const c = input.current[p.id]; const complete = c?.state === 'COMPLETE'; return complete ? null : { dataset: p.label, state: c ? c.state : 'NOT_COLLECTED', reason: c ? c.reason : 'NOT_COLLECTED' }; }).filter((x): x is { dataset: string; state: string; reason: string | null } => x !== null),
    ...NEVER_READ.map((n) => ({ dataset: n.dataset, state: 'NEVER_READ', reason: n.why })),
  ];
  const count = (s: RuleState) => results.filter((r) => r.state === s).length;
  const body = { schema: 'ft.config-health-rules@1' as const, rules: results, unreadDatasets, counts: { findings: count('FINDING'), unknown: count('UNKNOWN'), notComparable: count('NOT_COMPARABLE'), clean: count('NO_FINDING_IN_READ_DATA') }, statement: HEALTH_RULES_STATEMENT };
  return { ...body, rulesHash: sha256Hex(canonicalJson(body)) };
}

const row = (state: ReviewRow['state'], label: string, detail: string): ReviewRow => ({ state, label, detail });
export function healthRulesDisplay(r: HealthRulesReport): ReviewDisplay {
  return { id: 'confighealth', title: 'Configuration health rules (leads, not scores)', statement: r.statement, sections: [
    { heading: `Rules: ${r.counts.findings} with findings, ${r.counts.clean} with none in the data read, ${r.counts.unknown} unknown, ${r.counts.notComparable} not comparable`, rows: r.rules.map((x) => (x.state === 'FINDING'
      ? row('ATTENTION', `${x.title}: ${x.total}`, `${x.items.map((i) => i.name).join('; ')}${x.omitted > 0 ? `; ${x.omitted} more not shown` : ''}. ${x.basis}`)
      : x.state === 'NO_FINDING_IN_READ_DATA' ? row('OBSERVED', `${x.title}: none in the data read`, `Rests on ${x.needs.map(labelOf).join(', ') || 'the compared datasets'} read in full. This is not a statement about anything that was not read. ${x.basis}`)
      : row('UNKNOWN', `${x.title}: ${x.state === 'UNKNOWN' ? 'unknown' : 'not comparable'}`, `${x.reason ?? ''}${x.unread.length ? `. Not read in full: ${x.unread.map((u) => `${labelOf(u.dataset as ExtendedDatasetId)} (${u.state}${u.reason ? `: ${u.reason}` : ''})`).join('; ')}` : ''}. No statement is made.`))) },
    { heading: 'Not read, or not read in full (named, never counted as clean)', rows: r.unreadDatasets.map((u) => row('UNKNOWN', u.dataset, `${u.state}${u.reason ? `: ${u.reason}` : ''}`)) },
  ] };
}
