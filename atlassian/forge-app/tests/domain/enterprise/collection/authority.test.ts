/** S1: authority-labelled collection contract. Pure positive and negative controls plus one integration through the real run/manifest builders (no hosted claim). */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  COLLECTION_AUTHORITIES, deriveAuthority, parseAuthority, identityOfSealedDataset, classifyOutcome, permissionAssertion, completeAccessAssertion, disclosureDecision,
  isKnownAuthority, isPrivilegedAuthority,
} from '../../../../src/domain/enterprise/collection/authority';
import { planCollection } from '../../../../src/domain/enterprise/collection/planner';
import { collectionStatusView } from '../../../../src/domain/enterprise/collection/status';
import { defaultStalenessRules } from '../../../../src/domain/enterprise/collection/planner';
import { coverageRecordsOfRun } from '../../../../src/infra/enterprise/collectionEvaluation';
import { buildChunks, buildManifest, deriveDatasetId } from '../../../../src/domain/enterprise/shardedEvidence';
import { buildRunManifest, runManifestKey } from '../../../../src/domain/enterprise/runManifest';
import { manifestKey } from '../../../../src/domain/enterprise/storageKeys';
import { customSpec } from '../../../support/scale/index.mts';
import { makeRuntime } from '../runtime/support/runtimeRig.mts';

describe('S1 authority derivation (trusted context only)', () => {
  it('labels app, administrator-initiated user and scheduled collection', () => {
    expect(deriveAuthority({ contextKind: 'SCHEDULED_APP', identity: 'asApp' })).toBe('APP_SCHEDULED');
    expect(deriveAuthority({ contextKind: 'ADMIN_INITIATED', identity: 'asApp' })).toBe('APP_IN_ADMIN_RUN');
    expect(deriveAuthority({ contextKind: 'ADMIN_INITIATED', identity: 'asUser', adminGateVerified: true })).toBe('ADMIN_INITIATED_USER');
  });
  it('a user identity without the verified administrator gate is INVOKING_USER_UNVERIFIED, never an administrator label', () => {
    for (const g of [undefined, false, 'true', 1, null, {}]) expect(deriveAuthority({ contextKind: 'ADMIN_INITIATED', identity: 'asUser', adminGateVerified: g })).toBe('INVOKING_USER_UNVERIFIED');
  });
  it('scheduled execution cannot impersonate a user: asUser in a scheduled context is untrusted even with a claimed gate', () => {
    expect(deriveAuthority({ contextKind: 'SCHEDULED_APP', identity: 'asUser', adminGateVerified: true })).toBe('LEGACY_UNKNOWN');
  });
  it('forged or malformed inputs fail to LEGACY_UNKNOWN; extra caller properties are ignored', () => {
    const forged = { contextKind: 'SCHEDULED_APP', identity: 'asApp', authority: 'ADMIN_INITIATED_USER', claimedAdmin: true } as any;
    expect(deriveAuthority(forged)).toBe('APP_SCHEDULED');
    for (const bad of [null, undefined, 7, 'x', [], {}, { contextKind: 'admin_initiated', identity: 'asUser' }, { contextKind: 'ADMIN_INITIATED', identity: 'ASAPP' }]) expect(deriveAuthority(bad as any)).toBe('LEGACY_UNKNOWN');
  });
  it('parseAuthority accepts only exact members and maps everything else to LEGACY_UNKNOWN', () => {
    for (const a of COLLECTION_AUTHORITIES) expect(parseAuthority(a)).toBe(a);
    for (const bad of ['admin', 'ADMIN_INITIATED_USER ', 'admin_initiated_user', null, undefined, 1, {}, ['APP_SCHEDULED'], '__proto__', 'constructor']) expect(parseAuthority(bad)).toBe('LEGACY_UNKNOWN');
  });
  it('labels carry no identifier of a person, installation or credential', () => {
    for (const a of COLLECTION_AUTHORITIES) expect(a).toMatch(/^[A-Z_]+$/);
  });
  it('identityOfSealedDataset mirrors the planner for every collected dataset in both contexts (pin against drift)', () => {
    for (const ctx of ['ADMIN_INITIATED', 'SCHEDULED_APP'] as const) {
      const plan = planCollection({ contextKind: ctx, collectionKind: 'FULL', appReadability: { permissionSchemes: 'SUPPORTED', projectSchemeMapping: 'SUPPORTED', projectRoles: 'SUPPORTED', globalAdminGroups: 'SUPPORTED' } });
      for (const it2 of plan.items.filter((x) => x.action === 'COLLECT')) expect(identityOfSealedDataset(ctx, it2.kind), `${ctx}/${it2.kind}`).toBe(it2.identity);
    }
    expect(identityOfSealedDataset('ADMIN_INITIATED', 'unknownKind')).toBeNull();
    expect(identityOfSealedDataset('bogus', 'accounts')).toBeNull();
  });
});

