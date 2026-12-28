// Pure, dependency-free logic for the guarded staging deploy: strict request validation, deterministic claim/receipt names, and a create-only claim over an injectable GitHub client.
// The claim is the durable, atomic consumption of an approval id: POST /git/refs fails when the ref exists, so exactly one run can ever hold a claim. It is made BEFORE any Forge call.
import { createHash } from 'node:crypto';

export const REF = 'refs/heads/forge-guarded/run';
export const FIXED = Object.freeze({ target: 'dev', environment: 'staging', app_id: '59d86182-c1c6-49ea-b2fb-6ee5be52b7fc', environment_id: '84a4fd46-1d6f-4df2-8e15-7fb9529974a0' });
const KEYS = ['mode', 'candidate_sha', 'approval_commit', 'approval_path', 'approval_id'];
const HEX40 = /^[0-9a-f]{40}$/;
// The namespace is fixed at module load. Only the probe workflow's process sets FT_NAMESPACE=probe; production code and its contract test never do, and probe ids are refused by production request validation.
const NS = process.env.FT_NAMESPACE === 'probe' ? { claim: 'ft-probe-claim', receipt: 'ft-probe-receipt' } : { claim: 'ft-claim', receipt: 'ft-receipt' };
export const claimRef = (approvalId) => `refs/tags/${NS.claim}/` + createHash('sha256').update(approvalId).digest('hex');
export const receiptRef = (approvalId) => `refs/tags/${NS.receipt}/` + createHash('sha256').update(approvalId).digest('hex');

export function validateRequest(text, githubRef, githubSha) {
  if (githubRef !== REF) return { ok: false, error: 'unexpected ref' };
  if (!HEX40.test(githubSha || '')) return { ok: false, error: 'validation commit sha invalid' };
  let r; try { r = JSON.parse(text); } catch { return { ok: false, error: 'request is not valid JSON' }; }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'request must be an object' };
  const k = Object.keys(r).sort();
  if (k.length !== KEYS.length || !KEYS.every((x) => k.includes(x))) return { ok: false, error: 'request must contain exactly: ' + KEYS.join(', ') };
  if (!['dry_run', 'execute'].includes(r.mode)) return { ok: false, error: 'mode must be dry_run or execute' };
  if (!HEX40.test(r.candidate_sha) || !HEX40.test(r.approval_commit)) return { ok: false, error: 'candidate_sha and approval_commit must be 40 lowercase hex' };
  if (r.candidate_sha === githubSha || r.approval_commit === githubSha) return { ok: false, error: 'candidate and approval commit must differ from the validation commit' };
  if (r.candidate_sha === r.approval_commit) return { ok: false, error: 'candidate and approval commit must differ' };
  if (typeof r.approval_path !== 'string' || !/^atlassian\/forge-app\/tools\/release\/approvals\/[A-Za-z0-9._-]{1,80}\.json$/.test(r.approval_path) || r.approval_path.includes('..')) return { ok: false, error: 'approval_path must be under atlassian/forge-app/tools/release/approvals/' };
  if (typeof r.approval_id !== 'string' || !/^[A-Za-z0-9._-]{16,128}$/.test(r.approval_id)) return { ok: false, error: 'approval_id invalid' };
  if (r.approval_id.startsWith('probe-')) return { ok: false, error: 'probe ids are not valid in the production workflow' };
  return { ok: true, value: { ...r } };
}

