/** Lane 3B: justification text rules (bounded, identifier refusal, personal-data warning, never echoed). */
import { describe, it, expect } from 'vitest';
import { validateJustification, JUSTIFICATION_MAX_CHARS, JUSTIFICATION_MIN_CHARS } from '../../../../src/domain/enterprise/decisions/justification';
import { RAW_ACCOUNT_IDS, RAW_EMAIL } from '../../../__mocks__/enterprise-fixtures';

describe('validateJustification', () => {
  it('accepts a bounded plain justification and trims it', () => {
    const r = validateJustification('  Access is needed for the quarterly audit window.  ');
    expect(r).toMatchObject({ ok: true, text: 'Access is needed for the quarterly audit window.', warnings: [] });
  });
  it('refuses non-strings, too short and too long text', () => {
    expect(validateJustification(42 as any).errors).toEqual(['JUSTIFICATION_NOT_A_STRING']);
    expect(validateJustification('short').errors).toEqual(['JUSTIFICATION_TOO_SHORT']);
    expect(validateJustification(' '.repeat(50)).errors).toEqual(['JUSTIFICATION_TOO_SHORT']);
    expect(JUSTIFICATION_MIN_CHARS).toBeGreaterThanOrEqual(10);
    expect(validateJustification('x'.repeat(JUSTIFICATION_MAX_CHARS + 1)).errors).toEqual(['JUSTIFICATION_TOO_LONG']);
    expect(validateJustification('x'.repeat(JUSTIFICATION_MAX_CHARS)).ok).toBe(true);
  });
  it('refuses control characters', () => {
    expect(validateJustification('line one is fine\u0000 but this is not').errors).toEqual(['JUSTIFICATION_CONTROL_CHARACTERS']);
  });
  it('refuses an account id or e-mail address and never echoes the offending value', () => {
    for (const bad of [...RAW_ACCOUNT_IDS, RAW_EMAIL]) {
      const r = validateJustification(`Approved after talking to ${bad} about it`);
      expect(r.ok).toBe(false);
      expect(r.errors).toEqual(['JUSTIFICATION_CONTAINS_IDENTIFIER']);
      expect(JSON.stringify(r)).not.toContain(bad);
    }
  });
  it('warns (does not refuse) on handle, phone-like and long digit shapes', () => {
    expect(validateJustification('Ask @someone in the platform team about this').warnings).toEqual(['JUSTIFICATION_MAY_CONTAIN_PERSONAL_DATA']);
    expect(validateJustification('Call +1 (555) 010-9999 to confirm the change').warnings).toEqual(['JUSTIFICATION_MAY_CONTAIN_PERSONAL_DATA']);
  });
});
