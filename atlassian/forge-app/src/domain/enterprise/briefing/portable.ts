/**
 * Portable briefing report: briefing.json (canonical), briefing.txt, manifest.json in the SAME deterministic zip writer the evidence packs use. It is not a second pack
 * format for Jira evidence: the evidence a briefing rests on is exported by the existing format 5 export (see `exportableRunId` use in the docs); this zip carries
 * the briefing and its hashes only.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import { makeDeterministicZip } from '../../../zip/deterministicZip';
import { INTEGRITY_STATEMENT } from '../reporting/packFormat5';
import type { Briefing } from './types';
import { verifyBriefing } from './store';
import type { BriefingView } from './view';

export type RenderableBriefing = Pick<Briefing, 'briefingId' | 'version' | 'audience' | 'generatedAtUtc' | 'contentHash' | 'sections'>;
export function renderBriefingText(b: RenderableBriefing): string {
  const L: string[] = [`Management briefing ${b.briefingId} (version ${b.version}) for ${b.audience.kind === 'ADMIN' ? 'administrators' : 'the ' + b.audience.roleSlot + ' role'}`, `Generated ${b.generatedAtUtc}. Content hash ${b.contentHash}.`, ''];
  for (const s of b.sections) {
    L.push(s.title, '');
    if (s.status !== 'OK') L.push(s.notAvailableText ?? 'Not part of this briefing.');
    for (const t of s.statements) L.push(`- ${t.text}${t.roleSlot ? ` [role: ${t.roleSlot}]` : ''} [evidence: ${t.evidence.map(e => `${e.recordId}@${e.contentHash.slice(0, 12)}`).join(', ')}]`);
    if (s.notShown > 0) L.push(`  (${s.notShown} more not shown; list by record id with the paged export: ${s.pagedExports.join(', ') || 'see stored records'})`);
    L.push('', 'Not covered:'); s.notCovered.forEach(n => L.push(`  * ${n}`)); L.push('');
  }
  L.push(INTEGRITY_STATEMENT, '');
  return L.join('\n');
}
function pack(b: RenderableBriefing, json: string, extra: Record<string, string>): { zip: Uint8Array; files: Record<string, string> } {
  const body: Record<string, string> = { 'briefing.json': json, 'briefing.txt': renderBriefingText(b) };
  const manifest = canonicalJson({ schema: 'firsttry-briefing-report/1', briefingId: b.briefingId, briefingContentHash: b.contentHash, ...extra, files: Object.keys(body).sort().map(p => ({ path: p, sha256: sha256Hex(body[p]) })), integrity: INTEGRITY_STATEMENT });
  const files = { ...body, 'manifest.json': manifest };
  const enc = new TextEncoder();
  return { zip: makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: enc.encode(files[path as keyof typeof files]) }))), files };
}
/** Refuses a briefing whose hash does not verify. Packs the STORED record: use `buildPortableView` for a download to a viewer. */
export function buildPortableBriefing(b: Briefing): { zip: Uint8Array; files: Record<string, string> } | null {
  if (!verifyBriefing(b)) return null;
  return pack(b, canonicalJson(b), {});
}
/** The portable download of a RE-AUTHORISED view (view.ts): only what the current viewer may see; never copied from the stored bytes. */
export function buildPortableView(v: BriefingView): { zip: Uint8Array; files: Record<string, string> } {
  return pack(v, canonicalJson(v), { storedBriefingContentHash: v.storedContentHash });
}
