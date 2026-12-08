/**
 * Evidence Pack (format firsttry-evidence-pack/4; formats 2 and 3 remain verifiable): a self-contained ZIP of
 *   manifest.json  exact file inventory with per-file SHA-256 and byte length, plus the canonical hash of evidence.json
 *   evidence.json  structured, machine-readable evidence (aggregates and project inventory; no account identifiers)
 *   findings.csv, project_access.csv, group_project_access.csv   the same access findings as spreadsheet-ready tables
 *   coverage.csv   per-dataset coverage (accounts, projects, project-to-scheme mapping, project roles, permission schemes): read it WITH the findings, because an
 *                  empty findings.csv is only an all-clear for the datasets whose coverage is COMPLETE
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
import { COVERAGE_DATASETS, LEGACY_STATEMENT, describeIncomplete, hasCoverage, legacyCoverage } from '../resolvers/coverage';

export const PACK_FORMAT = 'firsttry-evidence-pack';
export const PACK_FORMAT_VERSION = 4;
export const PACK_FILES = ['README.txt', 'coverage.csv', 'evidence.json', 'findings.csv', 'group_project_access.csv', 'manifest.json', 'project_access.csv', 'report.pdf', 'verify.mjs'] as const;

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
  // Coverage: a snapshot collected by this version carries its computed coverage. A snapshot from an earlier version carries only the literal flags
  // `usersComplete`/`projectsComplete`; those were asserted, never verified, so such a snapshot is described as legacy and is neither upgraded nor rewritten.
  const legacy = !hasCoverage(c);
  if (legacy && (c.usersComplete !== true || c.projectsComplete !== true)) throw new Error('EVIDENCE_SNAPSHOT_PARTIAL');
  const cov: any = legacy ? legacyCoverage() : c.coverage;
  const covComplete = cov.overall === 'COMPLETE', projectsComplete = cov.projects.state === 'COMPLETE', accountsComplete = cov.accounts.state === 'COMPLETE';
  const adminEvaluated = snapshot.evaluation.globalAdmins === 'EVALUATED_BY_GROUP_NAME';
  const adminCount = snapshot.exposure?.globalAdminCount ?? 0;
  const projects = snapshot.projectInventory as any[];
  const g: any = snapshot.accessGrants && typeof snapshot.accessGrants === 'object' ? snapshot.accessGrants
    : { status: 'NOT_EVALUATED', reason: 'SNAPSHOT_PREDATES_ACCESS_GRANTS', schemesRead: 0, projectsEvaluated: 0, projectsFailed: 0, jiraCalls: 0, projects: [], groupProjectAccess: [], findings: [], limitations: [] };
  const grantsOk = g.status === 'EVALUATED' || g.status === 'PARTIAL';
  const observations: Array<{ id: string; severity: 'INFO' | 'ATTENTION'; text: string }> = [];
  for (const f of g.findings as any[]) observations.push({ id: f.id, severity: f.severity === 'LOW' || f.severity === 'INFO' ? 'INFO' : 'ATTENTION',   // R76c: an unknown severity is ATTENTION, never INFO
    text: `${f.title}: ${f.detected}` });
  if (!covComplete) observations.push({
    id: legacy ? 'COVERAGE_LEGACY_ASSERTED' : 'COVERAGE_NOT_COMPLETE', severity: 'ATTENTION',
    text: (legacy ? LEGACY_STATEMENT + '. ' : `Coverage is ${cov.overall}, not COMPLETE: ${describeIncomplete(cov).join(' ')} `) + 'Absence of findings is not an all-clear for the parts that were not read.',
  });
  observations.push({ id: 'ACCOUNT_MIX', severity: 'INFO', text: `${ub.atlassian} Atlassian accounts, ${ub.customer} customer accounts, ${ub.app} app accounts, ${ub.other} other.` });
  if (ub.customer > 0) observations.push({ id: 'CUSTOMER_ACCOUNTS_PRESENT', severity: 'ATTENTION', text: `${ub.customer} customer (portal) accounts exist. Whether any are outside your organisation cannot be determined from this evidence.` });
  if (ub.inactive > 0) observations.push({ id: 'INACTIVE_ACCOUNTS', severity: 'INFO', text: `${ub.inactive} accounts are inactive.` });
  if (adminEvaluated && t.totalUsers > 0 && adminCount / t.totalUsers > 0.1) observations.push({ id: 'ADMIN_DENSITY', severity: 'ATTENTION', text: `${adminCount} users (${(100 * adminCount / t.totalUsers).toFixed(1)}%) are members of an administrator group.` });
  if (!adminEvaluated || adminCount === 0) observations.push({ id: 'ADMINS_NOT_ESTABLISHED', severity: 'ATTENTION', text: 'No administrator group membership could be established by group name. This does not mean there are no administrators.' });
  return {
    schema: 'firsttry-evidence/4',
    collection: {
      snapshotId: String(snapshot.snapshotId ?? ''),
      collectedAtUtc: c.collectedAtUtc,
      collectionDurationMs: c.durationMs,
      collector: { appVersion: String(c.appVersion ?? ctx.appVersion), buildSha: String(snapshot.buildShaShort ?? ctx.buildSha) },
      siteRef: String(snapshot.siteId ?? ''),
      // Statements about HOW the data was collected must be true for the snapshot they describe. A legacy snapshot never had a second (administrator) project listing.
      method: legacy
        ? (grantsOk ? 'Jira Cloud REST API v3, read-only; accounts and projects as the FirstTry app, permission grants as the invoking Jira administrator' : 'Jira Cloud REST API v3, read-only, called as the FirstTry app')
        : (grantsOk ? 'Jira Cloud REST API v3, read-only; accounts and projects as the FirstTry app, a second project listing and the permission grants as the invoking Jira administrator' : 'Jira Cloud REST API v3, read-only; accounts and projects as the FirstTry app, a second project listing as the invoking Jira administrator'),
      sources: ['GET /rest/api/3/users/search', 'GET /rest/api/3/project/search', ...(legacy ? [] : ['GET /rest/api/3/project/search (as the invoking administrator)']), 'GET /rest/api/3/user/groups?accountId=', ...(grantsOk ? ['GET /rest/api/3/permissionscheme?expand=all', 'GET /rest/api/3/project/{key}/permissionscheme', 'GET /rest/api/3/project/{key}/role', 'GET /rest/api/3/project/{key}/role/{id}'] : [])],
      pagination: { usersPages: c.usersPages, projectsPages: c.projectsPages, adminProjectsPages: legacy ? null : (c.adminProjectsPages ?? 0) },
      coverage: cov,
      jiraCalls: c.jiraCalls,
    },
    scope: legacy
      ? (grantsOk ? 'Accounts the app could list via user search, the projects the app could read (the collecting version made no administrator comparison of the project list), administrator-group membership by group name, and Browse/Administer project grants held through permission schemes and project roles. Not covered: issue content, workflows, apps, audit log, issue-level security.' : 'Accounts the app could list via user search, the projects the app could read (the collecting version made no administrator comparison of the project list), and administrator-group membership by group name. Permission grants were not evaluated. Not covered: issue content, workflows, apps, audit log.')
      : grantsOk ? 'Accounts the app can list via user search, the projects the app can read (compared with the project listing of the collecting administrator: see collection.coverage for what was and was not covered), administrator-group membership by group name, and Browse/Administer project grants held through permission schemes and project roles. Not covered: issue content, workflows, apps, audit log, issue-level security, archived and deleted projects.' : 'Accounts the app can list via user search, the projects the app can read (see collection.coverage), and administrator-group membership by group name. Permission grants were not evaluated. Not covered: issue content, workflows, apps, audit log, archived and deleted projects.',
    accounts: { total: t.totalUsers, active: t.activeUsers, inactive: ub.inactive, byType: { atlassian: ub.atlassian, customer: ub.customer, app: ub.app, other: ub.other } },
    administrators: { status: adminEvaluated ? 'EVALUATED_BY_GROUP_NAME' : 'NOT_EVALUATED', memberCount: adminCount, matchedGroupNames: snapshot.adminGroupNames ?? [], note: 'Detected by membership of groups named jira-administrators, site-admins or jira-admins-*. A differently named administrator group is not recognised.' },
    projects: { total: projects.length, inventory: projects },
    accessGrants: { status: g.status, reason: g.reason ?? null, schemesRead: g.schemesRead, projectsEvaluated: g.projectsEvaluated, projectsFailed: g.projectsFailed, failedByCode: g.failedByCode ?? {}, findings: g.findings, projects: g.projects, groupProjectAccess: g.groupProjectAccess },
    evaluation: {
      accountTypeBreakdown: accountsComplete ? 'EVALUATED' : 'PARTIAL',
      administrators: adminEvaluated ? 'EVALUATED_BY_GROUP_NAME' : 'NOT_EVALUATED',
      // EVALUATED only when the permission analysis succeeded AND the project inventory is established as complete; otherwise the finding set covers only part of the site.
      publicProjectAccess: g.status === 'EVALUATED' && projectsComplete ? 'EVALUATED' : g.status === 'EVALUATED' || g.status === 'PARTIAL' ? 'PARTIAL' : 'NOT_EVALUATED',
      customerAccountOrganisationalAffiliation: 'NOT_EVALUATED',
      permissionSchemes: g.status,
      groupToProjectAccess: g.status === 'EVALUATED' && !projectsComplete ? 'PARTIAL' : g.status,
      driftAgainstBaseline: 'NOT_AVAILABLE',
    },
    limitations: [
      ...(legacy ? [LEGACY_STATEMENT + '.'] : []),
      ...(cov.limitations as string[]),
      ...(grantsOk ? (g.limitations as string[]) : [`Permission grants were not evaluated (${g.reason ?? g.status}). Public (anonymous) access, group-to-project access and permission schemes are therefore unknown, not absent.`]),
      'The isPrivate flag in the project inventory is a team-managed visibility setting, not an access-control statement.',
      'Customer accounts are portal accounts; this evidence does not establish whether they belong to external organisations.',
      'Administrators are identified by group name only.',
      'No account names, e-mail addresses or account identifiers are stored or exported.',
      'This pack is unsigned: it proves integrity (consistency and non-modification since export), not who produced it.',
    ],
    observations,
    generatedAtUtc: ctx.generatedAtUtc,
  };
}

export function renderReport(evidence: any, evidenceHash: string, extra?: PdfLine[]): Buffer {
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
  const cov = evidence.collection.coverage;
  p(`Coverage state: ${cov.overall}`);
  if (cov.overall !== 'COMPLETE') {
    L.push({ text: cov.legacy ? 'LEGACY SNAPSHOT - completeness not verified' : 'COVERAGE IS NOT COMPLETE', bold: true, size: 12, gap: 6 });
    p(`NOT an all-clear: ${cov.legacy ? cov.statement : 'parts of the site were not read or could not be verified as read'}. Absence of findings below says nothing about them.`);
    for (const d of describeIncomplete(cov)) p('- ' + d);
  }
  p(`Administrator-group members: ${evidence.administrators.memberCount} (${evidence.administrators.status}).`);
  h('Findings and observations');
  for (const o of evidence.observations) p(`[${o.severity}] ${o.text}`);
  const ag = evidence.accessGrants;
  h('Access findings');
  if (ag.status === 'NOT_EVALUATED') p(`Permission grants were not evaluated (${ag.reason ?? 'unknown reason'}). No access findings are available: absence of findings here does NOT mean absence of risk.`);
  else {
    if (ag.status === 'PARTIAL') p(`Partial: ${ag.reason}`);
    p(`${ag.projectsEvaluated} project(s) evaluated against ${ag.schemesRead} permission scheme(s).`);
    if (ag.findings.length === 0) p(evidence.collection.coverage.overall === 'COMPLETE' ? 'No access findings were raised for the evaluated projects.' : 'No access findings were raised for the evaluated projects. This is NOT an all-clear: see the coverage statement above.');
    for (const f of ag.findings) {
      L.push({ text: `[${f.severity}] ${f.title}`, bold: true, gap: 6 });
      p(`Detected: ${f.detected}`);
      p(`Applies to: ${f.appliesTo.join(', ')}`);
      p(`Why: ${f.why}`);
      p(`Evidence: ${f.evidence.join('; ')}`);
      p(`Limits: ${f.limitations.join(' ')}`);
      p(`Investigate: ${f.investigate}`);
    }
    h('Groups with access to projects (first 40 rows; full table in group_project_access.csv)');
    for (const r of ag.groupProjectAccess.slice(0, 40)) p(`${r.group}  ${r.projectKey}  ${r.permission}  via ${r.via}`);
  }
  h('What was evaluated');
  for (const [k, v] of Object.entries(evidence.evaluation)) p(`${k}: ${v}`);
  h('Scope');
  p(evidence.scope);
  h('Method and completeness');
  p(`${evidence.collection.method}. Sources: ${evidence.collection.sources.join('; ')}.`);
  const ap = evidence.collection.pagination.adminProjectsPages;
  p(`Pages read: users ${evidence.collection.pagination.usersPages}, projects (app) ${evidence.collection.pagination.projectsPages}${ap === null ? '' : `, projects (administrator) ${ap}`}. Jira calls: ${evidence.collection.jiraCalls}.`);
  if (ap === null) p('Administrator project listing: not recorded by the collecting version.');
  h('Coverage by dataset');
  for (const k of COVERAGE_DATASETS) p(`${k}: ${cov[k].state}${cov[k].reason ? ' (' + cov[k].reason + ')' : ''} - ${cov[k].summary}`);
  h('Limitations');
  for (const l of evidence.limitations) p('- ' + l);
  h('Project inventory');
  for (const pr of evidence.projects.inventory) p(`${pr.key}  ${pr.name}  (${pr.projectTypeKey}, ${pr.style}${pr.isPrivate ? ', isPrivate flag set' : ''})`);
  // Additive (format 5): extra sections are appended before the integrity statement; with no extra lines the output is byte-identical to format 4.
  if (extra) for (const l of extra) L.push(l);
  h('Integrity');
  p('Verify with: node verify.mjs <this-zip>. Verification proves integrity only, not authenticity or origin.');
  return buildPdf(L, 'FirstTry evidence report');
}

/** RFC 4180 CSV. No cell contains a line break (so rows can be counted); cells that a spreadsheet would read as a formula are neutralised. */
function csv(header: string[], rows: Array<Array<string | number | boolean>>): string {
  const cell = (v: string | number | boolean) => {
    let t = String(v).replace(/[\r\n]+/g, ' ');
    if (/^[=+\-@\t]/.test(t)) t = "'" + t;
    return /[",]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  return [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** coverage.csv rows, one per dataset plus the overall state. Identical to the function in verify.mjs. */
export function coverageCsv(cov: any): string {
  return csv(['dataset', 'state', 'reason', 'summary'], [...COVERAGE_DATASETS.map(k => [k, cov[k].state, cov[k].reason ?? '', cov[k].summary]), ['overall', cov.overall, '', cov.legacy ? cov.statement : '']]);
}

/** Row appended to findings.csv whenever coverage is not COMPLETE, so that a findings file without findings is never read as an all-clear. Identical to the function in verify.mjs. */
export function coverageNoticeRow(cov: any): string[] | null {
  if (cov.overall === 'COMPLETE') return null;
  return [cov.legacy ? 'COVERAGE_LEGACY_ASSERTED' : 'COVERAGE_NOT_COMPLETE', 'NOTICE', 'Coverage is not complete', `Coverage state: ${cov.overall}. ${cov.legacy ? cov.statement : 'See coverage.csv for the datasets that were not read.'}`, '', 'An empty or short findings list is not an all-clear for datasets that were not read.', 'coverage.csv', '', 'Read coverage.csv and the coverage section of report.pdf together with these findings.'];
}

export function buildCsvFiles(evidence: any): Record<string, string> {
  const ag = evidence.accessGrants;
  const acc = (a: any) => [a.anyone, a.anyLoggedIn, Array.from(new Set((a.groups as any[]).map(x => x.name))).join('; '), (a.roles as string[]).join('; '), a.directUserGrants, a.roleUserActors, (a.dynamicHolders as string[]).join('; ')];
  return {
    'coverage.csv': coverageCsv(evidence.collection.coverage),
    'findings.csv': csv(['finding_id', 'severity', 'title', 'detected', 'applies_to_projects', 'why', 'evidence_sources', 'limitations', 'suggested_investigation'],
      [...ag.findings.map((f: any) => [f.id, f.severity, f.title, f.detected, f.appliesTo.join('; '), f.why, f.evidence.join('; '), f.limitations.join(' '), f.investigate]), ...(coverageNoticeRow(evidence.collection.coverage) ? [coverageNoticeRow(evidence.collection.coverage) as string[]] : [])]),
    'project_access.csv': csv(['project_key', 'project_name', 'project_style', 'permission_scheme', 'permission', 'anonymous', 'any_logged_in_user', 'groups', 'project_roles', 'direct_user_grants', 'users_in_roles', 'dynamic_holders'],
      ag.projects.flatMap((p: any) => [['BROWSE_PROJECTS', p.browse], ['ADMINISTER_PROJECTS', p.administer]].map(([perm, a]: any) => [p.key, p.name, p.style, p.schemeName, perm, ...acc(a)]))),
    'group_project_access.csv': csv(['group', 'project_key', 'permission', 'granted_via', 'permission_scheme'],
      ag.groupProjectAccess.map((r: any) => [r.group, r.projectKey, r.permission, r.via, r.schemeName])),
  };
}

export function readmeText(): string {
  return [
    'FirstTry Evidence Pack (format firsttry-evidence-pack/4)',
    '',
    'Files: manifest.json, evidence.json, report.pdf, coverage.csv, findings.csv, project_access.csv, group_project_access.csv, README.txt, verify.mjs',
    'Read coverage.csv (or the coverage section of report.pdf) together with the findings: an empty findings.csv is an all-clear only for datasets whose coverage is COMPLETE. PARTIAL, UNKNOWN and FAILED mean part of the site was not read.',
    'Packs from an earlier release (format 2 or 3) assert completeness that was never verified; verify.mjs still verifies them, and a snapshot re-exported by this release is marked legacy.',
    'The CSV files hold the same access findings as evidence.json in spreadsheet form (group names, role names and project keys; no account identifiers). When coverage is not COMPLETE, findings.csv ends with a COVERAGE_NOT_COMPLETE (or COVERAGE_LEGACY_ASSERTED) notice row.',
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
    ...Object.fromEntries(Object.entries(buildCsvFiles(evidence)).map(([k, v]) => [k, Buffer.from(v, 'utf8')])),
    'verify.mjs': Buffer.from(VERIFIER_SOURCE, 'utf8'),
  };
  const manifest = {
    format: PACK_FORMAT,
    formatVersion: PACK_FORMAT_VERSION,
    generatedAtUtc: ctx.generatedAtUtc,
    evidenceSchema: evidence.schema,
    coverageOverall: evidence.collection.coverage.overall,
    evidenceCanonicalSha256: evidenceHash,
    files: Object.keys(body).sort().map(path => ({ path, bytes: body[path].length, sha256: sha256(body[path]) })),
    integrityNote: 'Unsigned. Verifies consistency and non-modification only; does not prove origin.',
  };
  const files: Record<string, Buffer> = { ...body, 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') };
  const zip = Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: files[path] }))));
  return { zip, manifest, files, evidenceHash };
}
