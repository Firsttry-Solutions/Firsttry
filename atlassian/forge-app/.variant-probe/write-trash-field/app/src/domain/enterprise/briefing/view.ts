/**
 * VIEW and DOWNLOAD authority (separate from generation). A stored briefing is data made by a system actor for an audience; it is never proof that the person
 * opening it may see it. At every view and every download the CURRENT viewer is authorised again through the central decision (`viewer.authorize`, uncached
 * here) and every statement's own scope (capability + project) is checked against what that viewer may see NOW. A revoked viewer gets DENIED and nothing else;
 * a narrower viewer gets a filtered view with an omission count, never the stored text. The stored record's hash is verified first. Pure given its ports.
 *
 * Licence lapse: the viewer's authorizer decides per capability (FREE vs PAID in capabilityTiers.ts). FREE-scoped statements (evidence) stay viewable, PAID-scoped
 * ones are omitted and counted, see `tierGatedViewer`.
 */
import { canonicalJson, contentHashOf } from '../canonical';
import type { AuthDecision, Capability } from '../sharedContracts';
import { CAPABILITY_TIER } from '../capabilityTiers';
import type { Authorizer } from './authorizer';
import type { BriefingStore, ProjectVisibility } from './ports';
import { buildPortableView } from './portable';
import { verifyBriefing } from './store';
import type { Audience, Briefing, BriefingSection } from './types';

export interface Viewer { readonly authorize: Authorizer; /** Project visibility of this viewer; an administrator (holds VIEW_EVIDENCE) sees all projects. */ readonly projects?: ProjectVisibility }
export interface BriefingView {
  readonly schema: 'firsttry-briefing-view/1';
  readonly briefingId: string; readonly storedContentHash: string; readonly audience: Audience; readonly version: number; readonly periodIndex: number; readonly generatedAtUtc: string;
  readonly sections: readonly BriefingSection[];
  /** Statements of the stored briefing that this viewer may not see now. */
  readonly omittedForViewer: number;
  readonly contentHash: string;
}
export type ViewResult = { status: 'OK'; view: BriefingView } | { status: 'NOT_FOUND' } | { status: 'DENIED' } | { status: 'INTEGRITY_FAILURE' };

/** After a licence lapse only FREE capabilities are allowed (CAPABILITY_TIER); everything else is the base authorizer's decision. */
export const tierGatedViewer = (base: Authorizer, paidActive: boolean): Authorizer => (c: Capability): AuthDecision | Promise<AuthDecision> =>
  !paidActive && CAPABILITY_TIER[c] === 'PAID' ? { allow: false, capability: c, reason: 'LICENSE_REQUIRED' } : base(c);

export async function viewBriefing(store: BriefingStore, briefingId: string, viewer: Viewer): Promise<ViewResult> {
  const b: Briefing | null = await store.get(briefingId);
  if (!b) return { status: 'NOT_FOUND' };
  const capOk = new Map<Capability, boolean>();
  const can = async (c: Capability): Promise<boolean> => {
    if (capOk.has(c)) return capOk.get(c)!;
    let ok = false; try { const d = await viewer.authorize(c); ok = !!d && d.allow === true && d.capability === c; } catch { ok = false; }
    capOk.set(c, ok); return ok;
  };
  let any = false; for (const c of b.audience.capabilities) if (await can(c)) any = true;
  if (!any) return { status: 'DENIED' };                                   // revoked or unrelated viewer: nothing
  if (!verifyBriefing(b)) return { status: 'INTEGRITY_FAILURE' };
  const admin = await can('VIEW_EVIDENCE');
  const projOk = new Map<string, boolean>();
  const canProject = async (p: string): Promise<boolean> => {
    if (admin) return true;
    if (!viewer.projects) return false;
    if (projOk.has(p)) return projOk.get(p)!;
    let ok = false; try { ok = (await viewer.projects.visible(p)) === true; } catch { ok = false; }
    projOk.set(p, ok); return ok;
  };
  let omitted = 0;
  const sections: BriefingSection[] = [];
  for (const s of b.sections) {
    const keep = []; let n = 0;
    for (const t of s.statements) { if ((await can(t.scope.capability)) && (t.scope.projectId === null || await canProject(t.scope.projectId))) keep.push(t); else n++; }
    omitted += n;
    sections.push({ ...s, statements: keep, notCovered: n > 0 ? [...s.notCovered, `${n} statement(s) of the stored briefing are not shown because your current access does not include them.`] : [...s.notCovered] });
  }
  const body = { schema: 'firsttry-briefing-view/1' as const, briefingId: b.briefingId, storedContentHash: b.contentHash, audience: b.audience, version: b.version, periodIndex: b.periodIndex, generatedAtUtc: b.generatedAtUtc, sections, omittedForViewer: omitted };
  return { status: 'OK', view: { ...body, contentHash: contentHashOf(body) } };
}
/** Download authority is checked here, at download time, on the current viewer; the zip is built from the re-authorised view. */
export async function downloadBriefing(store: BriefingStore, briefingId: string, viewer: Viewer): Promise<{ status: 'OK'; zip: Uint8Array; files: Record<string, string>; view: BriefingView } | Exclude<ViewResult, { status: 'OK' }>> {
  const r = await viewBriefing(store, briefingId, viewer);
  if (r.status !== 'OK') return r;
  return { status: 'OK', view: r.view, ...buildPortableView(r.view) };
}
export const viewBytes = (v: BriefingView): number => new TextEncoder().encode(canonicalJson(v)).length;
