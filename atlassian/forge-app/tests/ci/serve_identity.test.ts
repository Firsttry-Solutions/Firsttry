import { describe, it, expect } from 'vitest';
import { evaluateServeIdentity } from '../../src/gadget-ui/src/serve_identity';

const SHA = '8a2dcd45dadcac00cf05138d3811226922597757';
// Real deployed naming: stable ./app.js, served from the Forge CDN with installation context in the query string.
const REAL = 'https://0a1b2c3d4e5f.cdn.prod.atlassian-dev.net/static/abc/app.js?context=eyJjbG91ZElkIjoiMTIzIn0%3D';

describe('serve identity with the real deployed asset naming (app.js, no hash in the filename)', () => {
  it('is NOT a mismatch (the original false positive): filename check not applicable, status unverifiable', () => {
    const r = evaluateServeIdentity({ runtimeSha: SHA, scriptSrcs: [REAL] });
    expect(r.status).toBe('UNVERIFIABLE');
    expect(r.filenameCheck).toBe('NOT_APPLICABLE');
  });
  it('confirms identity when the backend reports the same build', () => {
    const r = evaluateServeIdentity({ runtimeSha: SHA, scriptSrcs: [REAL], backendSha: SHA.slice(0, 12) });
    expect(r.status).toBe('OK');
    expect(r.backendCheck).toBe('MATCH');
  });
  it('still detects a real frontend/backend mismatch', () => {
    const r = evaluateServeIdentity({ runtimeSha: SHA, scriptSrcs: [REAL], backendSha: '53c1e1865313' });
    expect(r.status).toBe('MISMATCH');
    expect(r.backendCheck).toBe('MISMATCH');
  });
});

describe('hashed entry filename convention (app.<sha>.js) keeps meaningful detection', () => {
  it('matches', () => expect(evaluateServeIdentity({ runtimeSha: SHA, scriptSrcs: [`https://cdn.example/app.${SHA.slice(0, 7)}.js`] }).status).toBe('OK'));
  it('mismatches when the filename hash differs from the bundled SHA', () => {
    const r = evaluateServeIdentity({ runtimeSha: SHA, scriptSrcs: ['https://cdn.example/app.f1c06fb.js'] });
    expect(r.status).toBe('MISMATCH');
    expect(r.filenameCheck).toBe('MISMATCH');
  });
  it('an unknown bundled SHA is unverifiable, never a false OK', () => {
    expect(evaluateServeIdentity({ runtimeSha: 'UNKNOWN', scriptSrcs: [REAL], backendSha: SHA }).status).toBe('UNVERIFIABLE');
  });
});
