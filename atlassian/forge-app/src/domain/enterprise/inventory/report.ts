/**
 * Access and configuration review report (R68): ONE downloadable document that combines the reviews the app already builds (access, hygiene, field inventory, filters and dashboards, selected
 * projects), with an explicit list of what was NOT read and a coverage statement. It is assembly only: every section is the display model of an existing review, unchanged; nothing is
 * recomputed or inferred here. The content hash covers the sections and the unknown list (not the time), so a copy can be checked by recomputing it. Pure.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import { displayToText, type ReviewDisplay } from './display';

export const REPORT_SCHEMA = 'ft.review-report@1' as const;
export const MAX_REPORT_PROJECTS = 10;
export interface ReportSection { readonly id: string; readonly title: string; readonly status: 'INCLUDED' | 'NOT_AVAILABLE'; readonly display: ReviewDisplay | null; readonly reason: string | null }
export const REPORT_UNKNOWN: ReadonlyArray<{ readonly item: string; readonly why: string }> = Object.freeze([
  { item: 'Group membership and nested groups', why: 'Not read. Who belongs to a granted group is not known.' },
  { item: 'Workflows, screens, notification schemes, issue security schemes', why: 'Not collected with the current permissions of the app.' },
  { item: 'Automation rules and installed apps', why: 'Not read.' },
  { item: 'Use of fields, filters and dashboards (last run, views, subscriptions)', why: 'Not read, so nothing is called unused.' },
  { item: 'Licence seats, last activity and prices', why: 'Not read, so no saving can be stated.' },
  { item: 'Anything the invoking administrator or the app could not see', why: 'Jira decides what is visible. Items that were not visible are not counted and this report never says none exist.' },
]);
export const REPORT_STATEMENT = 'This report combines reviews of what the app could read. It is not a certification and not an assessment against any standard. Each section says what it covers; the list at the end says what was not read.';

export interface ReviewReport { readonly schema: typeof REPORT_SCHEMA; readonly generatedAtUtc: string; readonly sections: readonly ReportSection[]; readonly unknown: typeof REPORT_UNKNOWN; readonly statement: string; readonly contentHash: string }
export const reportHashOf = (sections: readonly ReportSection[]): string => sha256Hex(canonicalJson({ schema: REPORT_SCHEMA, sections, unknown: REPORT_UNKNOWN, statement: REPORT_STATEMENT }));

export function buildReviewReport(generatedAtUtc: string, sections: readonly ReportSection[]): { report: ReviewReport; text: string; filename: string } {
  const report: ReviewReport = { schema: REPORT_SCHEMA, generatedAtUtc, sections, unknown: REPORT_UNKNOWN, statement: REPORT_STATEMENT, contentHash: reportHashOf(sections) };
  const toc = sections.map((s, i) => `${i + 1}. ${s.title}: ${s.status === 'INCLUDED' ? 'included' : `not available${s.reason ? ` (${s.reason})` : ''}`}`);
  const body = sections.map((s) => (s.display ? displayToText(s.display) : `${s.title}\n\n- [NOT_AVAILABLE] Not included. ${s.reason ?? ''}`.trim()));
  const unknown = ['What was not read', '', ...REPORT_UNKNOWN.map((u) => `- [UNKNOWN] ${u.item}. ${u.why}`)].join('\n');
  const text = ['Access and configuration review', `Generated ${generatedAtUtc}`, '', REPORT_STATEMENT, '', 'Contents', ...toc, '', ...body.flatMap((b) => [b, '']), unknown, '', `Content hash (sha-256 of the sections and this list): ${report.contentHash}`].join('\n');
  return { report, text, filename: `firsttry-access-configuration-review-${generatedAtUtc.slice(0, 10)}.txt` };
}
