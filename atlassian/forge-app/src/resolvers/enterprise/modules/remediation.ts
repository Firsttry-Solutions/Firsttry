/**
 * Enterprise resolver module `remediation` (R72): read-only discovery and reuse of EXISTING corrective Jira tasks for a finding, made reachable.
 *
 *   ft_remDiscover_v1     VIEW_CAMPAIGNS    (ADMIN_LICENSED, feature REMEDIATION_DISCOVERY)  candidates, linked task, progress     administrator or a delegated AUDITOR
 *   ft_remRefresh_v1      VIEW_CAMPAIGNS    (ADMIN_LICENSED, feature REMEDIATION_DISCOVERY)  progress + fresh comparable evidence    administrator or a delegated AUDITOR
 *   ft_remConfirmLink_v1  MANAGE_REMEDIATION (ADMIN_LICENSED, feature REMEDIATION_TRACKING) a human confirms a suggested task       administrator or a delegated REMEDIATION_MANAGER
 *   ft_remRejectLink_v1   MANAGE_REMEDIATION (ADMIN_LICENSED, feature REMEDIATION_TRACKING) a human rejects the current link        administrator or a delegated REMEDIATION_MANAGER
 *
 * Authority is exactly the decisions module's: the ONE sealed AuthContext the central guard issued for this invocation (call.auth / call.verifier; administrator or a delegate holding
 * the role slot); the handler never probes again and the payload carries no actor, role, capability or licence (strict readers refuse unknown fields).
 * Jira is read ONLY as the invoking user (`asUser`, read:jira-work): there is no asApp path and no write call. The Forge binding is loaded lazily and is not reachable from the scheduled
 * or queue entries. Stored data holds ids and status snapshots only; every display re-reads the issue as the CURRENT viewer (see remediationDiscovery/service.ts).
 * Ports not wired (`governance`, `campaigns`) make a handler throw ENTERPRISE_ADAPTER_NOT_WIRED:<port> (the guard turns it into the error envelope).
 */
import { attributionRefusal } from '../../../domain/enterprise/actionAttribution';
import type { EnterpriseCall, EnterpriseDeps, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { isoFromMs, loadLedger, currentDecision } from '../../../domain/enterprise/decisions';
import { parseManifest, parseShard, priorityEntryOf, priorityManifestKey, priorityShardKey, PRIORITY_SHARD_SIZE } from '../../../domain/enterprise/campaigns/priorityIndex';
import { LIMITS, RemediationDiscoveryService, ledgerKey, scopedSubjectKey, SECTION_DISPLAY_ORDER, SECTION_TEXT, buildRemediationDisplay, describeLimits, describeListCoverage, type FindingContext, type FindingTaskView, type IssueDiscoveryPort, type ListedFinding, type ListIndexEntry, type Outcome } from '../../../domain/enterprise/remediationDiscovery';
import { createOutcomeEvidencePort, createReviewItemPort, loadItemRecord, type CampaignRecordReader, loadCampaignRecord, INDEX_KEY, SNAPSHOT_KEY } from '../../../infra/enterprise/decisionPorts';
import { CAMPAIGN_HEAD_PREFIX } from '../../../domain/enterprise/campaigns/service';
import { campaignPayloadOf } from '../../../domain/enterprise/campaigns/payloads';
import { itemPayloadOf } from '../../../domain/enterprise/campaigns/payloads';
import { DEFAULT_DECISION_CONFIG } from '../../../domain/enterprise/decisions';
import type { ViewerIssueReader } from '../../../infra/enterprise/remediationIssueReader';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';
import { actorLogLabel } from '../../../domain/enterprise/actorRef';
import type { Attestor } from '../../../domain/enterprise/remediationHistory';
import { buildActorLink } from '../../../domain/enterprise/actorLink';
import { createActorLinkStore } from '../../../infra/enterprise/actorLinkStore';
import { persistenceStillAllowed } from '../../../infra/enterprise/identityConsentStore';
import { readHumanVerificationList, type HumanVerificationItem } from '../../../infra/enterprise/autoVerificationStep';
import { latestCommittedRun } from '../../../infra/enterprise/pumpMaintenance';
import { currentVerificationPolicy } from '../../../infra/enterprise/verificationPolicy';
import { resolveVerificationPolicy } from '../../../infra/enterprise/customerVerificationPolicy';
import { policySummary } from '../../../domain/enterprise/verificationPolicy';
import { findingScopeOf, resourceTermsOf, remediationSubjectOf } from '../../../infra/enterprise/remediationSubject';
export { remediationSubjectOf };
import { createCorrectiveLinkPort } from '../../../infra/enterprise/correctiveLinkPort';

type Envelope = Record<string, unknown>;
const plain = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v)) ? (v as Record<string, unknown>) : null);
const unwired = (port: string): never => { throw new Error(`ENTERPRISE_ADAPTER_NOT_WIRED:${port}`); };
const LIST_VIEW_REQUESTS = LIMITS.LIST_VIEW_REQUESTS;
/**
 * Request-scoped read-through memo of campaign/item record READS (one invocation): the index, the review item port, the finding context and the scope all read the same few records, and each
 * key is fetched from storage once. Never shared across invocations; writes do not go through this reader (the campaign reader is read-only).
 */
