/** Server-built display models of the deep effective-access views (R77 EFFCOV-DEEPER). Render-only data for the generic review panel; every row has a state word; nothing here says "no access". Pure. */
import type { ReviewDisplay, ReviewRow, RowState } from '../inventory/display';
import { GROUP_LIMITATIONS } from './groupMembers';
import { DEEP_NOT_EVALUATED, PERSON_LIMITATIONS, SECURITY_LIMITATIONS } from './personAccess';

const row = (state: RowState, label: string, detail: string): ReviewRow => ({ state, label, detail });
const NA = (id: string, title: string, reason: string, detail: string): ReviewDisplay => ({ id, title, statement: 'Nothing is shown rather than an empty result that could be mistaken for no access.', sections: [{ heading: 'Status', rows: [row('NOT_AVAILABLE', 'Not available', `Reason: ${reason}. ${detail}`)] }] });
const GROUPS_REASON: Readonly<Record<string, string>> = {
  GROUPS_NOT_PERMITTED: 'FirstTry could not read the groups of this person with your permissions. Nothing is known about their access.',
  GROUPS_PERSON_NOT_FOUND: 'No such person was found. Check the account identifier; nothing is known about access.',
  GROUPS_RATE_LIMITED: 'The platform asked FirstTry to slow down. Try again later; nothing was read.',
  GROUPS_UNREADABLE: 'The groups of this person could not be read. Nothing is known about their access.',
};

export function personAccessDisplay(r: any): ReviewDisplay {
  const id = 'personaccess', title = 'Effective access of one person';
  if (r.status === 'NOT_AVAILABLE') return NA(id, title, r.reason, 'Run a full collection with the permission datasets first.');
  if (r.status === 'PROJECT_NOT_EVALUATED') return NA(id, title, r.reason, 'That project was not evaluated in the newest collection (hidden from the collecting administrator or unreadable). It is unknown, not "no access".');
  if (typeof r.status === 'string' && r.status.startsWith('GROUPS_')) return NA(id, title, String(r.reason), `${GROUPS_REASON[r.status] ?? GROUPS_REASON.GROUPS_UNREADABLE}${r.retryAfterSeconds ? ` Retry after about ${r.retryAfterSeconds} seconds.` : ''}`);
  const s = r.summary;
  const head = [
    row('OBSERVED', `Person ${r.personRef}`, `${r.groupsRead} group(s) reported for this person. The account identifier is not stored.`),
    row('OBSERVED', `Stored collection ${String(r.evidence.runId).slice(0, 12)}`, `Collected ${r.evidence.collectedAtUtc}. Projects not evaluated in it: ${r.evidence.projectsNotEvaluated}${r.status === 'PARTIAL' ? '; the picture is PARTIAL' : ''}.`),
    row('OBSERVED', `${s.granted} permission(s) granted through a stored grant path`, `${s.notEstablished} not established (a class whose members are not stored); ${s.noGrantFound} with no grant found. "No grant found" is never "no access".`),
  ];
  const rows = (r.rows as any[]).map((x) => row(x.verdict === 'GRANTED' ? 'OBSERVED' : 'UNKNOWN', `${x.projectKey}: ${x.permission === 'BROWSE_PROJECTS' ? 'Browse' : 'Administer'}: ${String(x.verdict).toLowerCase().replace(/_/g, ' ')}`,
    x.verdict === 'GRANTED' ? x.via.join('; ') : x.verdict === 'NOT_ESTABLISHED' ? `Grants exist for classes that cannot be checked against this person: ${x.undetermined.join('; ')}` : 'No stored grant path names this person or a group of this person.'));
  return { id, title, statement: `${r.rowsTotal} row(s)${r.truncated ? `; ${r.rows.length} shown` : ''}. Not a certification and not a statement about a specific issue.`,
    sections: [{ heading: 'Coverage', rows: head }, { heading: `Projects (${r.rows.length} of ${r.rowsTotal})`, rows: rows.length ? rows : [row('NOT_AVAILABLE', 'No project rows', 'The stored collection holds no evaluated project.')] },
      { heading: 'Limits', rows: [...PERSON_LIMITATIONS.map((t) => row('UNKNOWN', 'Limit', t)), ...DEEP_NOT_EVALUATED.map((x) => row('UNKNOWN', x.layer, x.reason))] }] };
}