describe('S1 outcomes and assertions', () => {
  it.each([
    [{ status: 200, paginationEnded: true, coverage: 'COMPLETE' }, 'VERIFIED'],
    [{ status: 200, paginationEnded: true, coverage: 'PARTIAL' }, 'PARTIAL'],
    [{ status: 200, paginationEnded: false, coverage: 'PARTIAL' }, 'PARTIAL'],
    [{ status: 200, paginationEnded: false, coverage: 'COMPLETE' }, 'PARTIAL'],
    [{ status: 200 }, 'INDETERMINATE'],
    [{ status: 401 }, 'INACCESSIBLE'], [{ status: 403 }, 'INACCESSIBLE'],
    [{ status: 404 }, 'UNSUPPORTED'], [{ status: 410 }, 'UNSUPPORTED'],
    [{ status: 412 }, 'INDETERMINATE'], [{ status: 429 }, 'INDETERMINATE'], [{ status: 500 }, 'INDETERMINATE'], [{ status: 302 }, 'INDETERMINATE'],
    [{ exception: 'AUTH_REQUIRED' }, 'INACCESSIBLE'], [{ exception: 'PLATFORM_REJECTED' }, 'INACCESSIBLE'], [{ exception: 'NOT_ALLOWED' }, 'INACCESSIBLE'],
    [{ exception: 'NETWORK' }, 'INDETERMINATE'], [{ exception: 'UNCLASSIFIED' }, 'INDETERMINATE'],
    [{ status: 'x' as any }, 'INDETERMINATE'], [null as any, 'INDETERMINATE'],
  ])('classifyOutcome %j -> %s', (inp, out) => expect(classifyOutcome(inp as any)).toBe(out));
  it('HTTP success alone never yields VERIFIED', () => { expect(classifyOutcome({ status: 200, coverage: 'COMPLETE' })).not.toBe('VERIFIED'); expect(classifyOutcome({ status: 200, paginationEnded: true })).not.toBe('VERIFIED'); });
  it('authentication or refusal can never become a denied-permission assertion', () => {
    for (const o of ['INACCESSIBLE', 'UNSUPPORTED', 'INDETERMINATE'] as const) for (const present of [false, true, null]) expect(permissionAssertion(o, present)).toBe('NOT_EVALUABLE');
    expect(permissionAssertion('VERIFIED', false)).toBe('DENIED');
    expect(permissionAssertion('VERIFIED', true)).toBe('GRANTED');
    expect(permissionAssertion('PARTIAL', false)).toBe('NOT_EVALUABLE');   // missing evidence in a partial listing is not a denial
    expect(permissionAssertion('PARTIAL', true)).toBe('GRANTED');
    expect(permissionAssertion('VERIFIED', null)).toBe('NOT_EVALUABLE');
  });
  it('complete-access assurance needs VERIFIED and a known authority', () => {
    expect(completeAccessAssertion('ADMIN_INITIATED_USER', 'VERIFIED')).toBe('ESTABLISHED');
    expect(completeAccessAssertion('APP_IN_ADMIN_RUN', 'VERIFIED')).toBe('ESTABLISHED');
    for (const o of ['PARTIAL', 'INACCESSIBLE', 'UNSUPPORTED', 'INDETERMINATE'] as const) expect(completeAccessAssertion('ADMIN_INITIATED_USER', o)).toBe('NOT_ESTABLISHED');
    for (const a of ['LEGACY_UNKNOWN', 'INVOKING_USER_UNVERIFIED'] as const) expect(completeAccessAssertion(a, 'VERIFIED')).toBe('NOT_ESTABLISHED');
    expect(isKnownAuthority('LEGACY_UNKNOWN')).toBe(false); expect(isPrivilegedAuthority('APP_SCHEDULED')).toBe(true); expect(isPrivilegedAuthority('LEGACY_UNKNOWN')).toBe(false);
  });
});