function readThrough(r: CampaignRecordReader): CampaignRecordReader {
  const seen = new Map<string, Promise<string | null>>();
  return { get: (key) => { let p = seen.get(key); if (!p) { p = r.get(key); seen.set(key, p); p.catch(() => seen.delete(key)); } return p; }, listKeys: (prefix, cursor, limit) => r.listKeys(prefix, cursor, limit) };
}
/** Item records read in parallel while building the cheap index (bounded fan-out). */
const INDEX_CHUNK = 25;

/** Production provider for the viewer-authority Jira reader of ONE invocation (a fresh governor and request budget per call). Tests inject a fake. */
export type RemediationJiraProvider = (request: unknown, deps: EnterpriseDeps, opts?: { maxRequests?: number }) => ViewerIssueReader;
export function forgeRemediationJira(): RemediationJiraProvider {
  return (_request, deps, opts) => {
    // loaded lazily: the module file itself imports nothing from Forge, and the scheduled / queue entries never reach this
    const r = require('../../../infra/enterprise/remediationIssueReader') as typeof import('../../../infra/enterprise/remediationIssueReader');
    const q = require('../../../domain/enterprise/collection/quotaGovernor') as typeof import('../../../domain/enterprise/collection/quotaGovernor');
    const gov = new q.QuotaGovernor({ clock: deps.clock, sleep: (ms) => new Promise((res) => setTimeout(res, Math.min(ms, 2_000))), random: Math.random, installationKey: 'remediation-view', hourlyPointCap: 150 });
    return r.viewerIssueReader(r.forgeViewerRequest(), gov, opts);
  };
}

/** Binds a person's pseudonym to a history event: the erasable actor link (create-only, written BEFORE the event so a crash leaves an orphan link, never an unbound event) and its secret nonce. */
function actorAttestor(d: EnterpriseDeps): Attestor {
  return {
    async bind(recordId, actor) {
      if (actor.kind !== 'PSEUDONYM' || actor.ref === null) return null;
      if (!(await persistenceStillAllowed(d))) return null;   // R76 IDENT: consent withdrawn after authorisation: no link is written, the event is refused (nothing recorded)
      const links = createActorLinkStore(d.kv); const l = buildActorLink(recordId, actor, d.sealer().seal(`actlink-nonce:v1|${recordId}`).slice(0, 32)); if (!l) return null;
      if ((await links.put(l)) === 'CREATED') return l.nonce;
      const cur = await links.get(recordId);   // a retry after a crash: the first link (and its nonce) stands, but only for the same pseudonym
      return cur && cur.actorRef === actor.ref ? cur.nonce : null;
    },
  };
}