// ---- durable claim: an ANNOTATED TAG object (the operation record) pointed at by a create-only ref named by sha256(approvalId) ----
// The record binds the claim to the exact run, run attempt, signed approval commit and sha, candidate, build-output digest, validation commit and lint acknowledgement.
export const opRecord = (o) => ({ v: 1, approvalId: o.approvalId, approvalCommit: o.approvalCommit, approvalSha256: o.approvalSha256, candidate: o.candidate, buildOutputsSha256: o.buildOutputsSha256, validationCommit: o.validationCommit, runId: String(o.runId), runAttempt: String(o.runAttempt), approveRule: o.approveRule || '' });
export const opDigest = (rec) => createHash('sha256').update(JSON.stringify(rec, Object.keys(rec).sort())).digest('hex');
const HEX = /^[0-9a-f]{64}$/, H40 = /^[0-9a-f]{40}$/;
export function validRecord(rec) {
  return !!rec && rec.v === 1 && H40.test(rec.approvalCommit) && H40.test(rec.candidate) && H40.test(rec.validationCommit) && HEX.test(rec.approvalSha256) && HEX.test(rec.buildOutputsSha256) && /^\d+$/.test(rec.runId) && rec.runAttempt === '1' && (rec.approveRule === '' || rec.approveRule === 'MAJOR_VERSION_RULE');
}
// Only 201 is a claim. A 422 is a confirmed duplicate ONLY when the claim ref reads back; anything else is an UNCERTAIN claim. All fail closed; nothing is ever retried.
export async function claim(gh, repo, rec) {
  if (!validRecord(rec)) return { ok: false, reason: 'CLAIM_RECORD_INVALID' };
  const ref = claimRef(rec.approvalId); let tag, res;
  try {
    tag = await gh('POST', `/repos/${repo}/git/tags`, { tag: 'ft-claim-' + createHash('sha256').update(rec.approvalId).digest('hex').slice(0, 16), message: JSON.stringify(rec), object: rec.approvalCommit, type: 'commit' });
    if (tag.status !== 201) return { ok: false, reason: 'CLAIM_RECORD_NOT_CREATED_' + tag.status };
    res = await gh('POST', `/repos/${repo}/git/refs`, { ref, sha: tag.json.sha });
  } catch { return { ok: false, reason: 'CLAIM_UNCERTAIN_NETWORK_ERROR' }; }
  if (res.status === 201) return { ok: true, ref, digest: opDigest(rec) };
  if (res.status === 422 || res.status === 409) {
    let rb; try { rb = await gh('GET', `/repos/${repo}/git/ref/${ref.slice('refs/'.length)}`); } catch { return { ok: false, reason: 'CLAIM_UNCERTAIN_' + res.status + '_READBACK_FAILED' }; }
    if (rb.status === 200 && rb.json && rb.json.object && rb.json.object.sha) return { ok: false, reason: 'ALREADY_CLAIMED' };
    return { ok: false, reason: 'CLAIM_UNCERTAIN_' + res.status + '_NOT_CONFIRMED_DUPLICATE' };
  }
  return { ok: false, reason: 'CLAIM_REFUSED_' + res.status };
}

export async function readClaim(gh, repo, approvalId) {
  const r = await gh('GET', `/repos/${repo}/git/ref/${claimRef(approvalId).slice('refs/'.length)}`);
  if (r.status !== 200 || !r.json?.object || r.json.object.type !== 'tag') return { ok: false, reason: 'NO_CLAIM_FOUND_' + r.status };
  const t = await gh('GET', `/repos/${repo}/git/tags/${r.json.object.sha}`);
  if (t.status !== 200) return { ok: false, reason: 'CLAIM_RECORD_UNREADABLE_' + t.status };
  let rec; try { rec = JSON.parse(t.json.message); } catch { return { ok: false, reason: 'CLAIM_RECORD_MALFORMED' }; }
  return validRecord(rec) ? { ok: true, record: rec } : { ok: false, reason: 'CLAIM_RECORD_INVALID' };
}

// The gate the credential-bearing job runs BEFORE any credential is present. env = values the deploy job re-derived itself (not upstream job outputs).
// Passes only if: this is attempt 1; a claim exists whose recorded run id, attempt, approval, candidate, artifact digest, validation commit and lint acknowledgement equal what THIS job derived; no receipt exists.
export async function deployGate(gh, repo, d) {
  if (String(d.runAttempt) !== '1') return { ok: false, reason: 'RERUN_REFUSED_ATTEMPT_' + d.runAttempt };
  let c; try { c = await readClaim(gh, repo, d.approvalId); } catch { return { ok: false, reason: 'CLAIM_READ_UNCERTAIN' }; }
  if (!c.ok) return { ok: false, reason: c.reason };
  const exp = opRecord({ ...d, runAttempt: '1' });
  if (opDigest(c.record) !== opDigest(exp)) return { ok: false, reason: 'CLAIM_DOES_NOT_MATCH_THIS_OPERATION' };
  let rc; try { rc = await gh('GET', `/repos/${repo}/git/ref/${receiptRef(d.approvalId).slice('refs/'.length)}`); } catch { return { ok: false, reason: 'RECEIPT_CHECK_UNCERTAIN' }; }
  if (rc.status !== 404) return { ok: false, reason: rc.status === 200 ? 'RECEIPT_EXISTS_ALREADY_EXECUTED' : 'RECEIPT_CHECK_UNCERTAIN_' + rc.status };
  return { ok: true };
}

export async function receipt(gh, repo, approvalId, approvalCommit, record) {
  const msg = JSON.stringify({ approvalId, approvalCommit, ...record });
  const tag = await gh('POST', `/repos/${repo}/git/tags`, { tag: 'ft-receipt-' + createHash('sha256').update(approvalId).digest('hex').slice(0, 16), message: msg, object: approvalCommit, type: 'commit' });
  if (tag.status !== 201) return { ok: false, reason: 'RECEIPT_TAG_' + tag.status };
  const ref = await gh('POST', `/repos/${repo}/git/refs`, { ref: receiptRef(approvalId), sha: tag.json.sha });
  return ref.status === 201 ? { ok: true } : { ok: false, reason: 'RECEIPT_REF_' + ref.status };
}
