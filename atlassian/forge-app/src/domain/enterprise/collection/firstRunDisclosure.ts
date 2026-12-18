/**
 * First-run disclosure and per-kind readability (R77 D1, XP18/P01). Pure; no Jira call, no authority decision. Two things a new administrator asks before the first collection:
 *  1. what FirstTry reads, what it saves and what it never does (static wording, kept truthful to the manifest: scopes read:jira-user, read:jira-work, storage:app);
 *  2. for each kind of data a collection reads, whether the LAST collection could read it: READABLE, PARTLY_READABLE, NOT_READABLE or UNKNOWN (never assumed readable before a collection
 *     has run; the readability of a kind is established only by a collection that tried it, as the same administrator or the app).
 * Input is the status view the server already computes; it is treated as untrusted shape (a malformed row is UNKNOWN, never READABLE).
 */
export type Readability = 'READABLE' | 'PARTLY_READABLE' | 'NOT_READABLE' | 'UNKNOWN';
export interface DatasetObservation { readonly kind: string; readonly state: string; readonly freshness: string; readonly reason: string | null }
export interface DatasetReadiness { readonly kind: string; readonly label: string; readonly readability: Readability; readonly stale: boolean; readonly detail: string }

/** The kinds a first collection reads in this build, in the order the collection reads them, with the plain-language label shown to the administrator. */
export const FIRST_COLLECTION_KINDS: ReadonlyArray<{ readonly kind: string; readonly label: string; readonly scope: 'read:jira-user' | 'read:jira-work' }> = Object.freeze([
  { kind: 'accounts', label: 'Jira accounts', scope: 'read:jira-user' },
  { kind: 'projects', label: 'Projects', scope: 'read:jira-work' },
  { kind: 'projectSchemeMapping', label: 'Which permission scheme each project uses', scope: 'read:jira-work' },
  { kind: 'projectRoles', label: 'Project roles', scope: 'read:jira-work' },
  { kind: 'permissionSchemes', label: 'Permission schemes', scope: 'read:jira-work' },
]);

const REASON_TEXT: Readonly<Record<string, string>> = Object.freeze({
  NOT_COLLECTED: 'Not tested yet. Nothing has been collected, so it is not known whether this can be read.',
});
const knownState = (s: unknown): s is 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'UNKNOWN' => s === 'COMPLETE' || s === 'PARTIAL' || s === 'FAILED' || s === 'UNKNOWN';

export function buildDatasetReadiness(observed: readonly unknown[] | null | undefined): readonly DatasetReadiness[] {
  const rows = Array.isArray(observed) ? observed : [];
  return Object.freeze(FIRST_COLLECTION_KINDS.map(({ kind, label }): DatasetReadiness => {
    const o = rows.find((r) => !!r && typeof r === 'object' && (r as DatasetObservation).kind === kind) as DatasetObservation | undefined;
    if (!o || !knownState(o.state)) return Object.freeze({ kind, label, readability: 'UNKNOWN', stale: false, detail: REASON_TEXT.NOT_COLLECTED });
    const stale = o.freshness === 'STALE' || o.freshness === 'CARRIED_FORWARD';
    const age = stale ? ' This result is old or carried over from an earlier collection, so collect again before relying on it.' : '';
    if (o.state === 'COMPLETE') return Object.freeze({ kind, label, readability: 'READABLE', stale, detail: `The last collection could read this.${age}` });
    if (o.state === 'PARTIAL') return Object.freeze({ kind, label, readability: 'PARTLY_READABLE', stale, detail: `The last collection could read only part of this. Treat what is shown as incomplete.${age}` });
    if (o.state === 'FAILED') return Object.freeze({ kind, label, readability: 'NOT_READABLE', stale, detail: `The last collection tried to read this and could not.${age}` });
    const text = o.reason === 'NOT_COLLECTED' ? REASON_TEXT.NOT_COLLECTED : 'The last collection could not establish whether this can be read.';
    return Object.freeze({ kind, label, readability: 'UNKNOWN', stale, detail: `${text}${age}` });
  }));
}

export interface FirstRunDisclosure { readonly reads: readonly string[]; readonly stores: readonly string[]; readonly neverDoes: readonly string[]; readonly limits: readonly string[] }
export const FIRST_RUN_DISCLOSURE: FirstRunDisclosure = Object.freeze({
  reads: Object.freeze([
    'Jira accounts (permission read:jira-user).',
    'Projects, project roles, permission schemes and which scheme each project uses (permission read:jira-work).',
    'A first collection reads only these five kinds of data. Other features of the app read other data only when you use them.',
  ]),
  stores: Object.freeze([
    'What it reads is saved as evidence in this app\'s own storage on Atlassian\'s platform (permission storage:app), for this site only.',
    'You can delete stored evidence from the dashboard.',
  ]),
  neverDoes: Object.freeze([
    'It does not create, change or delete anything in Jira. No Jira write permission is requested.',
    'The only thing it writes is its own saved evidence and settings in app storage.',
  ]),
  limits: Object.freeze([
    'It does not verify that every project on a site was read. Each collection reports what it could read for each kind of data.',
    'Jira shows the app only what Jira allows it to see, so a result can be partial.',
  ]),
});