export function createRemediationModule(provider: RemediationJiraProvider = (r, d, o) => forgeRemediationJira()(r, d, o), opts: { emitAudit?: (events: readonly AuditEvent[]) => void; onReevaluation?: (triggers: readonly string[], itemId: string) => void } = {}): EnterpriseResolverModule {
  const emit = opts.emitAudit ?? ((events: readonly AuditEvent[]) => { for (const e of events) console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef, actor: actorLogLabel(e.actor) })); });
  const stamp = (d: EnterpriseDeps) => isoFromMs(d.clock.nowMs());
  const refuse = (d: EnterpriseDeps, code: string, reasons: string[] = []): Envelope => ({ ok: false, code, message: code, reasons, generatedAtUtc: stamp(d) });

  /** The CURRENT campaign: the newest-evidence ACTIVE (else CLOSING) campaign. Storage reads only. */
  async function currentCampaign(campaigns: NonNullable<EnterpriseDeps['campaigns']>) {
    let best: { rank: number; at: string; payload: ReturnType<typeof campaignPayloadOf> } | null = null; let cursor: string | null = null;
    for (let n = 0; n < 2; n++) {
      const page = await campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, cursor, 50);
      for (const k of page.keys) {
        const rec = await loadCampaignRecord(campaigns, k.slice(k.lastIndexOf(':') + 1)); if (!rec) continue;
        const pl = campaignPayloadOf(rec); const rank = pl.status === 'ACTIVE' ? 2 : pl.status === 'CLOSING' ? 1 : 0; if (rank === 0) continue;
        if (!best || rank > best.rank || (rank === best.rank && pl.evidence.collectedAtUtc > best.at)) best = { rank, at: pl.evidence.collectedAtUtc, payload: pl };
      }
      if (page.next === null) break; cursor = page.next;
    }
    return best?.payload ?? null;
  }
  function build(d: EnterpriseDeps, request: unknown, call: EnterpriseCall, opts: { maxRequests?: number } = {}) {
    if (!call.auth || !call.verifier) throw new Error('ENTERPRISE_AUTHORITY_MISSING');   // never mint an own context: only the central guard issues authority
    const governance = d.governance ?? unwired('governance'); const campaigns = readThrough(d.campaigns ?? unwired('campaigns'));
    const reader = provider(request, d, opts);
    const items = createReviewItemPort(campaigns);
    const hints = new Map<string, ListIndexEntry>();   // ordering data from this request's index, reused by hydrate (no second item-record read)
    const ctxOf = async (item: { reviewItemId: string; projectId: string; observedIn: { collectedAtUtc: string } }): Promise<FindingContext> => {
      const key = await reader.projectKey(item.projectId);
      let terms: string[] = key ? [key] : [];
      const rec = await loadItemRecord(campaigns, item.reviewItemId);
      if (rec) terms = [...terms, ...resourceTermsOf(itemPayloadOf(rec).evidenceSupport as { [k: string]: unknown })];
      const at = Date.parse(item.observedIn.collectedAtUtc);
      return { projectKey: key, resourceTerms: terms, observedAtMs: Number.isFinite(at) ? at : null };
    };
    const svc = new RemediationDiscoveryService({
      store: governance, clock: d.clock, auth: call.verifier, reviewItems: items, evidence: createOutcomeEvidencePort({ kv: d.kv, clock: d.clock }),
      issues: reader as IssueDiscoveryPort, findingTitle: (id) => id.replace(/[_.-]+/g, ' ').toLowerCase(), verificationMaxAgeMs: DEFAULT_DECISION_CONFIG.verificationMaxAgeMs,
      findingContext: (item) => ctxOf(item),
      // R75: material link events (link, reject, recurrence) are anchored in the formal REMEDIATION lineage in the SAME transaction as the state; the pump heals any divergence
      attest: actorAttestor(d), identityPersisted: () => !!call.attribution && call.attribution.persistable,
      // continuity: the affected resources (never the project key or a withheld label) scope the finding across campaigns
      // LIMIT (stated): the stored evidence holds resource NAMES only (no group/role ids), so a renamed group or role is a different scope; item type and permission are part of the identity.
      findingScope: (item) => findingScopeOf(campaigns, item.reviewItemId),
      // R75: a CHEAP index (item records only: no campaign record, ledger or Jira) is ordered and paginated by the service; `hydrate` loads review item + decision state for ONE page's rows.
      findingList: {
        async index() {
          const c = await currentCampaign(campaigns); if (!c) return { campaignId: null, entries: [], campaignItems: 0, unreadable: 0, truncated: false };
          const ids = c.itemRecordIds.slice(0, LIMITS.LIST_MAX_SCAN); const entries: ListIndexEntry[] = []; let unreadable = 0;
          // R76: the incrementally maintained priority index first (one read per 25 items); a chunk whose shard is absent, corrupt or for another item set (a campaign created before the index existed) falls back to its item records
          // R76c: the index is used only once the campaign's manifest (written LAST, after every shard verified) is valid for this campaign, item set and item count; until then (a campaign created before the
          // index, or backfill in progress or interrupted) every chunk is read from the item records. A campaign beyond the scan cap is never sealed for its tail, so it is read from the records too.
          const sealed = ids.length === c.itemRecordIds.length && parseManifest(await campaigns.get(priorityManifestKey(c.rootRecordId)), c.rootRecordId, c.scopeResolution.itemSetHash, ids.length) !== null;
          const chunks = Math.ceil(ids.length / PRIORITY_SHARD_SIZE); const missing: string[] = sealed ? [] : [...ids];
          for (let k = 0; sealed && k < chunks; k += INDEX_CHUNK) {
            const part = await Promise.all(Array.from({ length: Math.min(INDEX_CHUNK, chunks - k) }, async (_, o) => {
              const chunk = k + o; const want = ids.slice(chunk * PRIORITY_SHARD_SIZE, (chunk + 1) * PRIORITY_SHARD_SIZE);
              return { want, got: parseShard(await campaigns.get(priorityShardKey(c.rootRecordId, chunk)), c.rootRecordId, c.scopeResolution.itemSetHash, chunk, want) };
            }));
            for (const p of part) { if (p.got) for (const e of p.got) { entries.push(e); hints.set(e.reviewItemId, e); } else missing.push(...p.want); }
          }
          for (let i = 0; i < missing.length; i += INDEX_CHUNK) {
            const recs = await Promise.all(missing.slice(i, i + INDEX_CHUNK).map((id) => loadItemRecord(campaigns, id)));   // a corrupt record throws (fail loud); a missing one is counted, never hidden
            for (const rec of recs) {
              if (!rec) { unreadable++; continue; }
              const e = priorityEntryOf(itemPayloadOf(rec)); entries.push(e); hints.set(e.reviewItemId, e);
            }
          }
          return { campaignId: c.rootRecordId, entries, campaignItems: c.itemRecordIds.length, unreadable, truncated: c.itemRecordIds.length > LIMITS.LIST_MAX_SCAN };
        },
        async hydrate(ids: readonly string[]) {
          const out = new Map<string, ListedFinding>();
          for (const id of ids) {
            const item = await items.getReviewItem(id); if (!item) continue;   // every finding item is listed: a corrective task does not depend on whether the item is decision-ready
            const h = hints.get(id); if (!h) continue;
            const l = await loadLedger(governance, { kind: 'ITEM', id }); if (l.status === 'INVALID') throw new Error(`DISCOVERY_DECISION_LEDGER_${l.code}`);
            out.set(id, { item, severity: h.severity, exposure: h.exposure, decided: currentDecision(l.ledger.records) !== null });
          }
          return out;
        },
      },
    });
    return { svc, items, auth: call.auth };
  }
  const envelope = <T>(d: EnterpriseDeps, r: Outcome<T>, itemId: string): Envelope => {
    if (r.audit.length > 0) emit(r.audit);
    if (r.status === 'OK' || r.status === 'REPLAY') {
      if (r.reevaluationTriggers.length > 0 && opts.onReevaluation) opts.onReevaluation(r.reevaluationTriggers, itemId);
      const data = r.data as unknown as Partial<FindingTaskView> | null;
      // the display is built here from the service's viewer-authority view; the gadget only draws it
      const display = data && typeof data.state === 'string' ? buildRemediationDisplay(data as FindingTaskView) : undefined;
      const rows = data && Array.isArray((data as { rows?: unknown }).rows) ? ((data as { rows: FindingTaskView[] }).rows) : null;
      if (rows) {
        // R75: sentences are decided here (sections, per-finding coverage limits, list coverage); the gadget only draws them
        const page = r.data as unknown as { coverage?: Parameters<typeof describeListCoverage>[0] };
        return { ok: true, generatedAtUtc: stamp(d), data: { ...(r.data as object), rows: rows.map((x) => ({ ...x, display: buildRemediationDisplay(x), coverageNotes: describeLimits((x as unknown as { coverage?: { limits?: string[] } }).coverage?.limits ?? []) })),
          sections: SECTION_DISPLAY_ORDER.map((id) => ({ id, ...SECTION_TEXT[id] })), ...(page.coverage ? { coverageNote: describeListCoverage(page.coverage) } : {}), status: r.status, reevaluationTriggers: r.reevaluationTriggers } };
      }
      return { ok: true, generatedAtUtc: stamp(d), data: { ...(r.data as object), ...(display ? { display } : {}), status: r.status, reevaluationTriggers: r.reevaluationTriggers } };
    }
    return { ok: false, code: r.code, message: r.code, reasons: [], status: r.status, retryable: r.status === 'CONFLICT', generatedAtUtc: stamp(d) };
  };
  const strict = (request: unknown, allowed: string[]): Record<string, unknown> | null => { const p = plain(plain(request)?.payload); return p && Object.keys(p).every((k) => allowed.includes(k)) ? p : null; };

  /**
   * R76 "Decisions awaiting independent verification" for the CURRENT viewer: the revalidated list (stored evidence and ledger only: recurrence, freshness, policy, attestation, plan) filtered by what THIS viewer
   * may see now. The viewer's project visibility is a viewer-authority Jira read (asUser, the same reader as the list); a project the viewer cannot see, or whose visibility could not be checked within the
   * budget, is never listed and never counted (no restricted information leaves). Incomplete enumeration is stated. The action is the existing ft_submitVerification_v1 (authorised again by the server).
   */
  const HV_PROJECT_CHECKS = 20;
  async function humanVerificationFor(d: EnterpriseDeps, request: unknown, call?: EnterpriseCall): Promise<Envelope> {
    const governance = d.governance ?? unwired('governance'); const campaigns = readThrough(d.campaigns ?? unwired('campaigns'));
    const viewer = call?.attribution?.persistable ? call.attribution.storedActor : undefined;   // R76b: THIS viewer's own independence is assessed; nobody else's identity is returned
    const effective = await resolveVerificationPolicy(d.kv);
    const read = await readHumanVerificationList({ kv: d.kv, clock: d.clock, governance, campaigns, ...(viewer ? { viewer } : {}), policy: () => currentVerificationPolicy(d.kv), latestRun: () => latestCommittedRun(d.kv), hasCorrectiveLink: createCorrectiveLinkPort({ governance, subjectKeyOf: remediationSubjectOf(campaigns) }) });
    const reasons = new Set(read.incompleteReasons);
    const reader = provider(request, d, { maxRequests: HV_PROJECT_CHECKS + 2 }); const visible = new Map<string, boolean>(); let checks = 0;
    const canSee = async (projectId: string): Promise<boolean> => {
      if (projectId === 'SITE') return true;   // not project-bound: the central decision already allowed this viewer the capability
      const have = visible.get(projectId); if (have !== undefined) return have;
      if (checks >= HV_PROJECT_CHECKS) { reasons.add('VIEWER_VISIBILITY_NOT_CHECKED'); return false; }
      checks++; let ok = false; try { ok = (await reader.projectKey(projectId)) !== null; } catch { ok = false; reasons.add('VIEWER_VISIBILITY_NOT_CHECKED'); }
      visible.set(projectId, ok); return ok;
    };
    const items: HumanVerificationItem[] = []; for (const it of read.items) if (await canSee(it.projectId)) items.push(it);
    const incomplete = reasons.size > 0;
    return { heading: 'Decisions awaiting independent verification', policy: { source: effective.source, version: effective.version, summary: policySummary(effective.source, effective.version), fallbackReason: effective.fallbackReason }, items, shown: items.length, total: items.length, incomplete, incompleteReasons: [...reasons].sort(),
      note: incomplete ? 'This list may be incomplete; the count is a lower bound.' : 'FirstTry observed these corrections in stored evidence. A machine observation is not an independent attestation: only the final decision is yours.' };
  }
  const discover: EnterpriseHandler = async (request, call) => {
    const d = call.deps; const p = strict(request, ['reviewItemId', 'cursor', 'list', 'page']);
    if (!p) return refuse(d, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    if (p.list === true) {   // per-finding list of the current campaign: no review item id from the customer; bounded request budget
      if (p.reviewItemId !== undefined || p.cursor !== undefined || (p.page !== undefined && typeof p.page !== 'string')) return refuse(d, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
      const b = build(d, request, call, { maxRequests: LIST_VIEW_REQUESTS });
      const env = envelope(d, await b.svc.list(b.auth, { cursor: typeof p.page === 'string' ? p.page : null }), 'campaign');
      if (env.ok === true && p.page === undefined) { const dd = env.data as Record<string, unknown>; dd.humanVerification = await humanVerificationFor(d, request, call).catch(() => ({ heading: 'Decisions awaiting independent verification', items: [], shown: 0, total: 0, incomplete: true, incompleteReasons: ['LIST_UNAVAILABLE'], note: 'This list could not be read now.' })); }
      return env;
    }
    if (p.list !== undefined || p.page !== undefined) return refuse(d, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    const { svc, auth } = build(d, request, call);
    return envelope(d, await svc.discover(auth, { reviewItemId: p.reviewItemId as string, cursor: typeof p.cursor === 'string' ? p.cursor : null }), String(p.reviewItemId));
  };
  const refresh: EnterpriseHandler = async (request, call) => {
    const d = call.deps; const p = strict(request, ['reviewItemId', 'candidateSnapshotId']);
    if (!p) return refuse(d, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    const { svc, items, auth } = build(d, request, call);
    const item = typeof p.reviewItemId === 'string' ? await items.getReviewItem(p.reviewItemId) : null;
    if (!item) return refuse(d, 'REVIEW_ITEM_NOT_FOUND');
    let candidate = typeof p.candidateSnapshotId === 'string' ? p.candidateSnapshotId : null;
    if (candidate === null) {   // default: the newest stored legacy snapshot after the baseline (UNVERIFIED for sharded runs: those need an explicit id)
      const idx = await d.kv.get(INDEX_KEY) as { entries?: Array<{ snapshotId?: unknown }> } | undefined;
      const ids = (Array.isArray(idx?.entries) ? idx!.entries! : []).map((e) => e?.snapshotId).filter((x): x is string => typeof x === 'string' && SNAPSHOT_KEY.test(x)).sort();
      candidate = ids.length > 0 ? ids[ids.length - 1] : null;
    }
    if (candidate === null) return refuse(d, 'NO_CANDIDATE_SNAPSHOT');
    return envelope(d, await svc.refresh(auth, { reviewItemId: item.reviewItemId, baselineSnapshotId: item.observedIn.snapshotId, candidateSnapshotId: candidate }), item.reviewItemId);
  };
  const confirm: EnterpriseHandler = async (request, call) => {
    const d = call.deps; const p = strict(request, ['reviewItemId', 'issueId', 'idempotencyKey']);
    if (!p) return refuse(d, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    const gate = attributionRefusal('CONFIRM_LINK', !!call.attribution && call.attribution.persistable);   // R76 table: material, needs an accountable person
    if (gate) return refuse(d, gate);
    const { svc, auth } = build(d, request, call);
    return envelope(d, await svc.confirmLink(auth, { reviewItemId: p.reviewItemId as string, issueId: p.issueId as string, idempotencyKey: p.idempotencyKey as string }), String(p.reviewItemId));
  };
  const reject: EnterpriseHandler = async (request, call) => {
    const d = call.deps; const p = strict(request, ['reviewItemId', 'idempotencyKey']);
    if (!p) return refuse(d, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD_OR_SHAPE']);
    const gate = attributionRefusal('REJECT_LINK', !!call.attribution && call.attribution.persistable);
    if (gate) return refuse(d, gate);
    const { svc, auth } = build(d, request, call);
    return envelope(d, await svc.rejectLink(auth, { reviewItemId: p.reviewItemId as string, idempotencyKey: p.idempotencyKey as string }), String(p.reviewItemId));
  };

  return {
    name: 'remediation',
    resolvers: { ft_remDiscover_v1: discover, ft_remRefresh_v1: refresh, ft_remConfirmLink_v1: confirm, ft_remRejectLink_v1: reject },
    classification: {
      ft_remDiscover_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS', feature: 'REMEDIATION_DISCOVERY' },
      ft_remRefresh_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS', feature: 'REMEDIATION_DISCOVERY' },
      ft_remConfirmLink_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION', feature: 'REMEDIATION_TRACKING' },
      ft_remRejectLink_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION', feature: 'REMEDIATION_TRACKING' },
    },
  };
}

export const remediationModule: EnterpriseResolverModule = createRemediationModule();
