import { describe, it, expect } from 'vitest';
import { invokeBody } from '../src/ui/invokeBody';

describe('invokeBody (@forge/bridge >= 6 InvokeResponse unwrapping)', () => {
  it('returns a plain body unchanged', () => {
    const b = { status: 'OK', n: 1 };
    expect(invokeBody(b)).toBe(b);
  });
  it('unwraps the { body, metadata } wrapper', () => {
    const b = { status: 'OK' };
    expect(invokeBody({ body: b, metadata: {} })).toBe(b);
    expect(invokeBody({ body: b })).toBe(b);
  });
  it('does not unwrap a plain body that merely has a body property alongside other fields', () => {
    const r = { body: { a: 1 }, status: 'X' };
    expect(invokeBody(r)).toBe(r);
  });
});
