/** R77 D1: how the gadget interprets the answer of ft_getCollectionPreflight_v1 before rendering. Pure. A refusal for a non-administrator is UNAUTHORISED; anything else that is not a usable result is UNAVAILABLE (never rendered as ready). */
export type PreflightAnswerKind = 'RESULT' | 'UNAUTHORISED' | 'UNAVAILABLE';
export function classifyPreflightAnswer(r: unknown): PreflightAnswerKind {
  if (!r || typeof r !== 'object') return 'UNAVAILABLE';
  const a = r as Record<string, unknown>;
  if (a.ok === true) return a.data && typeof a.data === 'object' ? 'RESULT' : 'UNAVAILABLE';
  if (a.debugCode === 'NOT_ADMINISTRATOR' || a.status === 'FORBIDDEN' || a.code === 'FORBIDDEN') return 'UNAUTHORISED';
  return 'UNAVAILABLE';
}