export function issueSecurityDisplay(r: any): ReviewDisplay {
  const id = 'issuesecurity', title = 'Issue-level security by project';
  if (r.status === 'NOT_AVAILABLE') return NA(id, title, r.reason, 'Run a full collection with the permission datasets first.');
  const st = (o: any): RowState => (o.state === 'LEVELS_VISIBLE' ? 'ATTENTION' : o.state === 'NONE_VISIBLE' ? 'UNKNOWN' : o.state === 'NOT_PERMITTED' ? 'NOT_PERMITTED' : 'PARTIAL');
  const detail = (o: any): string => o.state === 'LEVELS_VISIBLE' ? `${o.levelCount} security level(s) visible: ${o.levelNames.join(', ')}. Issues in this project may be hidden from people who hold project access.`
    : o.state === 'NONE_VISIBLE' ? 'No security level is visible to you. This does not prove that the project has no issue security scheme.' : o.state === 'NOT_PERMITTED' ? 'Not permitted to read the security levels of this project.'
    : o.state === 'PROJECT_NOT_VISIBLE' ? 'The project is not visible to you; nothing is known.' : o.state === 'NOT_READ_RATE_LIMITED' ? 'Not read: The platform asked FirstTry to slow down.' : o.state === 'NOT_READ_OUT_OF_TIME' ? 'Not read: the time budget of this request ended.' : 'The security levels could not be read; nothing is known.';
  const s = r.summary;
  return { id, title, statement: `${r.outcomes.length} of ${r.projectsKnown} project(s) read in this request${r.nextOffset !== null ? '; more are available' : ''}. Not a certification.`,
    sections: [{ heading: 'Summary', rows: [row('OBSERVED', `Stored collection ${String(r.evidence.runId).slice(0, 12)}`, `Collected ${r.evidence.collectedAtUtc}.`), row(s.withLevels > 0 ? 'ATTENTION' : 'UNKNOWN', `${s.withLevels} project(s) with visible security levels`, `${s.noneVisible} with none visible; ${s.notRead} not read.${r.retryAfterSeconds ? ` Retry after about ${r.retryAfterSeconds} seconds.` : ''}`)] },
      { heading: `Projects (${r.outcomes.length})`, rows: r.outcomes.map((o: any) => row(st(o), `${o.projectKey}: ${String(o.state).toLowerCase().replace(/_/g, ' ')}`, detail(o))) },
      { heading: 'Limits', rows: SECURITY_LIMITATIONS.map((t) => row('UNKNOWN', 'Limit', t)) }] };
}

const MEMBERS_REASON: Readonly<Record<string, string>> = {
  MEMBERS_NOT_PERMITTED: 'FirstTry could not read the members of this group with your permissions. Nothing is known about who is in it.',
  MEMBERS_GROUP_NOT_FOUND: 'No such group was found. Check the group name; nothing is known.',
  MEMBERS_RATE_LIMITED: 'The platform asked FirstTry to slow down. Try again later; nothing was read.',
  MEMBERS_UNREADABLE: 'The members of this group could not be read. Nothing is known about who is in it.',
};
export function groupMembersDisplay(r: any): ReviewDisplay {
  const id = 'groupmembers', title = 'Who is in a group and what it can reach';
  if (r.status === 'NOT_AVAILABLE') return NA(id, title, r.reason, 'Run a full collection with the permission datasets first.');
  if (typeof r.status === 'string' && r.status.startsWith('MEMBERS_')) return NA(id, title, String(r.reason), `${MEMBERS_REASON[r.status] ?? MEMBERS_REASON.MEMBERS_UNREADABLE}${r.retryAfterSeconds ? ` Retry after about ${r.retryAfterSeconds} seconds.` : ''}`);
  const partial = r.status === 'PARTIAL';
  const head = [
    row(partial ? 'PARTIAL' : 'OBSERVED', `${r.membersRead} member(s) read${r.membersTotal !== null ? ` of ${r.membersTotal}` : ''}`, partial ? `PARTIAL: ${r.stoppedBy === 'MEMBERS_RATE_LIMITED' ? 'the platform asked FirstTry to slow down' : r.stoppedBy === 'MEMBERS_OUT_OF_TIME' ? 'the time budget ended' : 'the page limit was reached'}; more members may exist. Do not read this list as everyone.` : `All pages were read. ${r.activeRead} active. Members are not stored.`),
    row('OBSERVED', `Stored collection ${String(r.evidence.runId).slice(0, 12)}`, `Collected ${r.evidence.collectedAtUtc}. Projects not evaluated in it: ${r.evidence.projectsNotEvaluated}.`),
  ];
  const grants = (r.grants.rows as any[]).map((x) => row('OBSERVED', `${x.projectKey}: ${x.permission === 'BROWSE_PROJECTS' ? 'Browse' : 'Administer'}`, x.path));
  const members = (r.members as any[]).map((m) => row(m.active ? 'OBSERVED' : 'UNKNOWN', `Member ${m.ref}`, `${m.kind}${m.active ? '' : ', inactive'}`));
  return { id, title, statement: `${r.grants.total} stored grant path(s) name this group. Not a certification of who can do what.`,
    sections: [{ heading: 'Coverage', rows: head },
      { heading: `Grant paths of this group (${r.grants.rows.length} of ${r.grants.total})`, rows: grants.length ? grants : [row('UNKNOWN', 'No grant found', 'No stored grant path names this group. This is not "no access".')] },
      { heading: `Members (${members.length} of ${r.membersRead} read)`, rows: members.length ? members : [row('UNKNOWN', 'No members listed', 'The platform listed no members; this is not a statement about access.')] },
      { heading: 'Limits', rows: [...GROUP_LIMITATIONS.map((t) => row('UNKNOWN', 'Limit', t)), ...DEEP_NOT_EVALUATED.map((x) => row('UNKNOWN', x.layer, x.reason))] }] };
}
