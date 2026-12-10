/**
 * WS6 (XP22, rank 2) Bitbucket Cloud workspace-permission MAPPER over fake fixtures. FIXTURE CONTRACT ONLY: no platform support is claimed, no listing or licensing path exists
 * (informational-listing-only for Bitbucket Forge apps: priv/xplat/bitbucket_cloud_feasibility.md section 7, gate G-BB).
 *
 * Three documented payload families (Bitbucket Cloud REST v2; docs https://developer.atlassian.com/cloud/bitbucket/rest/ , dedicated scopes read:workspace:bitbucket, read:repository:bitbucket,
 * read:permission:bitbucket per the research note; the API pages were NOT re-fetched in this session: the fetch returned a title-only page, so every field below is UNVERIFIED against the live docs):
 *   WORKSPACE_MEMBERSHIPS    GET /2.0/workspaces/{workspace}/permissions                       values[{type:'workspace_membership', permission:'owner'|'collaborator'|'member', user:{type:'user',uuid,...}, workspace:{type:'workspace',uuid,slug}}]
 *   WORKSPACE_REPOSITORIES   GET /2.0/workspaces/{workspace}/permissions/repositories           values[{type:'repository_permission', permission:'admin'|'write'|'read', user, repository:{type:'repository',uuid,full_name}}]
 *   REPOSITORY               GET /2.0/workspaces/{workspace}/permissions/repositories/{repo_slug}   same record type, one repository
 * Documented limitation (research note, quoted from the docs): "Permissions returned are effective permissions: the highest level of permission the user has. This does not distinguish between
 * direct and indirect (group) privileges." Therefore EVERY grant mapped here carries `source: 'UNKNOWN'`; the mapper has no path that yields DIRECT, GROUP or INHERITED (hostile-tested).
 * Privacy: only the platform-qualified pseudonym of the user's uuid is kept; display_name, nickname, account_id, links and e-mail are never copied.
 */
import { derivePlatformActor, makeResourceRef, type Coverage } from '../contracts';
import type { ActorHmac } from '../../enterprise/actorRef';
import type { GrantMapResult, NormalisedGrant } from '../normalised';
import { ownField as own, sortGrants } from '../normalised';

export const BITBUCKET_PAYLOAD_KINDS = ['WORKSPACE_MEMBERSHIPS', 'WORKSPACE_REPOSITORIES', 'REPOSITORY'] as const;
export type BitbucketPayloadKind = (typeof BITBUCKET_PAYLOAD_KINDS)[number];
const LEVELS: Record<BitbucketPayloadKind, readonly string[]> = { WORKSPACE_MEMBERSHIPS: ['owner', 'collaborator', 'member'], WORKSPACE_REPOSITORIES: ['admin', 'write', 'read'], REPOSITORY: ['admin', 'write', 'read'] };
export const BITBUCKET_MAX_RECORDS = 10_000;
export interface BitbucketMapContext { readonly workspace: string; readonly nowUtc: string; readonly hmac: ActorHmac }
const idStr = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 200 && /^[A-Za-z0-9{}_.:-]+$/.test(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function mapBitbucketPermissions(kind: BitbucketPayloadKind, body: unknown, c: BitbucketMapContext): GrantMapResult {
  if (!BITBUCKET_PAYLOAD_KINDS.includes(kind)) throw new Error('PAYLOAD_KIND_INVALID');
  const values = own(body, 'values');
  if (!Array.isArray(values)) return { grants: [], skipped: 0, coverage: 'FAILED', reasons: ['PAGE_SHAPE_INVALID'] };
  const reasons = new Set<string>(); const grants: NormalisedGrant[] = []; let skipped = 0;
  const rows = values.length > BITBUCKET_MAX_RECORDS ? (reasons.add('RECORD_LIMIT_REACHED'), values.slice(0, BITBUCKET_MAX_RECORDS)) : values;
  const wsRes = makeResourceRef('BITBUCKET_CLOUD', c.workspace, 'CONTAINER', 'bitbucket.workspace', c.workspace, null);
  for (const r of rows) {
    const o = obj(r); const u = obj(own(o, 'user')); const uuid = idStr(own(u, 'uuid')); const perm = own(o, 'permission');
    if (!o || !uuid || typeof perm !== 'string' || !LEVELS[kind].includes(perm)) { skipped++; continue; }
    let resource = wsRes;
    if (kind !== 'WORKSPACE_MEMBERSHIPS') {
      const repo = obj(own(o, 'repository')); const rid = idStr(own(repo, 'uuid'));
      if (!rid) { skipped++; continue; }
      resource = makeResourceRef('BITBUCKET_CLOUD', c.workspace, 'CONTAINER', 'bitbucket.repository', rid, own(repo, 'full_name'));
    }
    grants.push(Object.freeze({ platform: 'BITBUCKET_CLOUD', principal: derivePlatformActor('BITBUCKET_CLOUD', c.workspace, uuid, c.hmac), resource, effectiveLevel: perm, source: 'UNKNOWN', activation: 'NOT_APPLICABLE', dataset: kind.toLowerCase(), observedAtUtc: c.nowUtc, coverage: 'COMPLETE' as Coverage }));
  }
  if (skipped) reasons.add('RECORDS_SKIPPED_MALFORMED');
  const next = own(body, 'next'); if (next !== undefined && next !== null) reasons.add('MORE_PAGES_NOT_FETCHED');
  const coverage: Coverage = reasons.size === 0 ? 'COMPLETE' : grants.length > 0 || skipped === 0 ? 'PARTIAL' : 'FAILED';
  const out = sortGrants(grants).map((g) => (coverage === 'COMPLETE' ? g : { ...g, coverage }));
  return { grants: out, skipped, coverage, reasons: [...reasons].sort() };
}
