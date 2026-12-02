/**
 * Evidence Pack (format firsttry-evidence-pack/2): a self-contained ZIP of
 *   manifest.json  exact file inventory with per-file SHA-256 and byte length, plus the canonical hash of evidence.json
 *   evidence.json  structured, machine-readable evidence (aggregates and project inventory; no account identifiers)
 *   report.pdf     human-readable report of the same evidence (embeds the evidence hash)
 *   README.txt     format, how to verify, and what verification does NOT prove
 *   verify.mjs     offline verifier (Node 18+, no dependencies) identical to tools/verify_evidence_pack.mjs
 *
 * Integrity, not authenticity: the manifest is unsigned and travels with the files it describes. Verification shows the files are
 * consistent with one another and unmodified since the pack was built; it does not prove who built the pack, that FirstTry produced it,
 * or that the underlying Jira data has not changed since collection. No signing service is used.
 */
import * as crypto from 'crypto';
import { makeDeterministicZip } from '../zip/deterministicZip';
import { buildPdf, PdfLine } from './simplePdf';
import { VERIFIER_SOURCE } from './verifierSource.generated';

export const PACK_FORMAT = 'firsttry-evidence-pack';
export const PACK_FORMAT_VERSION = 2;
export const PACK_FILES = ['README.txt', 'evidence.json', 'manifest.json', 'report.pdf', 'verify.mjs'] as const;

/** Canonical JSON: object keys sorted at every depth, no whitespace. Identical to the function in verify.mjs. */
export function canonicalJson(v: any): string {
  const sort = (x: any): any => Array.isArray(x) ? x.map(sort) : x && typeof x === 'object' ? Object.keys(x).sort().reduce((o: any, k) => { o[k] = sort(x[k]); return o; }, {}) : x;
  return JSON.stringify(sort(v));
}

export const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

export interface PackContext { generatedAtUtc: string; appVersion: string; buildSha: string }