describe('S1 disclosure is a separate decision (a label is not a grant)', () => {
  const base = { authority: 'APP_IN_ADMIN_RUN' as const, observationSlot: 't_a', readerSlot: 't_a', readerIsVerifiedAdmin: true, sensitivity: 'SENSITIVE' as const };
  it('a verified administrator of the same installation may read privileged observations', () => { expect(disclosureDecision(base)).toEqual({ allow: true, qualified: false }); });
  it('a privileged label never authorises a non-administrator reader (every non-true admin value refused)', () => {
    for (const a of ['APP_SCHEDULED', 'APP_IN_ADMIN_RUN', 'ADMIN_INITIATED_USER'] as const) for (const v of [false, undefined, null, 'true', 1, 'UNKNOWN', {}]) expect(disclosureDecision({ ...base, authority: a, readerIsVerifiedAdmin: v })).toEqual({ allow: false, reason: 'READER_NOT_VERIFIED_ADMIN' });
  });
  it('cross-installation and cross-tenant reads are refused, including a missing slot', () => {
    for (const [o, r] of [['t_a', 't_b'], ['', ''], [null, null], [undefined, 't_a'], ['t_a', undefined]] as const) expect(disclosureDecision({ ...base, observationSlot: o as any, readerSlot: r as any })).toEqual({ allow: false, reason: 'TENANT_MISMATCH' });
  });
  it('unknown authority fails closed for sensitive disclosure; aggregates are allowed to a verified administrator only, labelled qualified', () => {
    for (const a of ['LEGACY_UNKNOWN', 'INVOKING_USER_UNVERIFIED'] as const) {
      expect(disclosureDecision({ ...base, authority: a })).toEqual({ allow: false, reason: 'AUTHORITY_UNVERIFIED' });
      expect(disclosureDecision({ ...base, authority: a, sensitivity: 'AGGREGATE' })).toEqual({ allow: true, qualified: true });
      expect(disclosureDecision({ ...base, authority: a, sensitivity: 'AGGREGATE', readerIsVerifiedAdmin: false })).toEqual({ allow: false, reason: 'READER_NOT_VERIFIED_ADMIN' });
    }
  });
  it('a malformed stored label is parsed to LEGACY_UNKNOWN and so cannot disclose sensitive data', () => {
    expect(disclosureDecision({ ...base, authority: parseAuthority('ADMIN_INITIATED_USER; DROP') })).toEqual({ allow: false, reason: 'AUTHORITY_UNVERIFIED' });
  });
});

