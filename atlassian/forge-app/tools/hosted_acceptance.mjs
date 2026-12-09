#!/usr/bin/env node
/**
 * Owner-side hosted acceptance checklist (R68). Runs on the OWNER's machine against a recording the owner makes by hand on an approved staging site; this script never contacts Jira, Forge or
 * any network, holds no credentials and deploys nothing. Commands:
 *   node tools/hosted_acceptance.mjs steps              numbered steps per area (what to do and what to write down)
 *   node tools/hosted_acceptance.mjs template > ev.json an empty evidence file (null = not run)
 *   node tools/hosted_acceptance.mjs verify ev.json     checks the file: NOT_RUN / INCOMPLETE / VERIFIED / FAILED per area; exit 0 only when nothing FAILED and the header is valid
 * A file that contains anything that looks like a secret or an e-mail address is REFUSED (exit 3). VERIFIED here means "the recorded values satisfy the stated thresholds", not that the feature is
 * delivered: a feature becomes HOSTED_PROVEN only when its row is VERIFIED at an exact SHA and the file is attached to the evidence ledger.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const LIMIT_SECONDS = 26;
const n = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const b = (v) => typeof v === 'boolean';
const s = (v) => typeof v === 'string' && v.length > 0 && v.length <= 300;
export const AREAS = [
  { id: 'collection_full', title: 'Admin FULL collection', steps: ['As a Jira administrator start a FULL collection from the first-run guide.', 'Repeat while it continues; note each call duration (browser network panel).', 'Open the collection status and note the coverage per dataset.'],
    fields: { committed: b, calls: n, longestCallSeconds: n, jiraPointsUsed: n, saw429: b, coverageStates: s }, check: (e) => (e.committed === true && e.longestCallSeconds <= LIMIT_SECONDS ? null : 'must be committed and every call within 26 s') },
  { id: 'app_identity', title: 'App-identity access to deep datasets', steps: ['With the scheduled collection switched on, read the permission-scheme and project-role datasets as the app identity (no administrator).', 'Write down whether it was allowed.'],
    fields: { permissionSchemesAsApp: (v) => v === 'ALLOWED' || v === 'REFUSED', httpStatus: n }, check: () => null },
  { id: 'app_identity_deep', title: 'App identity: project-scheme mapping and project roles', steps: ['With no user present (scheduled or queue run) read GET /project/{key}/permissionscheme, GET /project/{key}/role and GET /project/{key}/role/{id} as the app identity for projects the app can see.', 'Write down each HTTP status and whether the roles of a project the app cannot browse are refused.'],
    fields: { mappingAsApp: (v) => v === 'ALLOWED' || v === 'REFUSED', rolesAsApp: (v) => v === 'ALLOWED' || v === 'REFUSED', roleByIdAsApp: (v) => v === 'ALLOWED' || v === 'REFUSED', httpStatusOnRefusal: n }, check: () => null },
  { id: 'inventory_fields', title: 'Field inventory', steps: ['Press "Take field inventory snapshot"; if it pauses press again.', 'Confirm the field list response includes screens count, contexts count and last used.', 'Interrupt once (close the tab mid-read) and press the button again.'],
    fields: { expansionsReturned: b, pageSizeLimit: n, pointsPerPage: n, resumedAfterInterruption: b, complete: b, longestCallSeconds: n }, check: (e) => (e.resumedAfterInterruption === true && e.longestCallSeconds <= LIMIT_SECONDS ? null : 'must resume after interruption and stay within 26 s per call') },
  { id: 'catalogues', title: 'Groups and issue types', steps: ['Take a snapshot on a site with many groups.', 'Check the group catalogue count against Jira user management and that group ids are present.', 'Check issue types as an administrator.'],
    fields: { groupBulkPageSize: n, groupIdPresent: b, issueTypeShapeOk: b, pointsPerCall: n }, check: (e) => (e.groupIdPresent === true && e.issueTypeShapeOk === true ? null : 'group ids and the issue type shape must be as expected') },
  { id: 'queue_scheduler', title: 'Queue and scheduler', steps: ['Switch on the opt-in schedule and wait for two hourly runs.', 'Note pump and consumer durations, duplicate deliveries and the drift records listed in the drift review.', 'Interrupt one run if you can and note recovery.'],
    fields: { pumpSeconds: n, consumerSeconds: n, duplicateDeliveries: n, recoveredAfterInterruption: b, driftRecords: n }, check: (e) => (e.pumpSeconds <= 55 && e.consumerSeconds <= 300 ? null : 'pump must be within 55 s and consumer within 300 s') },
  { id: 'export_pack', title: 'Format 5 export', steps: ['Press "Download evidence pack (format 5)" in the first-run guide.', 'Verify the file offline: node tools/verify_evidence_pack.mjs <file>.', 'Change one byte of a copy and verify again.'],
    fields: { fileBytes: n, seconds: n, verifierOk: b, tamperFails: b }, check: (e) => (e.verifierOk === true && e.tamperFails === true ? null : 'the pack must verify and a changed byte must fail') },
  { id: 'inventory_file', title: 'Inventory file and comparison', steps: ['Download the inventory file; press the comparison with a file from a second staging site.', 'Read the name candidates with a person who knows both sites.'],
    fields: { fileBytes: n, fileUnderLimit: b, verifyOk: b, compareReviewedByPerson: b }, check: (e) => (e.verifyOk === true && e.fileUnderLimit === true ? null : 'the file must verify and be under the 4 MiB limit') },
  { id: 'first_run', title: 'First-run flow', steps: ['Give a new administrator only the guide and a stopwatch.', 'Record the number of steps, the time to the first reviewed result and any error text shown.'],
    fields: { steps: n, secondsToFirstResult: n, errorsMet: s }, check: () => null },
  { id: 'accessibility', title: 'Accessibility', steps: ['Use the guide, preflight and review panels with the keyboard only.', 'Repeat with a screen reader.'],
    fields: { keyboardOnlyOk: b, screenReaderOk: b, defectsFound: n }, check: (e) => (e.keyboardOnlyOk === true && e.screenReaderOk === true ? null : 'keyboard and screen reader use must work') },
  { id: 'sharing_inventory', title: 'Filters and dashboards', steps: ['As a Jira administrator open the filters and dashboards review.', 'Compare the counts with Jira filters and dashboards pages; note the page size and whether sharePermissions are returned.', 'Repeat as a user without Administer Jira and note what changes.'],
    fields: { sharePermissionsReturned: b, pageSizeLimit: n, countsMatchJira: b, nonAdminSeesFewer: b, longestCallSeconds: n }, check: (e) => (e.sharePermissionsReturned === true && e.longestCallSeconds <= LIMIT_SECONDS ? null : 'sharing must be returned and every call within 26 s') },
  { id: 'project_review', title: 'Project configuration review', steps: ['Enter one project key and press "Show project review" with the keyboard only.', 'Compare the scheme and the browse and administer access with the Jira project permissions page.'],
    fields: { schemeMatchesJira: b, accessMatchesJira: b, keyboardOnlyOk: b }, check: (e) => (e.schemeMatchesJira === true && e.accessMatchesJira === true && e.keyboardOnlyOk === true ? null : 'scheme and access must match Jira and work by keyboard') },
  { id: 'role_direct_read', title: 'Project role read by id (cheaper pattern)', steps: ['In a FULL collection read the role of a project by id without listing roles first.', 'Note the status for a role id that does not exist for a project and the points one role read costs.'],
    fields: { everyRoleIdReturned: b, missingRoleStatus: n, pointsPerRoleRead: n }, check: (e) => (e.everyRoleIdReturned === true ? null : 'every role id used by a scheme must be readable for every project') },
  { id: 'wrap_up_quota', title: 'Large-site collection pacing and wrap-up', steps: ['On a large staging site run a FULL collection to the end or to the deadline reserve.', 'Write down the observed points per hour allowed, every 429, the total hours and whether a partial run was saved.', 'Write down the tier or limit shown in the Atlassian rate limit documentation for this app.'],
    fields: { observedPointsPerHour: n, saw429: b, totalHours: n, partialRunSaved: b, tierKnown: s }, check: (e) => (e.totalHours <= 168 || e.partialRunSaved === true ? null : 'a run over the 7-day deadline must save a partial run') },
  { id: 'support_details', title: 'Support details', steps: ['Press "Download support details (text)".', 'Read the file for any name, address or account identifier.'],
    fields: { fileBytes: n, containsPersonalData: b }, check: (e) => (e.containsPersonalData === false ? null : 'the file must hold no personal data') },
  { id: 'deletion', title: 'Delete-all', steps: ['Run delete-all.', 'List every key family and the actor secret.'],
    fields: { keysLeft: n, secretLeft: b }, check: (e) => (e.keysLeft === 0 && e.secretLeft === false ? null : 'nothing may be left') },
  { id: 'security', title: 'Refusals', steps: ['As a non-administrator call every key.', 'Open the app from another site.'],
    fields: { nonAdminRefusedAll: b, crossSiteRefused: b }, check: (e) => (e.nonAdminRefusedAll === true && e.crossSiteRefused === true ? null : 'every key must refuse a non-administrator and another site') },
];
const HEADER = { sha: (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v), site: s, date: (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v), operator: s };

export function template() {
  return { header: Object.fromEntries(Object.keys(HEADER).map((k) => [k, null])), areas: Object.fromEntries(AREAS.map((a) => [a.id, Object.fromEntries(Object.keys(a.fields).map((k) => [k, null]))])) };
}
const SECRET = /(bearer\s+[a-z0-9._-]{8,}|token\s*[:=]\s*\S{8,}|api[_-]?key|password|secret\s*[:=]|(?<![0-9A-Za-z+/])(?![0-9a-f]{40}(?![0-9A-Za-z+/]))[A-Za-z0-9+/]{40,}={0,2}|[\w.+-]+@[\w-]+\.[\w.]+)/i;
export function verifyEvidence(input) {
  if (SECRET.test(JSON.stringify(input))) return { refused: true, reason: 'The file looks like it contains a secret or an e-mail address. Remove it and use the synthetic site only.' };
  const header = input && input.header ? input.header : {}; const headerProblems = Object.entries(HEADER).filter(([k, f]) => !f(header[k])).map(([k]) => k);
  const areas = AREAS.map((a) => {
    const ev = (input && input.areas && input.areas[a.id]) || {}; const keys = Object.keys(a.fields);
    const filled = keys.filter((k) => ev[k] !== null && ev[k] !== undefined);
    if (filled.length === 0) return { id: a.id, title: a.title, status: 'NOT_RUN', note: null };
    const bad = keys.filter((k) => ev[k] !== null && ev[k] !== undefined && !a.fields[k](ev[k]));
    if (bad.length > 0) return { id: a.id, title: a.title, status: 'FAILED', note: `invalid value for: ${bad.join(', ')}` };
    if (filled.length < keys.length) return { id: a.id, title: a.title, status: 'INCOMPLETE', note: `missing: ${keys.filter((k) => !filled.includes(k)).join(', ')}` };
    const fail = a.check(ev); return fail ? { id: a.id, title: a.title, status: 'FAILED', note: fail } : { id: a.id, title: a.title, status: 'VERIFIED', note: null };
  });
  const failed = areas.some((x) => x.status === 'FAILED') || headerProblems.length > 0 && areas.some((x) => x.status !== 'NOT_RUN');
  return { refused: false, headerProblems, areas, ok: !failed, summary: Object.fromEntries(['VERIFIED', 'INCOMPLETE', 'NOT_RUN', 'FAILED'].map((k) => [k, areas.filter((x) => x.status === k).length])) };
}
export function stepsText() { return AREAS.map((a, i) => `${i + 1}. ${a.title}\n${a.steps.map((t, k) => `   ${String.fromCharCode(97 + k)}) ${t}`).join('\n')}\n   write down: ${Object.keys(a.fields).join(', ')}`).join('\n\n'); }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'steps') { process.stdout.write(stepsText() + '\n'); }
  else if (cmd === 'template') { process.stdout.write(JSON.stringify(template(), null, 2) + '\n'); }
  else if (cmd === 'verify' && file) {
    let data; try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { process.stderr.write('Cannot read a JSON file.\n'); process.exit(2); }
    const r = verifyEvidence(data);
    if (r.refused) { process.stderr.write(r.reason + '\n'); process.exit(3); }
    for (const a of r.areas) process.stdout.write(`${a.status.padEnd(10)} ${a.title}${a.note ? ` (${a.note})` : ''}\n`);
    if (r.headerProblems.length) process.stdout.write(`HEADER INVALID: ${r.headerProblems.join(', ')}\n`);
    process.stdout.write(`summary ${JSON.stringify(r.summary)}\n`); process.exit(r.ok ? 0 : 1);
  } else { process.stderr.write('usage: hosted_acceptance.mjs steps | template | verify <file>\n'); process.exit(2); }
}
