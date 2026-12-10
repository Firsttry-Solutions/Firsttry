/**
 * generateBriefing (pure given its ports and clock). Order is fixed: (1) the central decision for each source capability, BEFORE any reader; if none is allowed
 * nothing is read and no briefing exists; (2) only allowed sources are read, each failure is NOT_AVAILABLE; (3) every statement needs a record reference whose
 * (id, hash) pair the verifier confirms, else it is dropped and counted; (4) statements pass claimsGuard, else dropped and counted; (5) hash. No clock reads, no
 * randomness: identical inputs give identical bytes.
 */
import { severityOrderIndex } from '../severity';
import { canonicalJson, contentHashOf } from '../canonical';
import { PLATFORM_LIMITS } from '../platformLimits';
import type { Capability } from '../sharedContracts';
import { DELEGATED_CAPABILITY_ROLE } from '../sharedContracts';
import type { RoleSlot } from '../assurance/authorize';
import { findProhibitedClaims } from '../reporting/claimsGuard';
import { WHO_CANNOT_REVIEW } from '../verificationPolicy/text';
import { NOT_AVAILABLE_TEXT, type Availability } from '../reporting/readerPorts';
import { EXCEPTION_SPEC } from '../reporting/pagination';
import type { EvidenceSnapshotView } from '../reporting/readerPorts';
import type { PageKind } from '../reporting/pagination';
import type { Authorizer } from './authorizer';
import type { AutoActionRow, BriefingReaders, BriefingStore, LedgerItem } from './ports';
import { BRIEFING_SCHEMA, type Audience, type Briefing, type BriefingSection, type RecordRef, type SectionId, type Statement } from './types';
import { verifyBriefing } from './store';

export const SECTION_LIMIT = 25;
/** Evidence older than this is stated as not current. */
export const STALE_EVIDENCE_DAYS = 7;
/** Hard bound of one stored briefing (serialized canonical JSON). */
export const MAX_BRIEFING_BYTES = PLATFORM_LIMITS.kvsValueBytes;
const enc = new TextEncoder();
/** Deterministic truncation: while over budget, halve the largest section's statements and count them in `notShown`. Never silent. */
export function fitToBudget(sections: BriefingSection[], max: number = MAX_BRIEFING_BYTES): BriefingSection[] {
  const cur = sections.map(s => ({ ...s, notCovered: [...s.notCovered] }));
  const size = () => enc.encode(canonicalJson(cur)).length;
  while (size() > max) {
    let big = 0; cur.forEach((s, k) => { if (s.statements.length > cur[big].statements.length) big = k; });
    const s = cur[big]; if (s.statements.length === 0) break;
    const keep = Math.floor(s.statements.length / 2); const drop = s.statements.length - keep;
    cur[big] = { ...s, statements: s.statements.slice(0, keep), notShown: s.notShown + drop, notCovered: [...s.notCovered.filter(n => !n.startsWith('Size bound:')), `Size bound: ${drop} further item(s) were removed to keep the stored briefing within ${Math.round(max / 1024)} KiB; list them by record id with the paged export.`] };
  }
  return cur;
}
const DAY = 86_400_000;
export const SOURCE_CAPABILITY = { EVIDENCE: 'VIEW_EVIDENCE', GOVERNANCE: 'VIEW_CAMPAIGNS', AUDIT: 'VIEW_AUDIT_HISTORY' } as const satisfies Record<string, Capability>;
const TITLES: Record<SectionId, string> = {
  WHAT_CHANGED: 'What changed since the previous briefing', WHAT_MATTERS_NOW: 'What matters now', HANDLED_AUTOMATICALLY: 'What was handled automatically',
  UNRESOLVED: 'What remains unresolved', NEEDS_HUMAN_AUTHORITY: 'Decisions that need human authority', AWAITING_INDEPENDENT_VERIFICATION: 'Decisions awaiting independent verification',
};

export interface GenerateInput {
  readonly audience: { readonly kind: 'ADMIN' | 'ROLE_SLOT'; readonly roleSlot: RoleSlot | null };
  readonly authorize: Authorizer; readonly readers: BriefingReaders; readonly store: BriefingStore;
  readonly periodIndex: number; readonly nowUtc: string;
}
export type GenerateResult =
  | { status: 'GENERATED'; briefing: Briefing; created: 'CREATED' | 'EXISTS' }
  | { status: 'DENIED' }
  | { status: 'STORE_CONFLICT' };