describe('S1 integration: sealed runs are labelled from stored context, not hard-coded asApp', () => {
  const mk = async (ctx: 'ADMIN_INITIATED' | 'SCHEDULED_APP', kinds: string[]) => {
    const kv = new Map<string, unknown>(); const manifests: any[] = []; const snap = 'job_s1000001';
    for (const k of kinds) {
      const id = { datasetId: deriveDatasetId(snap, k as any), datasetKind: k, schemaVersion: 'v1' } as any;
      const b = buildChunks(id, [{ n: k }]); if (!b.ok) throw new Error(b.errors.join());
      const m = buildManifest({ dataset: id, collectionContext: ctx, coverage: { state: 'COMPLETE', reason: null, basis: 'B' } as any, jobId: snap, createdAtUtc: '2026-12-22T00:00:00.000Z', chunkRefs: b.chunks.map((c: any) => c.ref ?? c) });
      if (!m.ok) throw new Error(m.errors.join()); manifests.push(m.value); kv.set(manifestKey(id.datasetId), m.value);
    }
    const rm = buildRunManifest({ runId: snap, snapshotId: snap, createdAtUtc: '2026-12-22T00:00:00.000Z', manifests }); if (!rm.ok) throw new Error(rm.errors.join());
    kv.set(runManifestKey(snap), rm.value); return { kv: { get: async (k: string) => kv.get(k) } as any, runId: snap };
  };
  it('administrator-initiated deep datasets are planned asUser but a stored context never attests the executing principal: INVOKING_USER_UNVERIFIED (no retrospective elevation); shallow ones asApp/APP_IN_ADMIN_RUN', async () => {
    const { kv, runId } = await mk('ADMIN_INITIATED', ['accounts', 'permissionSchemes']);
    const r = await coverageRecordsOfRun(kv, runId); const by = Object.fromEntries(r.map((x) => [x.kind, x]));
    expect(by.accounts).toMatchObject({ identity: 'asApp', authority: 'APP_IN_ADMIN_RUN' });
    expect(by.permissionSchemes).toMatchObject({ identity: 'asUser', authority: 'INVOKING_USER_UNVERIFIED' });
  });
  it('scheduled datasets are asApp/APP_SCHEDULED and never carry a user label', async () => {
    const { kv, runId } = await mk('SCHEDULED_APP', ['accounts', 'projects']);
    for (const x of await coverageRecordsOfRun(kv, runId)) expect(x).toMatchObject({ identity: 'asApp', authority: 'APP_SCHEDULED' });
  });
  it('the status view does NOT surface identity or authority (no additional information reaches the administrator UI in S1)', async () => {
    const { kv, runId } = await mk('ADMIN_INITIATED', ['accounts', 'projects']);
    const records = await coverageRecordsOfRun(kv, runId); expect(records.every((r) => r.authority !== undefined)).toBe(true);
    const view = collectionStatusView({ records, rules: defaultStalenessRules(86_400_000, 7 * 86_400_000), nowMs: Date.parse('2026-12-22T01:00:00.000Z'), scheduler: null, control: null });
    expect(JSON.stringify(view)).not.toMatch(/authority|APP_IN_ADMIN_RUN|INVOKING_USER|"identity"/);
  });
  it('an unreadable or invalid run yields no records (no fabricated authority)', async () => {
    expect(await coverageRecordsOfRun({ get: async () => ({ junk: true }) } as any, 'nope_run_01')).toEqual([]);
  });
});

describe('S1 execution-contract integrity: the declared identity is the enforced principal', () => {
  const spec = customSpec('small', { name: 'rt-s1', users: 40, projects: 6, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 });
  const start = async (rt: ReturnType<typeof makeRuntime>) => rt.call('ft_startCollectionJob_v1', { clientRequestId: 'req-s1-0001', collectionKind: 'FULL' });
  it('positive control: an administrator FULL run reads permission schemes through the administrator port, never the app port', async () => {
    const rt = makeRuntime({ tenant: spec }); let appCalls = 0, adminCalls = 0;
    const app = rt.ports.jira.permissionSchemes, adm = (rt.ports.adminGrants as any).permissionSchemes;
    rt.ports.jira.permissionSchemes = (...a: any[]) => { appCalls++; return (app as any)(...a); };
    (rt.ports.adminGrants as any).permissionSchemes = (...a: any[]) => { adminCalls++; return adm(...a); };
    await start(rt);
    expect(adminCalls).toBeGreaterThan(0); expect(appCalls).toBe(0);
  });
  it('negative control: a missing administrator port never degrades silently to the app principal (the dataset FAILS, no app call is made)', async () => {
    const rt = makeRuntime({ tenant: spec }); let appCalls = 0;
    const app = rt.ports.jira.permissionSchemes; rt.ports.jira.permissionSchemes = (...a: any[]) => { appCalls++; return (app as any)(...a); };
    delete (rt.ports as any).adminGrants;
    await start(rt);
    expect(appCalls).toBe(0);
  });
});

describe('S1 static boundaries', () => {
  const src = readFileSync('src/domain/enterprise/collection/authority.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  it('the contract module is pure: no Forge, storage, network or user-API access, and no persisted identifier', () => {
    expect(src).not.toMatch(/@forge|asUser\(|asApp\(|requestJira|kvs\b|fetch\(|accountId/);
  });
  it('the scheduled and queue binding still contains no user call', () => {
    const s = readFileSync('src/infra/enterprise/collectionForge.ts', 'utf8');
    expect(s).not.toMatch(/asUser\(/);
  });
});
