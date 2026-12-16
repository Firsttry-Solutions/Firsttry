/**
 * Policy-enforcement sub-step (R77 item 14): the administrator's enforcement policy is evaluated against the NEWEST stored inventory snapshot (and the stored access evidence of its run),
 * complete-or-UNKNOWN, and violations become typed control-engine recommendations. Wired into runPumpMaintenance inside E.evaluateExceptions beside the drift step (same feature switch, same system
 * capability, same monitoring opt-in: there is NO second scheduler). READ-ONLY on Jira: no Jira call, no write port. "Enforcement" is detect + propose; execution stays in the governed journey path.
 *
 *  - IDLE WRITES NOTHING: the unit of work is the triple (snapshot content hash, policy content hash, set of ACTIVE exceptions). A written marker for the triple ends the step after a handful of reads.
 *    A new snapshot, a new policy version, an exception approved or expired each yield exactly one new evaluation; nothing is written otherwise.
 *  - RESUMABLE: every record is create-only and the marker is written LAST, so an interrupted evaluation is retried and rebuilds the same recommendation bytes (time = snapshot time).
 *  - BOUNDED: at most MAX_VIOLATIONS_PER_RULE violations per rule, and a violation already carried by a live POLICY_VIOLATION recommendation is not raised again.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import { parseUtcIso, sha256Hex, canonicalJson } from '../../domain/enterprise/canonical';
import { KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import { evaluateEnforcementPolicy, modeOf, recommendViolations, PE_STATEMENT, MAX_VIOLATIONS_RECORDED, type PeException, type RuleReport } from '../../domain/enterprise/opintel/policyEnforcement';
import { isTerminal } from '../../domain/enterprise/opintel/controlEngine';
import type { CommittedEvidenceDescriptor } from '../../domain/enterprise/drift/comparableSubset';
import { INVENTORY_INDEX_ID, listIndex, readSnapshot, type IndexEntry } from './inventoryStore';
import { saveRecommendationVersion, listRecommendations } from './opintelStore';
import { currentPolicy, evalMarkerExists, listExceptions, saveEvalMarker, saveEvaluation } from './policyEnforceStore';
import { deepDescriptor, deepDescriptorChecked } from './inventoryService';

export type PolicyStepBody = string | null | { readonly skip: string };
export interface PolicyStepPorts { readonly kv: KvStore; readonly clock: Clock; readonly describeRun?: (kv: KvStore, runId: string, nowIso: string) => Promise<CommittedEvidenceDescriptor | null> }
const validEntry = (e: unknown): e is IndexEntry => !!e && typeof e === 'object' && Number.isInteger((e as IndexEntry).seq) && /^pev_[0-9a-f]{32}$/.test((e as IndexEntry).recordId) && /^[0-9a-f]{64}$/.test((e as IndexEntry).contentHash) && typeof (e as IndexEntry).createdAtUtc === 'string';
export const tripleOf = (snapshotHash: string, policyHash: string, activeExceptionIds: readonly string[]): string => `${snapshotHash.slice(0, 16)}:${policyHash.slice(0, 16)}:${sha256Hex(canonicalJson([...activeExceptionIds].sort())).slice(0, 12)}`;

export async function evaluatePolicyEnforcementStep(p: PolicyStepPorts): Promise<PolicyStepBody> {
  const cp = await currentPolicy(p.kv);
  if (cp.status === 'NONE') return null;                                            // NOT_APPLICABLE: no policy defined
  if (cp.status === 'INVALID') return { skip: 'POLICY_RECORD_INVALID' };
  const policy = cp.stored.policy;
  const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${INVENTORY_INDEX_ID}:`;
  const keys: string[] = []; let cursor: string | null = null; let pages = 0;
  do { const pg = await p.kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; pages++; } while (cursor !== null && pages < 20);
  if (cursor !== null) return { skip: 'INDEX_TOO_LARGE' };
  if (keys.length === 0) return { skip: 'NO_INVENTORY_SNAPSHOT' };
  keys.sort(); const newest = await p.kv.get(keys[keys.length - 1]);
  if (!validEntry(newest)) return { skip: 'INDEX_ENTRY_INVALID' };
  const nowMs = p.clock.nowMs();
  const ex = await listExceptions(p.kv, nowMs); const active: PeException[] = ex.exceptions.filter((e) => e.state === 'ACTIVE').map((e) => e.exception);
  // An exception that was approved and has since expired is part of the identity too, so its expiry yields exactly one fresh evaluation (the newest record then shows the violation as no longer excused).
  const triple = tripleOf(newest.contentHash, policy.contentHash, ex.exceptions.filter((e) => e.state === 'ACTIVE' || (e.state === 'EXPIRED' && e.approval !== null)).map((e) => `${e.exception.excId}:${e.state}`));
  if (await evalMarkerExists(p.kv, triple)) return { skip: 'ALREADY_EVALUATED' };

  const current = await readSnapshot(p.kv, newest); if (current === null) return { skip: 'SNAPSHOT_UNREADABLE' };
  const at = parseUtcIso(newest.createdAtUtc); if (at === null) return { skip: 'SNAPSHOT_TIME_INVALID' };
  const baseRule = policy.rules.find((r) => r.ruleId === 'PE_BASELINE_DRIFT');
  let baseline: Awaited<ReturnType<typeof readSnapshot>> | 'NOT_FOUND' | null = null;
  const baseParams = (baseRule?.parameters ?? {}) as { baselineContentHash?: unknown; baselineRunId?: unknown; baselineSubsetHash?: unknown };
  const grantBaseline = baseRule !== undefined && typeof baseParams.baselineRunId === 'string';   // D07: the grant baseline names a committed run; the inventory baseline is not read for it
  if (baseRule && !grantBaseline) {
    const want = String(baseParams.baselineContentHash ?? '');
    const idx = (await listIndex(p.kv)).entries.find((e) => e.contentHash === want);
    baseline = idx ? ((await readSnapshot(p.kv, idx)) ?? 'NOT_FOUND') : 'NOT_FOUND';
  }
  let access: CommittedEvidenceDescriptor | null = null;
  const runId = current.payload.source.runId;
  if ((policy.rules.some((r) => r.ruleId === 'PE_NO_PUBLIC_GRANTS') || grantBaseline) && runId !== null) // Production default: the committed deep run's stored analysis (per-project browse/administer facts of the run the snapshot was taken from), via the existing deepDescriptor. Datasets that are not COMPLETE keep the rule NOT_EVALUATED.
    access = await (p.describeRun ?? ((kv, id, at) => deepDescriptor(kv, id, at, { schemeIds: true })))(p.kv, runId, new Date(nowMs).toISOString());

  // D07: the designated baseline run, read through the same descriptor reader as the current run (this installation's store only). A run that is gone, unreadable or no longer carries the designated digest is NOT_FOUND (never compared).
  let baselineAccess: CommittedEvidenceDescriptor | 'NOT_FOUND' | null = null;
  if (grantBaseline) {
    const { descriptor: d } = await deepDescriptorChecked(() => (p.describeRun ?? ((kv, id, at) => deepDescriptor(kv, id, at, { schemeIds: true })))(p.kv, String(baseParams.baselineRunId), new Date(nowMs).toISOString()));
    baselineAccess = d && d.subsetHash === baseParams.baselineSubsetHash ? d : 'NOT_FOUND';
  }
  const reports: RuleReport[] = evaluateEnforcementPolicy({ policy, current, baseline, access, nowMs, baselineAccess });
  const nowUtc = new Date(at).toISOString();
  const r = recommendViolations({ policy, reports, activeExceptions: active, inventoryHash: newest.contentHash, nowUtc });
  // A violation that a live recommendation already carries is not raised again (no churn between snapshots).
  const live = await listRecommendations(p.kv); const liveKeys = new Set(live.recommendations.filter((x) => x.proposal.kind === 'POLICY_VIOLATION' && !isTerminal(x.lifecycle.state)).map((x) => `${x.proposal.evidence.find((e) => e.startsWith('rule:'))}|${x.proposal.subject.id}`));
  let created = 0, existing = 0, already = 0;
  for (const rec of r.recommendations) {
    const k = `${rec.proposal.evidence.find((e) => e.startsWith('rule:'))}|${rec.proposal.subject.id}`;
    if (liveKeys.has(k)) { already++; continue; }
    const s = await saveRecommendationVersion(p.kv, rec);
    if (s.status === 'CREATED') created++; else if (s.status === 'EXISTS') existing++; else throw new Error(`POLICY_RECOMMENDATION_REFUSED:${s.code}`);
  }
  const record = {
    schema: 'ft.pe.evaluation@1', evaluatedAtUtc: new Date(nowMs).toISOString(), triple, inventoryHash: newest.contentHash, inventorySeq: newest.seq, inventoryAtUtc: newest.createdAtUtc,
    policy: { id: policy.policyId, version: policy.version, hash: policy.contentHash }, activeExceptions: active.map((e) => e.excId),
    rules: reports.map((x) => ({ ruleId: x.ruleId, mode: modeOf(policy.rules.find((q) => q.ruleId === x.ruleId)!), outcome: x.outcome, reason: x.reason, violationTotal: x.violationTotal, coverageLimits: x.coverageLimits })),
    violations: reports.flatMap((x) => x.violations.map((v) => ({ ruleId: v.ruleId, section: v.section, subjectId: v.subjectId, subjectName: v.subjectName, detail: v.detail, remediation: v.remediation, executable: v.executable, mode: x.mode,
      excepted: r.excepted.find((q) => q.key === `${v.ruleId}|${v.subjectId}`)?.excId ?? null }))).slice(0, MAX_VIOLATIONS_RECORDED),
    recommendations: { created, existing, alreadyLive: already, evaluationOnly: r.evaluationOnly, excepted: r.excepted.length, refused: r.refused.length }, statement: PE_STATEMENT,
  };
  await saveEvaluation(p.kv, nowMs, triple, record);
  await saveEvalMarker(p.kv, triple, { schema: 'ft.pe.marker@1', triple });
  const fail = reports.filter((x) => x.outcome === 'FAIL').length, ne = reports.filter((x) => x.outcome === 'NOT_EVALUATED').length;
  return `rules=${reports.length} fail=${fail} notEvaluated=${ne} created=${created} existing=${existing} alreadyLive=${already} excepted=${r.excepted.length} evaluationOnly=${r.evaluationOnly}`;
}
