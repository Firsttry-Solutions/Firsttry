/**
 * STAGING ACCEPTANCE HARNESS. TEMPORARY. This file exists ONLY on the branch harness/staging-acceptance-v1 and in the throw-away staging build made
 * from it. It is never part of the commercial release artifact: the release candidate is a different commit with a different asset digest,
 * and a test on the release branch (tests/migration/no_fixture_in_release.test.ts) fails if any of this code appears there.
 *
 * What it is: a static (no-egress) web trigger that calls the REAL production handlers (collection, deletion, seeder, lease) so that hosted
 * storage behaviour can be accepted without a browser. It contains no business logic of its own.
 *
 * Authentication and scope (each check is fail-closed; a failed check returns the static "denied" output and logs only a reason code):
 *   1. FT_HARNESS_ENABLED must equal "true" (kill switch: an encrypted Forge variable on the staging environment only).
 *   2. The Authorization header must carry the bearer token held in the encrypted Forge variable FT_HARNESS_TOKEN (compared as SHA-256
 *      digests in constant time). No secret is embedded in the code, the manifest or any log.
 *   3. The invocation must run in the STAGING environment and in the one authorised installation.
 *   4. The operation must be on the allow-list below. Nothing accepts arbitrary keys, paths or code.
 *
 * Identity limit (stated, not hidden): a web trigger has no user principal. Deletion is exercised with the fixed synthetic actor
 * "harness:app-context", so these runs verify storage and protocol behaviour in APP CONTEXT. They do NOT verify genuine Jira administrator
 * authorisation, which remains verified by the local authorisation tests and, in the hosted product, only by an authenticated administrator.
 * Results go to the Forge log as structured JSON (marker [FT_HARNESS_RESULT]); the static response only says accepted or denied.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import * as forgeApi from '@forge/api';
import { storage } from '@forge/api';

/** getAppContext exists at runtime in @forge/api 7 but is missing from this repository's type shim; absence fails closed in authorise(). */
const getAppContext = (): any => (forgeApi as any).getAppContext();
import { kvs, WhereConditions } from '@forge/kvs';
import { BACKEND_BUILD_SHA } from './build/backend_build';
import { handler as collectHandler, buildPhase1ChainPayload } from './resolvers/ft_runAccessIntelligence_v1';
import { handler as deleteHandler } from './resolvers/ft_deleteSnapshots_v1';
import { handler as seedHandler } from './resolvers/ft_seedFixture_v1';
import { appendToChain as legacyAppendToChain, HASH_CHAIN_STORAGE_KEY } from './governance/legacy_hashChain_92c76b1c';
import { SCAN_LOCK_ENTITY, SCAN_LOCK_ID, acquireLock, releaseLock } from './infra/kvlock';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY } from './governance/hashChain';

export const AUTHORISED_INSTALLATION = 'cf272e94-034b-4d95-87b1-8fcc8a5a5bf6';
export const HARNESS_ACTOR = 'harness:app-context';
const TOKEN_KEY = 'ft:harness:token';
export const OPS = ['identity', 'legacy_write', 'collect', 'seed', 'delete_preview', 'delete_confirm', 'delete_continue', 'lease_plant_expired', 'lease_takeover_stale_release', 'lease_state', 'inspect'] as const;
type Op = typeof OPS[number];

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();
const log = (o: Record<string, unknown>) => console.log('[FT_HARNESS_RESULT]', JSON.stringify(o));
const out = (key: 'accepted' | 'denied') => ({ outputKey: key });
const denied = (reason: string) => { console.log('[FT_HARNESS_DENIED]', JSON.stringify({ reason })); return out('denied'); };

/** Strips anything that could be a credential or a confirmation secret before a result is logged. */
function safe(v: any): any {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 20).map(safe);
  const r: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) r[k] = /token|secret|authorization/i.test(k) ? '[redacted]' : safe(x);
  return r;
}

