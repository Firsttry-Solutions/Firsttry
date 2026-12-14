/**
 * WC-C1 findByMarker: a search answer that is malformed, incomplete or unreadable is UNKNOWN (an error outcome), never a successful empty list (which the workflow would read as "no duplicate exists").
 */
import { describe, it, expect, vi } from 'vitest';
let handler: () => any = () => resp(200, { issues: [], isLast: true });
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async () => { const h = handler(); if (h instanceof Error) throw h; return h; } }), asApp: () => { throw new Error('asApp'); } }, assumeTrustedRoute: (r: string) => r, route: (s: TemplateStringsArray) => s.join('') }));
import { forgeTaskWritePort } from '../../../variants/write-create-task/forgeTaskPort';
function resp(status: number, body: unknown = {}) { return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => { if (body === '__THROW__') throw new Error('bad json'); return body; } }; }
const M = 'ft-0123456789abcdef01234567';
const UNKNOWN = { status: 'ERROR', transient: true };

describe('findByMarker never turns an unreadable search answer into proof of absence', () => {
  it.each([
    ['no issues member', { total: 0 }], ['issues is null', { issues: null }], ['issues is an object', { issues: {} }], ['body is null', null], ['body is a string', 'x'],
    ['an element without a key', { issues: [{ key: 'OPS-9' }, { id: '1' }], isLast: true }], ['an element with a malformed key', { issues: [{ key: 'OPS-9' }, { key: 'bad key' }], isLast: true }], ['an element that is not an object', { issues: ['OPS-9'], isLast: true }], ['a key of the wrong type', { issues: [{ key: 9 }], isLast: true }],
  ])('%s -> UNKNOWN', async (_n, body) => { handler = () => resp(200, body); expect(await forgeTaskWritePort().findByMarker(M)).toEqual(UNKNOWN); });
  it('unparseable JSON and a thrown transport error -> UNKNOWN', async () => {
    handler = () => resp(200, '__THROW__'); expect(await forgeTaskWritePort().findByMarker(M)).toEqual(UNKNOWN);
    handler = () => new Error('socket hang up'); expect(await forgeTaskWritePort().findByMarker(M)).toEqual(UNKNOWN);
  });
  it('a well-formed answer still reports the keys, and a well-formed empty answer is an empty list (the reconciliation wait still guards a lagging index)', async () => {
    handler = () => resp(200, { issues: [{ key: 'OPS-9' }], isLast: true }); expect(await forgeTaskWritePort().findByMarker(M)).toEqual({ status: 'OK', value: ['OPS-9'] });
    handler = () => resp(200, { issues: [], isLast: true }); expect(await forgeTaskWritePort().findByMarker(M)).toEqual({ status: 'OK', value: [] });
  });
});

describe('findByMarker: an incomplete or ambiguous page is UNKNOWN, never absence or uniqueness (enhanced search pagination: isLast, nextPageToken, maxResults)', () => {
  const one = [{ key: 'OPS-9' }];
  it.each([
    ['isLast false, no token', { issues: [], isLast: false }], ['isLast false with a token not followed', { issues: one, isLast: false, nextPageToken: 'tok' }],
    ['a token present although isLast is true (contradiction)', { issues: one, isLast: true, nextPageToken: 'tok' }], ['a token present and isLast missing', { issues: [], nextPageToken: 'tok' }],
    ['isLast missing', { issues: [] }], ['isLast not a boolean', { issues: [], isLast: 'true' }], ['isLast null', { issues: one, isLast: null }],
    ['more issues than the requested page size (contradictory)', { issues: [{ key: 'OPS-1' }, { key: 'OPS-2' }, { key: 'OPS-3' }, { key: 'OPS-4' }], isLast: true }],
    ['the same key twice (ambiguous)', { issues: [{ key: 'OPS-9' }, { key: 'OPS-9' }], isLast: true }], ['a non-string token', { issues: one, isLast: false, nextPageToken: 5 }],
  ])('%s -> UNKNOWN', async (_n, body) => { handler = () => resp(200, body); expect(await forgeTaskWritePort().findByMarker(M)).toEqual(UNKNOWN); });
  it('a complete page (isLast true, no token) reports the keys; null token is treated as absent', async () => {
    handler = () => resp(200, { issues: one, isLast: true, nextPageToken: null }); expect(await forgeTaskWritePort().findByMarker(M)).toEqual({ status: 'OK', value: ['OPS-9'] });
    handler = () => resp(200, { issues: [{ key: 'OPS-1' }, { key: 'OPS-2' }, { key: 'OPS-3' }], isLast: true }); expect(await forgeTaskWritePort().findByMarker(M)).toEqual({ status: 'OK', value: ['OPS-1', 'OPS-2', 'OPS-3'] });
  });
  it('an incomplete page is not followed (one request only: bounded, no budget to exhaust) and nothing is retried', async () => {
    let n = 0; handler = () => { n += 1; return resp(200, { issues: one, isLast: false, nextPageToken: 'tok' }); }; expect(await forgeTaskWritePort().findByMarker(M)).toEqual(UNKNOWN); expect(n).toBe(1);
  });
});
