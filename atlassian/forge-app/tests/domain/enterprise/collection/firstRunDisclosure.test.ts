/** R77 D1: the first-run disclosure and per-kind readability are plain, claim-safe and truthful to the manifest scopes. Pure. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIRST_RUN_DISCLOSURE, FIRST_COLLECTION_KINDS, buildDatasetReadiness } from '../../../../src/domain/enterprise/collection/firstRunDisclosure';
import { findProhibitedClaims } from '../../../../src/domain/enterprise/reporting/claimsGuard';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';

const JARGON = /\b(kill switch|checkpoint(ed|s)?|datasets?|shards?|chunks?|payload|idempotent|hash-verified|committed|eligible|UNLICENSED|quota|resolver|manifest|format 5|asApp|asUser|enum)\b/i;
const all = [...FIRST_RUN_DISCLOSURE.reads, ...FIRST_RUN_DISCLOSURE.stores, ...FIRST_RUN_DISCLOSURE.neverDoes, ...FIRST_RUN_DISCLOSURE.limits];
describe('first-run disclosure', () => {
  it('names exactly the scopes the manifest requests, and no write scope', () => {
    const manifest = readFileSync(join(__dirname, '../../../../manifest.yml'), 'utf8'); const scopes = [...manifest.matchAll(/^\s{4}- ((?:read|write|storage|manage|delete)[:\w.-]*)$/gm)].map((m) => m[1]).filter((x) => /^(read|write|storage):/.test(x));
    expect(scopes.sort()).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
    const text = all.join(' '); for (const s of scopes) expect(text).toContain(s);
    expect(text).toMatch(/does not create, change or delete anything in Jira/); expect(text).toMatch(/only thing it writes is its own saved evidence/);
  });
  it('plain language, short sentences, no prohibited claim, and the coverage limit is stated', () => {
    for (const t of all) { expect(JARGON.test(t), t).toBe(false); for (const sn of t.split(/(?<=[.!?])\s+/)) expect(sn.split(/\s+/).length, sn).toBeLessThanOrEqual(32); expect(findProhibitedClaims(t).map((f) => f.rule), t).toEqual([]); }
    expect(FIRST_RUN_DISCLOSURE.limits.join(' ')).toMatch(/does not verify that every project on a site was read/);
  });
  it('the kinds listed are exactly the coverage kinds the collection reads, in order', () => { expect(FIRST_COLLECTION_KINDS.map((k) => k.kind)).toEqual([...COVERAGE_DATASETS]); });
  it('readiness details are plain and never say READABLE for an unknown or malformed row', () => {
    for (const d of buildDatasetReadiness([{ kind: 'accounts', state: 'PARTIAL', freshness: 'STALE', reason: null }, { kind: 'projects', state: 'FAILED', freshness: 'FRESH', reason: 'x' }, { kind: 'projectRoles', state: 'UNKNOWN', freshness: 'UNAVAILABLE', reason: 'NOT_COLLECTED' }, { kind: 'permissionSchemes', state: 'COMPLETE', freshness: 'CARRIED_FORWARD', reason: null }])) {
      expect(JARGON.test(d.detail + d.label), d.kind).toBe(false); expect(findProhibitedClaims(d.detail).map((f) => f.rule)).toEqual([]);
    }
  });
});