export function authorise(request: any, env: Record<string, string | undefined>, ctx: { environmentType?: string; installationAri?: string }): string | null {
  if (env.FT_HARNESS_ENABLED !== 'true') return 'DISABLED';
  const expected = env.FT_HARNESS_TOKEN;
  if (!expected || expected.length < 32) return 'NOT_CONFIGURED';
  if (String(request?.method).toUpperCase() !== 'POST') return 'BAD_METHOD';
  const h = request?.headers ?? {};
  // Exactly one Authorization header carrying exactly one value: a duplicated header (any casing) or a comma-joined list is refused.
  const names = Object.keys(h).filter((k) => k.toLowerCase() === 'authorization');
  if (names.length === 0) return 'NO_BEARER';
  if (names.length !== 1) return 'DUPLICATE_AUTH';
  const raw = h[names[0]];
  if (Array.isArray(raw) && raw.length !== 1) return 'DUPLICATE_AUTH';
  const given = Array.isArray(raw) ? raw[0] : raw;
  if (typeof given !== 'string' || !given.startsWith('Bearer ')) return 'NO_BEARER';
  if (given.includes(',')) return 'DUPLICATE_AUTH';
  if (!timingSafeEqual(digest(given.slice(7)), digest(expected))) return 'BAD_TOKEN';
  if (String(ctx.environmentType).toUpperCase() !== 'STAGING') return 'NOT_STAGING';
  if (!String(ctx.installationAri ?? '').endsWith('/' + AUTHORISED_INSTALLATION)) return 'WRONG_INSTALLATION';
  return null;
}

const TOP_KEYS = new Set(['op', 'args', 'tag']);
const ARG_KEYS: Record<Op, string[]> = { identity: [], legacy_write: ['count'], collect: [], seed: ['count'], delete_preview: [], delete_confirm: [], delete_continue: [], lease_plant_expired: [], lease_takeover_stale_release: [], lease_state: [], inspect: [] };
/** Strict request validation (after authentication): unknown operations, unexpected top-level or argument keys, and out-of-range counts are refused. */
export function validateBody(body: any): { op: Op; args: any; tag: string } | string {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return 'BAD_BODY';
  for (const k of Object.keys(body)) if (!TOP_KEYS.has(k)) return 'UNEXPECTED_PARAMETER';
  if (!OPS.includes(body.op)) return 'UNKNOWN_OP';
  const op = body.op as Op;
  const args = body.args === undefined ? {} : body.args;
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return 'BAD_BODY';
  for (const k of Object.keys(args)) if (!ARG_KEYS[op].includes(k)) return 'UNEXPECTED_PARAMETER';
  if (op === 'seed' && !(Number.isInteger(args.count) && args.count >= 1 && args.count <= 40)) return 'BAD_ARGUMENT';
  if (op === 'legacy_write' && args.count !== undefined && !(Number.isInteger(args.count) && args.count >= 1 && args.count <= 5)) return 'BAD_ARGUMENT';
  const tag = body.tag === undefined ? '' : body.tag;
  if (typeof tag !== 'string' || !/^[A-Za-z0-9_.-]{0,40}$/.test(tag)) return 'BAD_ARGUMENT';
  return { op, args, tag };
}