type Src<T> = { state: 'DENIED' } | { state: 'NOT_AVAILABLE' } | { state: 'OK'; value: T };
const unwrap = <T>(a: Availability<T>): Src<T> => (a.available ? { state: 'OK', value: a.value } : { state: 'NOT_AVAILABLE' });
async function read<T>(allowed: boolean, f: () => Promise<Availability<T>>): Promise<Src<T>> {
  if (!allowed) return { state: 'DENIED' };
  try { return unwrap(await f()); } catch { return { state: 'NOT_AVAILABLE' }; }
}
const key = (a: GenerateInput['audience']): string => (a.kind === 'ADMIN' ? 'admin' : (a.roleSlot as string).toLowerCase());

export async function generateBriefing(i: GenerateInput): Promise<GenerateResult> {
  if (i.audience.kind === 'ROLE_SLOT' && !i.audience.roleSlot) return { status: 'DENIED' };
  const caps: Capability[] = [];
  for (const c of [SOURCE_CAPABILITY.EVIDENCE, SOURCE_CAPABILITY.GOVERNANCE, SOURCE_CAPABILITY.AUDIT]) {
    let d; try { d = await i.authorize(c); } catch { d = null; }
    if (d && d.allow === true && d.capability === c) caps.push(c);
  }
  if (caps.length === 0) return { status: 'DENIED' };   // nothing was read
  const audienceKey = key(i.audience);
  const audience: Audience = { kind: i.audience.kind, roleSlot: i.audience.kind === 'ADMIN' ? null : i.audience.roleSlot, capabilities: caps };
  const has = (c: Capability) => caps.includes(c);

  const id = `brf-${audienceKey}-i${String(i.periodIndex).padStart(6, '0')}`;
  const existing = await i.store.get(id);   // regeneration of a period is idempotent: the stored briefing is returned, never rewritten
  if (existing && verifyBriefing(existing) && existing.audienceKey === audienceKey) return { status: 'GENERATED', briefing: existing, created: 'EXISTS' };
  let prev = await i.store.latest(audienceKey);
  const prevNote: string[] = [];
  if (prev && !verifyBriefing(prev)) { prevNote.push('The previous stored briefing failed its hash check and was not used.'); prev = null; }
  const since = prev ? prev.generatedAtUtc : null;
  const nowMs = Date.parse(i.nowUtc);

  const r = i.readers;
  const snaps = await read(has('VIEW_EVIDENCE'), async () => { const s = await r.evidence.recentSnapshots(6); return { available: true as const, value: s }; });
  const camps = await read(has('VIEW_CAMPAIGNS'), () => r.campaigns.campaigns());
  const decs = await read(has('VIEW_CAMPAIGNS'), () => r.decisions.decisions());
  const excs = await read(has('VIEW_CAMPAIGNS'), () => r.decisions.exceptions());
  const rems = await read(has('VIEW_CAMPAIGNS'), () => r.decisions.remediation());
  const autos = await read(has('VIEW_AUDIT_HISTORY'), () => r.automatic.actions(since));
  const ledger = await read(has('VIEW_EVIDENCE') && !!r.ledger, () => r.ledger!.exceptions());
  const hver = await read(has('VIEW_CAMPAIGNS'), async () => (r.humanVerification ? r.humanVerification.needed() : { available: false as const, reason: 'READER_NOT_WIRED' as const }));

  const projectOk = async (projectId: string): Promise<boolean> => {
    if (i.audience.kind === 'ADMIN') return true;
    if (!r.projects) return false;
    try { return (await r.projects.visible(projectId)) === true; } catch { return false; }
  };
  const dropped = { unverified: 0, claims: 0, restricted: 0, capped: 0 };
  const mk = async (text: string, roleSlot: RoleSlot | null, evidence: RecordRef[], capability: Capability, projectId?: string): Promise<Statement | null> => {
    if (projectId !== undefined && !(await projectOk(projectId))) { dropped.restricted++; return null; }
    for (const e of evidence) { let ok = false; try { ok = (await r.verifier.verify(e)) === true; } catch { ok = false; } if (!ok) { dropped.unverified++; return null; } }
    if (findProhibitedClaims(text).length > 0) { dropped.claims++; return null; }
    const scope = { capability, projectId: projectId ?? null };
    return { id: contentHashOf({ text, roleSlot, evidence, scope }).slice(0, 16), text, roleSlot, evidence, scope };
  };

  type Raw = { rank: (string | number)[]; text: string; roleSlot: RoleSlot | null; ev: RecordRef[]; projectId?: string; page?: PageKind };
  type Item = Raw & { cap: Capability };
  const CE = SOURCE_CAPABILITY.EVIDENCE, CG = SOURCE_CAPABILITY.GOVERNANCE, CA = SOURCE_CAPABILITY.AUDIT;
  const cap = (c: Capability, xs: Raw[]): Item[] => xs.map(x => ({ ...x, cap: c }));
  const cmp = (a: Item, b: Item): number => { for (let k = 0; k < Math.max(a.rank.length, b.rank.length); k++) { const x = a.rank[k], y = b.rank[k]; if (x === y) continue; return x < y ? -1 : 1; } return a.text < b.text ? -1 : a.text > b.text ? 1 : 0; };
  const finish = async (id: SectionId, needs: Src<unknown>[], items: Item[], cover: string[]): Promise<BriefingSection> => {
    const notCovered = [...cover];
    const usable = needs.filter(n => n.state === 'OK').length;
    const base = { id, title: TITLES[id], notShown: 0, pagedExports: [] as PageKind[] };
    if (needs.every(n => n.state === 'DENIED')) return { ...base, status: 'NOT_INCLUDED_FOR_AUDIENCE', notAvailableText: null, statements: [], notCovered: ['This section is not part of the briefing for this audience.'] };
    needs.forEach(n => { if (n.state === 'NOT_AVAILABLE') notCovered.push('A source of this section is ' + NOT_AVAILABLE_TEXT + '.'); if (n.state === 'DENIED') notCovered.push('A source of this section is not part of the briefing for this audience.'); });
    if (usable === 0) return { ...base, status: 'NOT_AVAILABLE', notAvailableText: NOT_AVAILABLE_TEXT, statements: [], notCovered };
    const sorted = [...items].sort(cmp);
    const statements: Statement[] = []; let notShown = 0; const pages = new Set<PageKind>();
    for (const it of sorted) {
      if (statements.length >= SECTION_LIMIT) { notShown++; if (it.page) pages.add(it.page); continue; }
      const s = await mk(it.text, it.roleSlot, it.ev, it.cap, it.projectId); if (s) statements.push(s);
    }
    if (notShown > 0) notCovered.push(`${notShown} more item(s) are not shown here; list them by record id with the paged export.`);
    if (statements.length === 0) notCovered.push('No matching records were found in the records that were read; this does not mean none exist elsewhere.');
    return { ...base, status: 'OK', notAvailableText: null, statements, notCovered, notShown, pagedExports: [...pages].sort() };
  };
  const tail = (): string[] => {
    const t: string[] = [];
    if (dropped.unverified > 0) t.push(`${dropped.unverified} item(s) were left out because their record hash could not be verified.`);
    if (dropped.restricted > 0) t.push(`${dropped.restricted} item(s) were left out because the audience may not see their project.`);
    if (dropped.claims > 0) t.push(`${dropped.claims} item(s) were left out by the claims guard.`);
    dropped.unverified = dropped.restricted = dropped.claims = 0;
    return t;
  };

  const snapList: EvidenceSnapshotView[] = snaps.state === 'OK' ? [...snaps.value.snapshots] : [];
  const newestFindings = [...snapList].reverse().find(s => s.findingsAvailable);
  const newestSnap = snapList.length ? snapList[snapList.length - 1] : null;
  const warnMs = (excs.state === 'OK' ? excs.value.expiryWarningDays : 14) * DAY;
  const excRows = excs.state === 'OK' ? excs.value.rows : [];
  const excItems = (state: 'EXPIRED' | 'EXPIRING'): Raw[] => excRows
    .filter(e => { const x = Date.parse(e.expiresAtUtc); return state === 'EXPIRED' ? x <= nowMs : x > nowMs && x - nowMs <= warnMs; })
    .map(e => ({ rank: EXCEPTION_SPEC.key(e) as (string | number)[], text: `Accepted-risk exception ${e.exceptionId} ${state === 'EXPIRED' ? 'has expired' : 'expires within the warning window'} (${e.expiresAtUtc}).`, roleSlot: DELEGATED_CAPABILITY_ROLE.MANAGE_EXCEPTIONS ?? null, ev: [{ recordId: e.exceptionId, contentHash: e.evidence.contentHash }], projectId: e.projectId, page: 'EXCEPTIONS' as PageKind }));
  const decRows = decs.state === 'OK' ? decs.value : [];
  const remRows = rems.state === 'OK' ? rems.value.rows : [];
  const campRows = camps.state === 'OK' ? camps.value.rows : [];
  const autoRows: AutoActionRow[] = autos.state === 'OK' ? autos.value : [];
  const led = ledger.state === 'OK' ? ledger.value : null;
  const L = (): Src<unknown>[] => (r.ledger ? [ledger] : []);          // the ledger is an optional extra source: absent adds no note, failing adds one
  const lref = (x: LedgerItem): RecordRef[] => [x.evidence];
  const lrow = (x: LedgerItem, text: string, rank: (string | number)[], roleSlot: RoleSlot | null = null): Raw => ({ rank, text, roleSlot, ev: lref(x), projectId: x.projectId, page: 'RISKS' });

  const sections: BriefingSection[] = [];
  // WHAT_CHANGED
  {
    const items: Item[] = [];
    if (since) {
      items.push(...cap(CG, decRows.filter(d => d.decidedAtUtc > since).map(d => ({ rank: [d.decidedAtUtc], text: `Decision ${d.recordId} (${d.decision}, approval ${d.approvalState}) was recorded.`, roleSlot: null, ev: [{ recordId: d.recordId, contentHash: d.evidence.contentHash }], projectId: d.projectId, page: 'DECISIONS' as PageKind }))));
      items.push(...cap(CE, snapList.filter(s => s.ref.collectedAtUtc > since).map(s => ({ rank: [s.ref.collectedAtUtc], text: `Evidence snapshot ${s.runId} was committed.`, roleSlot: null, ev: [{ recordId: s.ref.snapshotId, contentHash: s.ref.contentHash }] }))));
      if (led) items.push(...cap(CE, led.items.filter(x => x.changed).map(x => lrow(x, `Finding ${x.findingId} changed to ${x.state} (severity ${x.severity}).`, [x.group, x.findingId]))));
    }
    const cover = [...prevNote, 'Changes in Jira that happened outside the stored records are not covered.', 'Drift between snapshots is not compared here.'];
    if (!since) sections.push({ id: 'WHAT_CHANGED', title: TITLES.WHAT_CHANGED, status: 'NOT_AVAILABLE', notAvailableText: 'NOT AVAILABLE: no earlier briefing exists for this audience to compare with.', statements: [], notCovered: cover, notShown: 0, pagedExports: [] });
    else { const s = await finish('WHAT_CHANGED', [decs, snaps, ...L()], items, cover); sections.push({ ...s, notCovered: [...s.notCovered, ...tail()] }); }
  }
  // WHAT_MATTERS_NOW: evidence age first, then expired and expiring exceptions (existing exception order), overdue campaigns, material findings from the exceptions ledger, then open findings by severity
  {
    const items: Item[] = [
      ...cap(CE, newestSnap ? [(() => { const ageDays = Math.floor((nowMs - Date.parse(newestSnap.ref.collectedAtUtc)) / DAY); const stale = !(ageDays <= STALE_EVIDENCE_DAYS); return { rank: [-1], text: `Evidence age: the newest committed snapshot ${newestSnap.runId} was collected ${Number.isFinite(ageDays) ? ageDays + ' day(s)' : 'at an unknown time'} before this briefing (${newestSnap.ref.collectedAtUtc}).${stale ? ' It is older than ' + STALE_EVIDENCE_DAYS + ' days and is not current; findings below are as of that time.' : ' Findings below are as of that time.'}`, roleSlot: null, ev: [{ recordId: newestSnap.ref.snapshotId, contentHash: newestSnap.ref.contentHash }] } as Raw; })()] : []),
      ...cap(CG, excItems('EXPIRED').map(x => ({ ...x, rank: [0, ...x.rank] }))), ...cap(CG, excItems('EXPIRING').map(x => ({ ...x, rank: [1, ...x.rank] }))),
      ...cap(CG, campRows.filter(c => c.state === 'ACTIVE' && Date.parse(c.dueAtUtc) < nowMs).map(c => ({ rank: [2, c.dueAtUtc], text: `Review campaign ${c.campaignId} is past its due date with ${c.itemsTotal - c.itemsDecided} item(s) undecided.`, roleSlot: DELEGATED_CAPABILITY_ROLE.REVIEW ?? null, ev: [{ recordId: c.campaignId, contentHash: c.evidence.contentHash }], page: 'CAMPAIGNS' as PageKind }))),
      ...cap(CE, led ? led.items.filter(x => x.group <= 3).map(x => lrow(x, `Finding ${x.findingId} is ${x.state} with severity ${x.severity}${x.escalation ? ' and needs escalation' : ''}.`, [3, x.group, x.findingId])) : []),
      ...cap(CE, newestFindings ? newestFindings.findings.filter(f => f.severity !== 'INFO').map(f => ({ rank: [4, severityOrderIndex(f.severity), f.findingId], text: `Finding ${f.findingId} (severity ${f.severity}) is present in the newest committed snapshot.`, roleSlot: null, ev: [{ recordId: newestFindings.ref.snapshotId, contentHash: newestFindings.ref.contentHash }], projectId: f.projectId, page: 'RISKS' as PageKind })) : []),
    ];
    const cover = ['Only records the app has collected and stored are considered.', 'A finding that is absent was not seen in the stored snapshot; that is not proof it does not exist.'];
    if (snaps.state === 'OK' && !newestSnap) cover.push('No committed evidence snapshot exists, so no evidence age can be stated.');
    if (snaps.state === 'OK' && !newestFindings) cover.push('Findings are not derived for the stored evidence layout.');
    const s = await finish('WHAT_MATTERS_NOW', [excs, camps, snaps, ...L()], items, cover); sections.push({ ...s, notCovered: [...s.notCovered, ...tail()] });
  }
  // HANDLED_AUTOMATICALLY
  {
    const items: Item[] = [
      ...cap(CA, autoRows.map(a => ({ rank: [0, a.occurredAtUtc], text: `System action ${a.kind} (${a.outcome}) at ${a.occurredAtUtc}.`, roleSlot: null, ev: [{ recordId: a.recordId, contentHash: a.contentHash }], page: 'AUDIT_HISTORY' as PageKind }))),
      ...cap(CE, led && led.quietTotal > 0 ? [{ rank: [1], text: `${led.quietTotal} finding(s) were observed with no material change or an accepted exception and were not raised for attention (quiet).`, roleSlot: null, ev: [led.ledgerRef] } as Raw] : []),
    ];
    const s = await finish('HANDLED_AUTOMATICALLY', [autos, ...L()], items, ['Only system actions stored as audit records are listed.', 'The list shows that an action was recorded and its outcome; it does not show that the outcome was correct.']);
    sections.push({ ...s, notCovered: [...s.notCovered, ...tail()] });
  }
  // UNRESOLVED
  {
    const items: Item[] = [
      ...cap(CG, remRows.filter(x => x.status !== 'ABANDONED').map(x => ({ rank: [0, x.plannedForUtc], text: `Remediation ${x.remediationId} is ${x.status} (planned for ${x.plannedForUtc}).`, roleSlot: null, ev: [{ recordId: x.remediationId, contentHash: x.evidence.contentHash }], projectId: x.projectId, page: 'REMEDIATION' as PageKind }))),
      ...cap(CG, decRows.filter(d => d.decision === 'DEFER').map(d => ({ rank: [1, d.decidedAtUtc], text: `Decision ${d.recordId} was deferred.`, roleSlot: null, ev: [{ recordId: d.recordId, contentHash: d.evidence.contentHash }], projectId: d.projectId, page: 'DECISIONS' as PageKind }))),
      ...cap(CE, led && (led.coverageState !== 'COMPLETE' || led.unknownScopeCount > 0) ? [{ rank: [2], text: `Limitation: evidence coverage is ${led.coverageState}${led.unknownScopeCount ? `; ${led.unknownScopeCount} scope(s) were not evaluated and are not counted as passing` : ''}.`, roleSlot: null, ev: [led.ledgerRef] } as Raw] : []),
    ];
    const s = await finish('UNRESOLVED', [rems, decs, ...L()], items, ['Only remediation and decision records stored by the app are considered.']);
    sections.push({ ...s, notCovered: [...s.notCovered, ...tail()] });
  }
  // NEEDS_HUMAN_AUTHORITY: each statement names the role slot that holds the authority
  {
    const items: Item[] = [
      ...cap(CG, decRows.filter(d => d.approvalState === 'PENDING').map(d => ({ rank: [0, d.decidedAtUtc], text: `Decision ${d.recordId} awaits approval by the ${DELEGATED_CAPABILITY_ROLE.APPROVE} role.`, roleSlot: DELEGATED_CAPABILITY_ROLE.APPROVE ?? null, ev: [{ recordId: d.recordId, contentHash: d.evidence.contentHash }], projectId: d.projectId, page: 'DECISIONS' as PageKind }))),
      ...cap(CG, excItems('EXPIRED').map(x => ({ ...x, rank: [1, ...x.rank], text: x.text.replace(/\.$/, '') + '; the exception manager role decides whether to renew or close it.' }))),
      ...cap(CG, remRows.filter(x => x.status === 'DONE_UNVERIFIED').map(x => ({ rank: [2, x.plannedForUtc], text: `Remediation ${x.remediationId} is marked done but is not verified; the remediation manager role decides the next step.`, roleSlot: DELEGATED_CAPABILITY_ROLE.MANAGE_REMEDIATION ?? null, ev: [{ recordId: x.remediationId, contentHash: x.evidence.contentHash }], projectId: x.projectId, page: 'REMEDIATION' as PageKind }))),
      ...cap(CG, campRows.filter(c => c.state === 'ACTIVE' && c.itemsTotal > c.itemsDecided).map(c => ({ rank: [3, c.dueAtUtc], text: `Review campaign ${c.campaignId} has ${c.itemsTotal - c.itemsDecided} item(s) awaiting a reviewer decision.`, roleSlot: DELEGATED_CAPABILITY_ROLE.REVIEW ?? null, ev: [{ recordId: c.campaignId, contentHash: c.evidence.contentHash }], page: 'CAMPAIGNS' as PageKind }))),
      ...cap(CE, led ? led.items.filter(x => x.escalation).map(x => lrow(x, `Finding ${x.findingId} requires escalation; an administrator decides the next step.`, [4, x.findingId])) : []),
    ];
    const s = await finish('NEEDS_HUMAN_AUTHORITY', [decs, excs, rems, camps, ...L()], items, ['The briefing names the role slot that holds each authority; it does not assign work or notify anyone.']);
    sections.push({ ...s, notCovered: [...s.notCovered, ...tail()] });
  }
  // AWAITING_INDEPENDENT_VERIFICATION (R76): the prepared machine evidence and only the remaining decision; a machine observation is never counted as an attestation. Counts and references only; per-viewer filtering at view time.
  {
    const hv = hver.state === 'OK' ? hver.value : null;
    const items: Item[] = hv ? cap(CG, hv.rows.map(x => ({ rank: [x.state === 'AWAITING_ATTESTATION' ? 0 : 1, x.reviewItemId], text: x.state === 'AWAITING_ATTESTATION'
      ? `Item ${x.reviewItemId} awaits independent human verification: FirstTry observed the finding absent in snapshot ${x.evidence.recordId} (collected ${x.collectedAtUtc}); the remaining decision is a person's attestation.${x.whyIndependent ? ` ${x.whyIndependent} ${WHO_CANNOT_REVIEW}` : ''}`
      : `Item ${x.reviewItemId} needs independent human verification but its prepared evidence (snapshot ${x.evidence.recordId}, collected ${x.collectedAtUtc}) is no longer fresh; it cannot be attested until fresh evidence is collected.`, roleSlot: DELEGATED_CAPABILITY_ROLE.MANAGE_REMEDIATION ?? null, ev: [x.evidence], projectId: x.projectId, page: 'REMEDIATION' as PageKind }))) : [];
    const cover = ['A machine observation of an absent finding is not an independent human attestation and is never counted as one.', 'Each entry was revalidated when the briefing was made (recurrence, freshness, policy, attestation); later changes appear in the next briefing and in the live list.'];
    if (hv && hv.policySummary) cover.push(hv.policySummary);
    if (hv) { cover.push(`${hv.total} item(s) await independent verification at generation time.`); if (hv.incomplete) cover.push(`The enumeration was incomplete (${hv.incompleteReasons.join(', ')}); the count is a lower bound.`); }
    if (hver.state === 'NOT_AVAILABLE') cover.push('The list of items awaiting independent verification could not be read for this briefing.');
    const s = await finish('AWAITING_INDEPENDENT_VERIFICATION', [hver], items, cover); sections.push({ ...s, notCovered: [...s.notCovered, ...tail()] });
  }
  const fitted = fitToBudget(sections);

  const version = prev ? prev.version + 1 : 1;
  const body = {
    schema: BRIEFING_SCHEMA, briefingId: id, audienceKey, audience, version, periodIndex: i.periodIndex,
    generatedAtUtc: i.nowUtc, previous: prev ? { briefingId: prev.briefingId, contentHash: prev.contentHash } : null, sections: fitted,
  };
  const briefing: Briefing = { ...body, contentHash: contentHashOf(body) } as Briefing;
  const created = await i.store.create(briefing);
  if (created === 'CONFLICT') return { status: 'STORE_CONFLICT' };
  return { status: 'GENERATED', briefing, created };
}
