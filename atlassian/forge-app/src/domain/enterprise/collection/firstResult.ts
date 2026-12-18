/**
 * First-value checklist (R77 first-result checklist / time to first value). Pure: derived from facts the server already stores (the first-run guide: prerequisites, active collection, committed deep
 * evidence). No platform call, no personal data, nothing stored. Every step says how it is known: OBSERVED (read from stored state) or YOUR_STEP (an action that happens on your computer or in your own
 * judgement, which the product cannot see and therefore never marks done). Copy makes only shipped-feature claims: a saved collection, the administrator reviews, a downloadable evidence file and an
 * independent offline check of that file. It says nothing about alerts, backup, migration or certification.
 */
import type { FirstRunGuide, StepState } from './firstRun';

export type FirstResultStepId = 'INSTALLED' | 'FIRST_COLLECTION' | 'REVIEW_FINDINGS' | 'FIRST_EXPORT' | 'VERIFY_OFFLINE';
export type FirstResultState = 'DONE' | 'NEXT' | 'IN_PROGRESS' | 'BLOCKED' | 'LATER' | 'YOUR_STEP';
export type FirstResultBasis = 'OBSERVED' | 'YOUR_STEP';
export interface FirstResultStep { readonly id: FirstResultStepId; readonly state: FirstResultState; readonly basis: FirstResultBasis; readonly title: string; readonly why: string; readonly detail: string; readonly limit: string; readonly action: 'START_COLLECTION' | 'SHOW_REVIEWS' | 'EXPORT_EVIDENCE' | null }
export interface FirstResultChecklist { readonly steps: readonly FirstResultStep[]; readonly currentStep: FirstResultStepId | null; readonly observedDone: number; readonly observedTotal: number; readonly statement: string; readonly limits: readonly string[] }

export const FIRST_RESULT_STATEMENT = 'This checklist shows how far you are from a first saved, checked result. Steps marked "from stored state" are read from what FirstTry has saved. Steps marked "your step" happen on your computer or in your own judgement; FirstTry has not seen them and does not mark them done. It is not a certification and not a statement that everything on your site was checked.';
export const FIRST_RESULT_LIMITS: readonly string[] = Object.freeze([
  'Reading this checklist makes no request to your site and sends nothing outside FirstTry. It contains no names, e-mail addresses or account identifiers.',
  'A saved collection covers what the collecting administrator could read. It is labelled with what it covers and what it could not read.',
  'The evidence file is checked for internal consistency. A check on your own computer shows that the file was not changed after it was saved; it does not show that the content is correct or complete.',
  'Reviews are read-only. Nothing on your site is changed by any step here.',
]);

const fromGuide = (g: FirstRunGuide, id: string): StepState | null => g.steps.find((s) => s.id === id)?.state ?? null;

/** `exportOpened`: true only when the stored audit trail holds an allowed evidence-export-opened event. false / absent means NOT SEEN (never "not done": the trail may be absent, partly retained or unreadable). */
export function buildFirstResultChecklist(guide: FirstRunGuide, facts: { readonly exportOpened?: boolean } = {}): FirstResultChecklist {
  const collectS = fromGuide(guide, 'COLLECT'); const preS = fromGuide(guide, 'PREFLIGHT');
  const collected = collectS === 'DONE';
  const collectState: FirstResultState = collected ? 'DONE' : collectS === 'WAITING' ? 'IN_PROGRESS' : preS === 'BLOCKED' || collectS === 'LOCKED' ? 'BLOCKED' : 'NEXT';
  const collectDetail = collected ? 'A saved collection with permission data exists.' : collectState === 'IN_PROGRESS' ? 'A collection is running. Keep this page open and check its status; do not start another.'
    : collectState === 'BLOCKED' ? (guide.steps.find((s) => s.id === 'PREFLIGHT')?.detail ?? 'A prerequisite is not met.') : 'Press the button. It reads projects, accounts and permission schemes as you, may take several steps, and continues by itself while this page stays open.';
  const steps: FirstResultStep[] = [
    { id: 'INSTALLED', state: 'DONE', basis: 'OBSERVED', title: 'FirstTry is installed and you are an administrator', why: 'Only administrators can collect and review.', detail: 'This page was answered by the app for your administrator account.', limit: 'This says nothing about the state of your site.', action: null },
    { id: 'FIRST_COLLECTION', state: collectState, basis: 'OBSERVED', title: 'Run the first full collection', why: 'Everything else is built on one saved, checked collection.', detail: collectDetail, limit: 'Reads only what your account may see. Anything it could not read is named, not guessed.', action: collectState === 'NEXT' ? 'START_COLLECTION' : null },
    { id: 'REVIEW_FINDINGS', state: collected ? 'YOUR_STEP' : 'LATER', basis: 'YOUR_STEP', title: 'Look through the first findings', why: 'The reviews turn the saved collection into lists you can act on, for example who can reach what and which items look unused.', detail: collected ? 'Open the administrator reviews and read the first lines of each. FirstTry does not record that you looked.' : 'Available after the first full collection.', limit: 'A finding is a candidate for your attention, not a verdict.', action: collected ? 'SHOW_REVIEWS' : null },
    facts.exportOpened === true
      ? { id: 'FIRST_EXPORT', state: 'DONE', basis: 'OBSERVED', title: 'Download the first evidence file', why: 'A file on your own computer is something you can keep, hand to someone else and check without the app.', detail: 'The saved audit trail shows that an administrator opened an evidence export. It records that the export was started, not that the file was saved or where it went.', limit: 'The file states its coverage. It is not a certification.', action: null }
      : { id: 'FIRST_EXPORT', state: collected ? 'YOUR_STEP' : 'LATER', basis: 'YOUR_STEP', title: 'Download the first evidence file', why: 'A file on your own computer is something you can keep, hand to someone else and check without the app.', detail: collected ? 'Downloads the saved collection as an evidence file. No evidence export is seen in the saved audit trail yet (the trail may also be switched off or only partly kept), so FirstTry does not mark this step done.' : 'Available after the first full collection.', limit: 'The file states its coverage. It is not a certification.', action: collected ? 'EXPORT_EVIDENCE' : null },
    { id: 'VERIFY_OFFLINE', state: collected || facts.exportOpened === true ? 'YOUR_STEP' : 'LATER', basis: 'YOUR_STEP', title: 'Check the file on your own computer', why: 'This is the step that does not depend on trusting the app: the check recomputes the digests from the file alone.', detail: collected || facts.exportOpened === true ? 'Run the independent check described in the evidence integrity guide against the downloaded file. A pass means the file is internally consistent and unchanged since it was saved.' : 'Available after the first export.', limit: 'It cannot show that the content is correct, or that nobody with access to the app\'s storage changed it before export.', action: null },
  ];
  const current = steps.find((s) => s.state === 'NEXT' || s.state === 'IN_PROGRESS' || s.state === 'BLOCKED' || s.state === 'YOUR_STEP');
  const observed = steps.filter((s) => s.basis === 'OBSERVED');
  return Object.freeze({ steps: Object.freeze(steps), currentStep: current ? current.id : null, observedDone: observed.filter((s) => s.state === 'DONE').length, observedTotal: 3, statement: FIRST_RESULT_STATEMENT, limits: FIRST_RESULT_LIMITS });
}
