/**
 * Forge iframe and static-resource URLs carry installation context in the path and query.
 * Diagnostics (console markers, proof nodes, error panels) must only ever contain the origin or a bare file name.
 */
import { describe, it, expect } from 'vitest';
import { safeHref, safeAssetName } from '../../src/gadget-ui/src/safeHref';

const CONTEXT = 'eyJjbG91ZElkIjoiYWFhYWFhYWEtMTExMS0yMjIyLTMzMzMtNDQ0NDQ0NDQ0NDQ0In0';
const IFRAME = `https://abc123.cdn.prod.atlassian-dev.net/${CONTEXT}/ctx/index.html?cloudId=aaaaaaaa&accountId=712020:secret#frag`;
const SCRIPT = `https://abc123.cdn.prod.atlassian-dev.net/${CONTEXT}/res/app.1a2b3c4.js?token=xyz`;

describe('diagnostic URL exposure', () => {
  it('safeHref keeps the origin only', () => {
    const out = safeHref(IFRAME);
    expect(out).toBe('https://abc123.cdn.prod.atlassian-dev.net');
    expect(out).not.toContain(CONTEXT);
    expect(out).not.toMatch(/cloudId|accountId|token|frag/);
  });
  it('safeAssetName keeps the origin and the file name only', () => {
    const out = safeAssetName(SCRIPT);
    expect(out).toBe('https://abc123.cdn.prod.atlassian-dev.net/…/app.1a2b3c4.js');
    expect(out).not.toContain(CONTEXT);
    expect(out).not.toMatch(/token/);
  });
  it('unparseable or empty input yields UNAVAILABLE, never the raw string', () => {
    expect(safeHref('not a url with ' + CONTEXT)).toBe('UNAVAILABLE');
    expect(safeAssetName(null)).toBe('UNAVAILABLE');
    expect(safeAssetName('::' + CONTEXT)).toBe('UNAVAILABLE');
  });
  it('a path segment that is not a plain file name is dropped', () => {
    expect(safeAssetName(`https://x.example/${CONTEXT}/a b?x=1`)).toBe('https://x.example/…');
  });
});