/** Evidence document built ONLY from the stored snapshot. Throws when the snapshot lacks the data needed for honest evidence. */
export function buildEvidenceDocument(snapshot: any, ctx: PackContext) {
  if (!snapshot || typeof snapshot !== 'object') throw new Error('EVIDENCE_SNAPSHOT_MISSING');
  const c = snapshot.collection, ub = snapshot.userBreakdown, t = snapshot.totals;
  if (!c || !ub || !t || !Array.isArray(snapshot.projectInventory) || !snapshot.evaluation) throw new Error('EVIDENCE_SNAPSHOT_INCOMPLETE: snapshot predates evidence format 2; run a new access review');
  if (c.usersComplete !== true || c.projectsComplete !== true) throw new Error('EVIDENCE_SNAPSHOT_PARTIAL');
  const adminEvaluated = snapshot.evaluation.globalAdmins === 'EVALUATED_BY_GROUP_NAME';
  const adminCount = snapshot.exposure?.globalAdminCount ?? 0;
  const projects = snapshot.projectInventory as any[];
  const observations: Array<{ id: string; severity: 'INFO' | 'ATTENTION'; text: string }> = [];
  observations.push({ id: 'ACCOUNT_MIX', severity: 'INFO', text: `${ub.atlassian} Atlassian accounts, ${ub.customer} customer accounts, ${ub.app} app accounts, ${ub.other} other.` });
  if (ub.customer > 0) observations.push({ id: 'CUSTOMER_ACCOUNTS_PRESENT', severity: 'ATTENTION', text: `${ub.customer} customer (portal) accounts exist. Whether any are outside your organisation cannot be determined from this evidence.` });
  if (ub.inactive > 0) observations.push({ id: 'INACTIVE_ACCOUNTS', severity: 'INFO', text: `${ub.inactive} accounts are inactive.` });
  if (adminEvaluated && t.totalUsers > 0 && adminCount / t.totalUsers > 0.1) observations.push({ id: 'ADMIN_DENSITY', severity: 'ATTENTION', text: `${adminCount} users (${(100 * adminCount / t.totalUsers).toFixed(1)}%) are members of an administrator group.` });
  if (!adminEvaluated || adminCount === 0) observations.push({ id: 'ADMINS_NOT_ESTABLISHED', severity: 'ATTENTION', text: 'No administrator group membership could be established by group name. This does not mean there are no administrators.' });
  return {
    schema: 'firsttry-evidence/2',
    collection: {
      snapshotId: String(snapshot.snapshotId ?? ''),
      collectedAtUtc: c.collectedAtUtc,
      collectionDurationMs: c.durationMs,
      collector: { appVersion: String(c.appVersion ?? ctx.appVersion), buildSha: String(snapshot.buildShaShort ?? ctx.buildSha) },
      siteRef: String(snapshot.siteId ?? ''),
      method: 'Jira Cloud REST API v3, read-only, called as the FirstTry app',
      sources: ['GET /rest/api/3/users/search', 'GET /rest/api/3/project/search', 'GET /rest/api/3/user/groups?accountId='],
      pagination: { usersPages: c.usersPages, projectsPages: c.projectsPages, usersComplete: c.usersComplete, projectsComplete: c.projectsComplete },
      jiraCalls: c.jiraCalls,
    },
    scope: 'Accounts visible to the app via user search, all projects visible to the app, and administrator-group membership by group name. Not covered: permission schemes, issue content, workflows, apps, audit log, anonymous access.',
    accounts: { total: t.totalUsers, active: t.activeUsers, inactive: ub.inactive, byType: { atlassian: ub.atlassian, customer: ub.customer, app: ub.app, other: ub.other } },
    administrators: { status: adminEvaluated ? 'EVALUATED_BY_GROUP_NAME' : 'NOT_EVALUATED', memberCount: adminCount, matchedGroupNames: snapshot.adminGroupNames ?? [], note: 'Detected by membership of groups named jira-administrators, site-admins or jira-admins-*. A differently named administrator group is not recognised.' },
    projects: { total: projects.length, inventory: projects },
    evaluation: {
      accountTypeBreakdown: 'EVALUATED',
      administrators: adminEvaluated ? 'EVALUATED_BY_GROUP_NAME' : 'NOT_EVALUATED',
      publicProjectAccess: 'NOT_EVALUATED',
      customerAccountOrganisationalAffiliation: 'NOT_EVALUATED',
      permissionSchemes: 'NOT_EVALUATED',
      driftAgainstBaseline: 'NOT_AVAILABLE',
    },
    limitations: [
      'Public (anonymous) access to projects is not evaluated: it requires permission-scheme data the app is not granted. The isPrivate flag in the inventory is a team-managed visibility setting, not an access-control statement.',
      'Customer accounts are portal accounts; this evidence does not establish whether they belong to external organisations.',
      'Administrators are identified by group name only.',
      'No account names, e-mail addresses or account identifiers are stored or exported.',
      'This pack is unsigned: it proves integrity (consistency and non-modification since export), not who produced it.',
    ],
    observations,
    generatedAtUtc: ctx.generatedAtUtc,
  };
}

