/**
 * Justification text rules (X02): bounded, evidence-linked free text that lives in the customer record and is never logged.
 *  - Direct identifiers (account-id or e-mail shapes, via actorRef `containsDirectIdentifier`) are REFUSED.
 *  - Softer personal-data shapes (handles, phone-like numbers, long digit runs) produce a WARNING for the UI; they are not refused.
 *  - Errors and warnings are fixed codes. The text is never echoed into an error, a warning, an audit event or a log.
 */
import { byteLength, fail, type Validation } from '../canonical';
import { containsDirectIdentifier } from '../actorRef';
import { LIMITS } from './constants';

export const JUSTIFICATION_MIN_CHARS = LIMITS.JUSTIFICATION_MIN_CHARS;
export const JUSTIFICATION_MAX_CHARS = LIMITS.JUSTIFICATION_MAX_CHARS;
const MAX_BYTES = JUSTIFICATION_MAX_CHARS * 4;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const SOFT_SHAPES = [/(?<![A-Za-z0-9._%+-])@[A-Za-z0-9_.-]{2,}/, /\+?\d[\d ()-]{7,}\d/, /\d{9,}/];

export const PERSONAL_DATA_WARNING = 'JUSTIFICATION_MAY_CONTAIN_PERSONAL_DATA';

export type JustificationResult = Validation<string> & { text?: string; warnings: string[] };

/** Returns { ok, text (trimmed), warnings } or { ok:false, errors }. `value` is the validated text, mirrored as `text` for readability at call sites. */
export function validateJustification(input: unknown): JustificationResult {
  if (typeof input !== 'string') return { ...fail('JUSTIFICATION_NOT_A_STRING'), warnings: [] };
  const text = input.trim();
  if (text.length < JUSTIFICATION_MIN_CHARS) return { ...fail('JUSTIFICATION_TOO_SHORT'), warnings: [] };
  if (text.length > JUSTIFICATION_MAX_CHARS || byteLength(text) > MAX_BYTES) return { ...fail('JUSTIFICATION_TOO_LONG'), warnings: [] };
  if (CONTROL.test(text)) return { ...fail('JUSTIFICATION_CONTROL_CHARACTERS'), warnings: [] };
  if (containsDirectIdentifier(text)) return { ...fail('JUSTIFICATION_CONTAINS_IDENTIFIER'), warnings: [] };
  const warnings = SOFT_SHAPES.some(re => re.test(text)) ? [PERSONAL_DATA_WARNING] : [];
  return { ok: true, value: text, text, warnings };
}
