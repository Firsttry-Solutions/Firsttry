/** Lane 3B: static and behavioural gates. Read-only against Jira, no ambient clock/randomness, no logging, no identifier or free text in outputs. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { containsDirectIdentifier } from '../../../../src/domain/enterprise/actorRef';
import { ACTOR_A, ACTOR_B, ITEM_1, ctx, harness, resolvedObs } from '../../../__mocks__/decisions-fixtures';
import { RAW_ACCOUNT_IDS, RAW_EMAIL } from '../../../__mocks__/enterprise-fixtures';

const DIR = join(__dirname, '../../../../src/domain/enterprise/decisions');
const files = readdirSync(DIR).filter(f => f.endsWith('.ts'));
const code = (f: string) => readFileSync(join(DIR, f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

describe('read-only against Jira and pure by construction', () => {
  it('the module set is non-empty', () => expect(files.length).toBeGreaterThanOrEqual(10));
  it.each([
    ['Jira or Forge access', /requestJira|@forge\/|\.asApp\b|\.asUser\b|\bfetch\s*\(|XMLHttpRequest|api\.fetch/],
    ['ambient clock or randomness', /Date\.now\s*\(|new Date\s*\(\s*\)|Math\.random|performance\.now|crypto\.randomUUID|randomBytes/],
    ['logging', /\bconsole\./],
    ['environment access', /process\.env|process\.stdout|process\.stderr/],
    ['HTTP write verbs', /method\s*:\s*['"](POST|PUT|PATCH|DELETE)['"]/],
    ['swallowed errors', /catch\s*(\([^)]*\))?\s*\{\s*\}/],
    ['TODO or placeholder', /\bTODO\b|\bFIXME\b|not implemented/i],
  ])('no %s in the module', (_n, re) => {
    for (const f of files) expect(code(f), f).not.toMatch(re);
  });
  it('imports stay inside the enterprise domain (no resolver, infra, collector or UI import)', () => {
    for (const f of files) for (const m of readFileSync(join(DIR, f), 'utf8').matchAll(/from '([^']+)'/g)) {
      expect(m[1], `${f}: ${m[1]}`).toMatch(/^(\.\/[A-Za-z]+|\.\.\/[A-Za-z]+|ajv|crypto)$/);
    }
  });
  it('the service API has no method that talks about Jira configuration', () => {
    const names = Object.getOwnPropertyNames(Object.getPrototypeOf(harness().svc));
    expect(names.filter(n => /jira|apply|fix|write|delete|remove/i.test(n))).toEqual([]);
  });
  it('the module has no destructive delete path for governed records (the store port has get and transact only)', () => {
    expect(code('ports.ts')).not.toMatch(/delete|remove/i);
    expect(code('memoryStore.ts')).not.toMatch(/\.delete\(|\.clear\(/);
  });
});

describe('no logging, no identifiers, no free text in outputs', () => {
  const spies = () => (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => undefined));
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  afterEach(() => vi.restoreAllMocks());

  it('a complete hostile run writes nothing to the console or stdout', async () => {
    const s = spies(); out.mockClear();
    const h = harness();
    for (const bad of [...RAW_ACCOUNT_IDS, RAW_EMAIL]) await h.decide({ justification: `Agreed with ${bad} on the call` });
    const d = await h.decide(); const a = await h.approve(d, {}, ctx(ACTOR_B));
    await h.approve(d, { outcome: 'REJECTED', reason: `Discussed with ${RAW_EMAIL}` }, ctx(ACTOR_B));
    await h.grant(d, a, { justification: `Owner ${RAW_EMAIL} agreed` });
    await h.verify(resolvedObs());
    await h.svc.queryHistory(ctx(), ITEM_1, { cursor: null, limit: 10 });
    for (const sp of s) expect(sp).not.toHaveBeenCalled();
    expect(out).not.toHaveBeenCalled();
  });
  it('refused hostile input leaves no trace in storage, results or audit events', async () => {
    const h = harness();
    const results = [];
    for (const bad of [...RAW_ACCOUNT_IDS, RAW_EMAIL]) results.push(await h.decide({ justification: `Agreed with ${bad} on the call` }));
    results.push(await h.plan({ ownerSlot: RAW_EMAIL }));
    for (const r of results) expect(r.status).toBe('REFUSED');
    const text = JSON.stringify(results);
    for (const bad of [...RAW_ACCOUNT_IDS, RAW_EMAIL]) expect(text).not.toContain(bad);
    expect(h.store.keys()).toEqual([]);
  });
  it('audit events carry no justification, no free text and no raw identifier; stored values contain no identifier shapes', async () => {
    const h = harness();
    const text = 'Confidential business reason that must not be logged anywhere.';
    const d = await h.decide({ justification: text }); const a = await h.approve(d);
    const e = await h.grant(d, a, { justification: text });
    const audits = JSON.stringify([d.audit, a.audit, e.audit]);
    expect(audits).not.toContain(text);
    for (const raw of Object.values(h.store.snapshot())) {
      const rec = JSON.parse(raw.value);
      delete rec.actor;                                    // the pseudonym is the one approved identity form and lives only in `actor`
      expect(containsDirectIdentifier(JSON.stringify(rec))).toBe(false);
    }
    expect(audits).not.toMatch(/acct-|accountId|@/);
    expect(ACTOR_A.ref).toMatch(/^ap1_/);
  });
  it('decision records never contain a project key or display name field', async () => {
    const h = harness();
    const d = await h.decide();
    expect(Object.keys(d.primary!.payload).sort()).not.toEqual(expect.arrayContaining(['projectKey']));
    expect(JSON.stringify(d.primary)).not.toMatch(/projectKey|displayName|emailAddress|accountId/);
  });
});