async function run(op: Op, a: any): Promise<unknown> {
  switch (op) {
    case 'identity': {
      const c: any = getAppContext();
      return { build: BACKEND_BUILD_SHA, environmentType: c.environmentType, installation: String(c.installationAri).split('/').pop(), appVersion: c.appVersion, moduleKey: c.moduleKey };
    }
    case 'legacy_write': {
      // Genuine legacy storage API writes: the verbatim hash-chain module of commit 92c76b1c (storage.set of the single-record chain) plus one
      // legacy snapshot record written the same way. The payloads are synthetic.
      const n = Number.isInteger(a?.count) && a.count >= 1 && a.count <= 5 ? a.count : 1;
      const written: string[] = [];
      for (let i = 0; i < n; i++) {
        const createdUtc = new Date().toISOString();
        const canonicalHash = createHash('sha256').update('harness-legacy:' + createdUtc + ':' + i).digest('hex');
        const payload = buildPhase1ChainPayload({ siteId: 'staging-harness-legacy', generatedUtc: createdUtc, totalUsers: 0, activeUsers: 0, externalUsers: 0, globalAdminCount: 0, publicProjectCount: 0, toxicFindingCount: 0, riskScore: 0, canonicalHash } as any);
        const entry = await legacyAppendToChain(payload, createdUtc);
        const key = 'ft:snapshot:governance:legacy-harness-' + Date.now() + '-' + i;
        await storage.set(key, { snapshotId: key, synthetic: true, createdAtUtc: createdUtc, canonicalHash });
        written.push(String((entry as any)?.chainIndex ?? i));
      }
      const chain: any = await storage.get(HASH_CHAIN_STORAGE_KEY);
      return { wroteLegacy: n, legacyChainEntries: Array.isArray(chain?.entries) ? chain.entries.length : null, indexes: written };
    }
    case 'collect': return collectHandler({ correlationId: 'harness', context: { accountId: HARNESS_ACTOR } });
    case 'seed': return seedHandler({ payload: { count: a?.count }, context: { accountId: HARNESS_ACTOR } });
    case 'delete_preview': {
      const r: any = await deleteHandler({ payload: { action: 'PREVIEW' }, context: { accountId: HARNESS_ACTOR } });
      if (r?.confirmationToken) await kvs.set(TOKEN_KEY, { token: r.confirmationToken, atMs: Date.now() }, { ttl: { unit: 'MINUTES', value: 60 } });
      return r;
    }
    case 'delete_confirm': {
      const t: any = await kvs.get(TOKEN_KEY);
      if (!t?.token) return { ok: false, status: 'NO_STORED_TOKEN' };
      return deleteHandler({ payload: { action: 'CONFIRM', confirmationToken: t.token, typedConfirmation: 'DELETE' }, context: { accountId: HARNESS_ACTOR } });
    }
    case 'delete_continue': return deleteHandler({ payload: { action: 'CONTINUE' }, context: { accountId: HARNESS_ACTOR } });
    case 'lease_plant_expired': {
      // Stand-in for a holder that died: an already-expired lease record. The next acquisition must take it over (compare-and-swap).
      const now = Date.now();
      await (kvs as any).entity(SCAN_LOCK_ENTITY).set(SCAN_LOCK_ID, { owner: 'harness-dead-holder', generation: 41, acquiredAt: now - 600_000, expiresAt: now - 480_000, purpose: 'harness' });
      return { planted: true };
    }
    case 'lease_takeover_stale_release': {
      // Real lease code only: plant an expired lease held by a dead owner, take it over, prove the dead owner can no longer release it, then release as the real owner.
      const ent = (kvs as any).entity(SCAN_LOCK_ENTITY);
      const now = Date.now();
      const before: any = await ent.get(SCAN_LOCK_ID);
      if (before) return { skipped: true, reason: 'A lease record already exists', lease: before };
      await ent.set(SCAN_LOCK_ID, { owner: 'harness-dead-holder', generation: 41, acquiredAt: now - 600_000, expiresAt: now - 480_000, purpose: 'harness' });
      const taken: any = await acquireLock('harness-takeover');
      const mid: any = await ent.get(SCAN_LOCK_ID);
      const staleReleased = await releaseLock('harness-dead-holder');
      const afterStale: any = await ent.get(SCAN_LOCK_ID);
      const ownerReleased = taken?.acquired === true ? await releaseLock(taken.owner) : false;
      const end: any = await ent.get(SCAN_LOCK_ID);
      return { takeover: { acquired: taken?.acquired, generation: taken?.generation }, ownerAfterTakeover: mid?.owner === taken?.owner, generationAfterTakeover: mid?.generation, staleOwnerReleased: staleReleased, leaseKeptAfterStaleRelease: afterStale?.owner === taken?.owner, ownerReleased, leaseAfterOwnerRelease: end ?? null };
    }
    case 'lease_state': return { lease: await (kvs as any).entity(SCAN_LOCK_ENTITY).get(SCAN_LOCK_ID) ?? null };
    case 'inspect': {
      const counts: Record<string, number> = {};
      for (const prefix of ['ft:snapshot:', CHAIN_ENTRY_PREFIX, 'ft:delete:']) {
        let n = 0; let cursor: string | undefined;
        for (let i = 0; i < 80; i++) {
          let q: any = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(50);
          if (cursor) q = q.cursor(cursor);
          const page: any = await q.getMany();
          n += page.results?.length ?? 0; cursor = page.nextCursor; if (!cursor) break;
        }
        counts[prefix] = n;
      }
      const head: any = await kvs.get(CHAIN_HEAD_KEY);
      const legacyChain: any = await storage.get(HASH_CHAIN_STORAGE_KEY);
      return { counts, headLastIndex: head?.lastIndex ?? null, legacyChainPresent: legacyChain != null };
    }
  }
}

export const handler = async (request: any): Promise<{ outputKey: 'accepted' | 'denied' }> => {
  let ctx: any = {};
  try { ctx = getAppContext(); } catch { /* no runtime context: authorise() refuses */ }
  const why = authorise(request, process.env as any, ctx);
  if (why) return denied(why);
  let body: any;
  try { body = JSON.parse(request?.body ?? '{}'); } catch { return denied('BAD_BODY'); }
  const v = validateBody(body);
  if (typeof v === 'string') return denied(v);
  const { op, args, tag } = v;
  const startedMs = Date.now();
  try {
    const result = await run(op, args);
    log({ op, ok: true, tag, ms: Date.now() - startedMs, result: safe(result) });
  } catch (e: any) {
    log({ op, ok: false, tag, ms: Date.now() - startedMs, error: String(e?.message ?? e).slice(0, 300) });
  }
  return out('accepted');
};

