/**
 * uiSafeLog - the browser-side twin of src/shared/safeLog.ts (the gadget bundle cannot import server code).
 * Every value the gadget writes to the browser console passes through one of these two functions, so a console line can never carry a message,
 * stack, response body, account name or other free text: a token is [A-Za-z0-9_.:-]{0,64} or the word INVALID; an error is reduced to its class name.
 * The static scan (phase 8) recognises these two names as sanitisers, exactly as it does for the server helpers.
 */
const SAFE_VALUE = /^[A-Za-z0-9_.:-]{0,64}$/;

/** A value reduced to a short safe token; anything else becomes "INVALID" (never echoed). */
export function safeToken(v: unknown, fallback = 'none'): string {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return String(v);   // a number or a flag carries no text
  if (Array.isArray(v)) { const j = v.map((x) => (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? String(x) : '?')).join(':'); return SAFE_VALUE.test(j) ? j : 'INVALID'; }   // a short list of codes
  return typeof v === 'string' && SAFE_VALUE.test(v) ? v : 'INVALID';
}

/** An error reduced to its class name and a safe-pattern code. Never the message, stack, cause or any other property. */
export function errorFields(e: unknown): { errorClass: string; errorCode: string } {
  let cls = 'NonError';
  let code = 'NONE';
  if (e && typeof e === 'object') {
    const n = (e as { constructor?: { name?: unknown } }).constructor?.name;
    cls = typeof n === 'string' && SAFE_VALUE.test(n) && n.length > 0 ? n : 'Object';
    const c = (e as { code?: unknown }).code;
    if ((typeof c === 'string' || typeof c === 'number') && SAFE_VALUE.test(String(c)) && String(c).length > 0) code = String(c);
  } else if (e !== undefined && e !== null) {
    cls = typeof e;
  }
  return { errorClass: cls, errorCode: code };
}
