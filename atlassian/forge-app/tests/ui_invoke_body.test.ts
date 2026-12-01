import { describe, it, expect } from 'vitest';
import { invokeBody } from '../src/ui/invokeBody';

describe('invokeBody (@forge/bridge >= 6 response shape)', () => {
  it('returns a plain response unchanged', () => {
    const plain = { isAdmin: true };
    expect(invokeBody(plain)).toBe(plain);
  });
  it('unwraps { body, metadata }', () => {
    const body = { allowedDomains: ['a.example'] };
    expect(invokeBody({ body, metadata: { rateLimitProperties: {} } })).toBe(body);
  });
  it('does not unwrap a real payload that merely has a body field among others', () => {
    const payload = { body: { x: 1 }, title: 'keep me' };
    expect(invokeBody(payload)).toBe(payload);
  });
});