export function renderReport(evidence: any, evidenceHash: string): Buffer {
  const L: PdfLine[] = [];
  const h = (t: string) => L.push({ text: t, bold: true, size: 12, gap: 12 });
  const p = (t: string) => L.push({ text: t });
  L.push({ text: 'FirstTry - Access and configuration evidence report', bold: true, size: 16 });
  p(`Collected: ${evidence.collection.collectedAtUtc}   Report generated: ${evidence.generatedAtUtc}`);
  p(`Snapshot: ${evidence.collection.snapshotId}   Site ref: ${evidence.collection.siteRef}`);
  p(`Collector: FirstTry ${evidence.collection.collector.appVersion}, build ${evidence.collection.collector.buildSha}`);
  p(`Evidence hash (SHA-256 of evidence.json canonical form): ${evidenceHash}`);
  h('Summary');
  p(`${evidence.accounts.total} accounts (${evidence.accounts.active} active, ${evidence.accounts.inactive} inactive): ${evidence.accounts.byType.atlassian} Atlassian, ${evidence.accounts.byType.customer} customer, ${evidence.accounts.byType.app} app, ${evidence.accounts.byType.other} other.`);
  p(`${evidence.projects.total} projects.`);
  p(`Administrator-group members: ${evidence.administrators.memberCount} (${evidence.administrators.status}).`);
  h('Findings and observations');
  for (const o of evidence.observations) p(`[${o.severity}] ${o.text}`);
  h('What was evaluated');
  for (const [k, v] of Object.entries(evidence.evaluation)) p(`${k}: ${v}`);
  h('Scope');
  p(evidence.scope);
  h('Method and completeness');
  p(`${evidence.collection.method}. Sources: ${evidence.collection.sources.join('; ')}.`);
  p(`Pages read: users ${evidence.collection.pagination.usersPages}, projects ${evidence.collection.pagination.projectsPages}. Complete: users ${evidence.collection.pagination.usersComplete}, projects ${evidence.collection.pagination.projectsComplete}. Jira calls: ${evidence.collection.jiraCalls}.`);
  h('Limitations');
  for (const l of evidence.limitations) p('- ' + l);
  h('Project inventory');
  for (const pr of evidence.projects.inventory) p(`${pr.key}  ${pr.name}  (${pr.projectTypeKey}, ${pr.style}${pr.isPrivate ? ', isPrivate flag set' : ''})`);
  h('Integrity');
  p('Verify with: node verify.mjs <this-zip>. Verification proves integrity only, not authenticity or origin.');
  return buildPdf(L, 'FirstTry evidence report');
}

export function readmeText(): string {
  return [
    'FirstTry Evidence Pack (format firsttry-evidence-pack/2)',
    '',
    'Files: manifest.json, evidence.json, report.pdf, README.txt, verify.mjs',
    'To verify offline (Node 18 or newer, no installation): node verify.mjs <path-to-this-zip>',
    'Expected result: INTEGRITY_VERIFIED (exit code 0). Any other result means the pack is damaged, incomplete or modified.',
    '',
    'What verification proves: every listed file is present with the recorded size and SHA-256, no unlisted file is present, evidence.json matches its recorded canonical hash and schema, and report.pdf states that same hash.',
    'What it does NOT prove: who created the pack (it is unsigned), that FirstTry produced it, that the Jira data was not changed after collection, or that it will remain unmodified in future. Anyone able to rebuild the whole pack could produce a self-consistent forgery; keep the pack and its hash in a place you trust.',
    '',
    'No account names, e-mail addresses or account identifiers are included.',
    '',
  ].join('\n');
}

export function buildPack(snapshot: any, ctx: PackContext): { zip: Buffer; manifest: any; files: Record<string, Buffer>; evidenceHash: string } {
  const evidence = buildEvidenceDocument(snapshot, ctx);
  const evidenceJson = Buffer.from(JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  const evidenceHash = sha256(canonicalJson(evidence));
  const body: Record<string, Buffer> = {
    'README.txt': Buffer.from(readmeText(), 'utf8'),
    'evidence.json': evidenceJson,
    'report.pdf': renderReport(evidence, evidenceHash),
    'verify.mjs': Buffer.from(VERIFIER_SOURCE, 'utf8'),
  };
  const manifest = {
    format: PACK_FORMAT,
    formatVersion: PACK_FORMAT_VERSION,
    generatedAtUtc: ctx.generatedAtUtc,
    evidenceSchema: evidence.schema,
    evidenceCanonicalSha256: evidenceHash,
    files: Object.keys(body).sort().map(path => ({ path, bytes: body[path].length, sha256: sha256(body[path]) })),
    integrityNote: 'Unsigned. Verifies consistency and non-modification only; does not prove origin.',
  };
  const files: Record<string, Buffer> = { ...body, 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') };
  const zip = Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: files[path] }))));
  return { zip, manifest, files, evidenceHash };
}
