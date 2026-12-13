/**
 * WC-C1 findByMarker: a search answer that is malformed, incomplete or unreadable is UNKNOWN (an error outcome), never a successful empty list (which the workflow would read as "no duplicate exists").
 */
import { describe, it, expect, vi } from 'vitest';
let handler: () => any = () => resp(200, { issues: [] });
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async () => { const h = handler(); if (h instanceof Error) throw h; return h; } }), asApp: () => { throw new Error('asApp'); } }, assumeTrustedRoute: (r: string) => r, route: (s: TemplateStringsArray) => s.join('') }));
import { forgeTaskWritePort } from '../../../variants/write-create-task/forgeTaskPort';
function resp(status: number, body: unknown = {}) { return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => { if (body === '__THROW__') throw new Error('bad json'); return body; } }; }
const M = 'ft-0123456789abcdef01234567';
const UNKNOWN = { status: 'ERROR', transient: true };

describe('findByMarker never turns an unreadable search answer into proof of absence', () => {
  it.each([
    ['no issues member', { total: 0 }], ['issues is null', { issues: null }], ['issues is an object', { issues: {} }], ['body is null', null], ['body is a string', 'x'],
    ['an element without a key', { issues: [{ key: 'OPS-9' }, { id: '1' }] }], ['an element with a malformed key', { issues: [{ key: 'OPS-9' }, { key: 'bad key' }] }], ['an element that is not an object', { issues: ['OPS-9'] }], ['a key of the wrong type', { issues: [{ key: 9 }] }],
  ])('%s -> UNKNOWN', async (_n, body) => { handler = () => resp(200, body); expect(await forgeTaskWritePort().findByMarker(M)).toEqual(UNKNOWN); });
  it('unparseable JSON and a thrown transport error -> UNKNOWN', async () => {
    handler = () => resp(200, '__THROW__'); expect(await forgeTaskWritePort().findByMarker(M)).toEqual(UNKNOWN);
    handler = () => new Error('socket hang up'); expect(await forgeTaskWritePort().findByMarker(M)).toEqual(UNKNOWN);
  });
  it('a well-formed answer still reports the keys, and a well-formed empty answer is an empty list (the reconciliation wait still guards a lagging index)', async () => {
    handler = () => resp(200, { issues: [{ key: 'OPS-9' }] }); expect(await forgeTaskWritePort().findByMarker(M)).toEqual({ status: 'OK', value: ['OPS-9'] });
    handler = () => resp(200, { issues: [] }); expect(await forgeTaskWritePort().findByMarker(M)).toEqual({ status: 'OK', value: [] });
  });
});
