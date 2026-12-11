/**
 * Governed-write PLATFORM ADAPTER (R77, capabilities C1-C9): every piece of platform-specific vocabulary that the shared governed-write engine and the capability specs of the write domain need
 * lives HERE and only here: REST paths and operation names, OAuth scope names, the names the platform gives to configuration objects when they are explained to an administrator, the platform's
 * audit-log and trash behaviour as documented, the refusal codes that name the platform, the application identifier a signed snapshot carries, and the wire keys of the plan views.
 * The domain files keep the neutral logic (approval, separation of duties, tenant isolation, idempotency, kill switch, privacy, drift, recovery, verification) and read this module through ONE import.
 *
 * Why this location: the neutral-boundary ratchet (tests/domain/platform/neutralBoundary.test.ts) scans the whole domain tree except the prototype adapters folder, the isolation guard keeps that
 * prototype unreachable from the product (no domain import of the platform folder), and the write-domain tests forbid domain imports of the infra and resolver layers. This shared layer (it already
 * holds the Jira request guard) is imported by the domain, imports nothing from it, and is not scanned.
 *
 * This is a PURE mapping: no I/O, no clock, no platform call, no import. Every value below is byte-identical to the literal it replaced in the domain file (hash-sealed plans, acknowledged effect
 * lists and persisted refusal codes must not change); the write-domain tests pin them. Active platform today: Jira Cloud. A second platform adds its own adapter and a selection here.
 */

/** Wire key of the described inverse operation in every plan view and rollback step (persisted and hash-sealed: the key name must not change). */
export interface PlatformOperationKeyed { readonly jiraOperation: string }
/** Wire key of the "what the platform records" disclosure line (persisted in every plan view). */
export interface PlatformRecordsKeyed { readonly atlassianRecords: string }
/** One described (never automatically executed) inverse step as the engine plans it. */
export type PlatformInverseStep = { readonly operation: string; readonly requiresScope: string; readonly manualAlternative: string; readonly verifyBy: string } & PlatformOperationKeyed;
export type PlatformDisclosure = { readonly actor: string; readonly firstTryRecords: string; readonly notABackup: string } & PlatformRecordsKeyed;
export interface PlatformEffect { readonly code: string; readonly status: 'VERIFIED' | 'UNKNOWN'; readonly source: string | null; readonly text: string }

const step = (operation: string, platformOperation: string, requiresScope: string, manualAlternative: string, verifyBy: string): PlatformInverseStep => ({ operation, jiraOperation: platformOperation, requiresScope, manualAlternative, verifyBy });

export const platformWrites = {
  /** Wire keys that name the platform. The domain builds its types and objects from these constants. */
  keys: { inverseOperation: 'jiraOperation', platformRecords: 'atlassianRecords' } as const,
  /** Refusal / item-failure codes that name the platform (persisted in audit and plan records). */
  refusal: { forbidden: 'JIRA_FORBIDDEN', rejected: 'JIRA_REJECTED', readFailed: 'JIRA_READ_FAILED' } as const,
  /** The application identifier a signed configuration snapshot must carry. */
  snapshotApplication: 'firsttry-evidence-for-jira' as const,
  inverseStep: step,

  /** Disclosure lines of the generic engine (C5-C9). */
  engineDisclosure: Object.freeze({
    actor: `The change is made as the approving administrator (their own Jira permissions apply). The app never writes as itself and never from a scheduled or queued entry.`,
    atlassianRecords: `Jira records the change in its own audit log under the approving administrator's account. The exact audit event name and its retention are UNVERIFIED until a hosted run.`,
  }),

  /** Removal-only composition (R77 OPS-ACCESS): scopes of the NON-SHIPPED removal variant manifest; UNVERIFIED until a staging run. */
  accessRemoval: {
    scopes: { write: ['delete:permission:jira', 'write:project-role:jira'], read: ['UNVERIFIED_SET: union of the component read scopes'], rejectedClassic: [] as string[], note: 'Only in variants/write-access-removal/manifest.write-access-removal.variant.yml (non-shipped, UNVERIFIED until a staging run); the shipped manifest declares none of them.' },
  },

  permissionScheme: {
    scopes: { write: ['write:permission:jira', 'delete:permission:jira'], read: ['UNVERIFIED_SET: 6-10 granular read scopes, see design doc section 1'], rejectedClassic: ['manage:jira-configuration'], note: 'Not in manifest.yml; no variant manifest exists; granular scopes are Beta and unproven without the classic scope (design doc section 0).' },
    /** Inverse of a removed grant (`add` true: the grant is added again) or of an added grant (removed again). */
    inverse: (schemeId: string, add: boolean): PlatformInverseStep => (add
      ? step('ADD_GRANT', `POST /rest/api/3/permissionscheme/${schemeId}/permission`, 'write:permission:jira', 'A Jira administrator re-adds the grant in Settings > Issues > Permission schemes.', `GET /rest/api/3/permissionscheme/${schemeId}/permission lists the grant`)
      : step('REMOVE_GRANT', `DELETE /rest/api/3/permissionscheme/${schemeId}/permission/{permissionId}`, 'delete:permission:jira', 'A Jira administrator removes the grant in Settings > Issues > Permission schemes.', `GET /rest/api/3/permissionscheme/${schemeId}/permission no longer lists the grant`)),
  },

  projectRole: {
    scopes: { write: ['write:project-role:jira'], read: ['UNVERIFIED_SET: 6 granular read scopes, see design doc section 1'], rejectedClassic: ['manage:jira-project'], note: 'Not in manifest.yml; no variant manifest exists.' },
    inverse: (projectKey: string, roleId: string, add: boolean): PlatformInverseStep => step(add ? 'ADD_GROUP_ACTOR' : 'REMOVE_GROUP_ACTOR',
      add ? `POST /rest/api/3/project/${projectKey}/role/${roleId} (group actor)` : `DELETE /rest/api/3/project/${projectKey}/role/${roleId} (group actor)`, 'write:project-role:jira',
      'A project administrator changes the role members in Project settings > People.', `GET /rest/api/3/project/${projectKey}/role/${roleId} ${add ? 'lists' : 'no longer lists'} the group actor`),
  },

  filterDashboard: {
    scopes: { write: ['write:filter:jira', 'write:dashboard:jira'], read: ['UNVERIFIED_SET: filter and dashboard read scopes, see design doc section 1'], rejectedClassic: ['write:jira-work'], note: 'Not in manifest.yml; no variant manifest exists. Owner change additionally needs a privacy decision.' },
    inverse: (kind: 'FILTER' | 'DASHBOARD', objectId: string): PlatformInverseStep => {
      const base = kind === 'FILTER' ? 'filter' : 'dashboard';
      return step('ADD_SHARE', `PUT /rest/api/3/${base}/${objectId} (share permission re-added; exact operation UNVERIFIED)`, kind === 'FILTER' ? 'write:filter:jira' : 'write:dashboard:jira',
        `The ${base} owner or a Jira administrator shares the ${base} again from its sharing settings.`, `GET /rest/api/3/${base}/${objectId} lists the share`);
    },
  },

  workflowScreen: {
    scopes: { write: ['write:screen:jira', 'write:workflow-scheme:jira'], read: ['UNVERIFIED_SET: 4 screen and 8 workflow-scheme read scopes, see design doc section 1'], rejectedClassic: ['manage:jira-configuration', 'manage:jira-project'], note: 'Not in manifest.yml; no variant manifest exists. write:workflow:jira (POST /workflows/create) is deliberately not part of this slice.' },
    rollbackStatement: 'No automated reversal exists (design doc: not reversible by FirstTry). The plan lists the manual Jira steps only. This is not a backup of any workflow, scheme or screen.',
    effects: Object.freeze([
      { code: 'WORKFLOW_AFFECTS_ALL_ISSUES', status: 'VERIFIED', source: 'DESIGN_R77_S1', text: 'A workflow scheme mapping decides which workflow every issue of that type follows once the scheme is used; this slice only touches schemes that no project uses today.' },
      { code: 'DRAFT_PUBLISH_NOT_MODELLED', status: 'VERIFIED', source: 'CODE', text: 'Schemes in use by any project, and anything needing a draft and a publish step, are refused. A later assignment of the scheme to a project is outside this capability and is NOT covered by this approval.' },
      { code: 'SCREEN_CREATE_ADDITIVE', status: 'UNKNOWN', source: null, text: 'A created screen is unused until an administrator assigns it; whether Jira accepts duplicate names, and the exact name limits, are UNVERIFIED until a hosted run.' },
      { code: 'NO_AUTOMATED_ROLLBACK', status: 'VERIFIED', source: 'DESIGN_R77_S1', text: 'FirstTry offers no inverse for any change here: a screen is removed, or a mapping changed back, by an administrator in Jira. This is not a backup.' },
    ] as const),
  },

  /** C2 restore / C3 trash of custom fields (trashField.ts; the C9 restore composition re-uses the trash inverse). */
  trashField: {
    scopes: { write: ['delete:field:jira'], readUsedByTheCapability: ['read:field:jira'], rejectedClassic: ['manage:jira-configuration'] },
    disclosure: Object.freeze({
      actor: 'The trash action is made as the approving administrator (their own Jira permissions apply). The app never writes as itself and never from a scheduled or queued entry.',
      atlassianRecords: 'Jira records the change in its own audit log under the approving administrator\'s account (Settings > System > Audit log). The exact audit event name and its retention are UNVERIFIED until a hosted run. Atlassian also keeps platform request and app invocation logs that FirstTry cannot see.',
      firstTryRecords: 'FirstTry records a tamper-evident audit event at proposal, approval, execution start, every item outcome and the end. Person references are per-installation pseudonyms; no account id, name or e-mail address is stored.',
      notABackup: 'This moves fields to Jira\'s trash; it does not delete them. Jira keeps a trashed field and its data for 60 days (VERIFIED, S1/S2), then deletes both permanently. Restoring brings back only what Jira retained (UNVERIFIED in detail); FirstTry holds no copy of the field, its options or its data and is not a backup.',
    } as const),
    effects: Object.freeze([
      { code: 'HIDDEN_FROM_USERS', status: 'VERIFIED', source: 'S1,S2', text: 'A trashed field disappears from issue screens and views; its stored values become inaccessible to users while it is in the trash.' },
      { code: 'RETENTION_60_DAYS', status: 'VERIFIED', source: 'S1,S2', text: 'A trashed field and its data are permanently deleted 60 days after trashing; after that nothing can restore them, and FirstTry holds no copy.' },
      { code: 'RESTORE_RETURNS', status: 'VERIFIED', source: 'S1,S2', text: 'Within the 60 days an administrator can restore the field (separate capability C2, separate approval); restored fields come back with the data Jira retained.' },
      { code: 'CONTEXT_SCREEN_DETAIL', status: 'UNKNOWN', source: null, text: 'Which contexts, field configurations and screen placements Jira keeps for a trashed field is not documented in detail; FirstTry records the ids it can read before the change.' },
      { code: 'ACCESS_RULES', status: 'UNKNOWN', source: 'S3', text: 'Jira refuses to DELETE a field used in a permission scheme or issue security scheme (S3); whether trashing such a field is refused, or silently suspends field-based access or security rules, is NOT documented. Treat a trash as capable of changing who can see or do what.' },
      { code: 'FILTERS_DASHBOARDS_JQL', status: 'UNKNOWN', source: 'S4', text: 'Saved filters, dashboard gadgets, board queries and subscriptions that reference the field may break or return different issues while it is trashed; this is documented for deletion, not for trash.' },
      { code: 'AUTOMATION_AND_APPS', status: 'UNKNOWN', source: 'S1,S2', text: 'Atlassian says automations, workflow functions and apps using a trashed field may break or are removed; whether a later restore re-attaches them is described inconsistently (S2 says yes, S1 does not say).' },
      { code: 'NOT_A_BACKUP', status: 'VERIFIED', source: null, text: 'FirstTry holds no copy of the field, its options or its data. Permanent deletion is NOT part of this capability and the app has no code path for it.' },
    ] as const),
    /** The rollback of a trash is a restore of the field (plan-level statement and per-field step fields). */
    rollbackStatement: 'Exact reversal of what was trashed, newest first. FirstTry does not run it from this capability: restoring is capability C2 and needs its own governed plan. It only works within 60 days of trashing; afterwards Jira deletes the field and its data permanently.',
    restoreStep: (fieldId: string) => ({
      jiraOperation: `POST /rest/api/3/field/${fieldId}/restore`, requiresScope: 'write:field:jira (capability C2: its own variant, flag, plan and second-administrator approval)',
      manualAlternative: 'A Jira administrator restores the field in Settings > Issues > Custom fields > Trash, within 60 days of trashing.', verifyBy: `GET /rest/api/3/field/search?id=${fieldId} lists the field`,
    }),
    /** Inverse of a C2 field restore as the C9 composition describes it (the field is moved to the trash again). */
    trashInverse: (fieldId: string): PlatformInverseStep => step('TRASH_FIELD', `POST /rest/api/3/field/${fieldId}/trash`, 'delete:field:jira (capability C3: its own plan)',
      'A Jira administrator moves the field to the trash in Settings > Issues > Custom fields.', `GET /rest/api/3/field/search?id=${fieldId} no longer lists the field`),
    /** Scope of the restore component, used by the C9 union. */
    restoreWriteScope: 'write:field:jira',
  },

  /** C2 restore of a trashed custom field (restoreField.ts). */
  restoreField: {
    scopes: { write: ['write:field:jira'], readUsedByTheCapability: ['read:field:jira'], rejectedClassic: ['manage:jira-configuration'] },
    disclosure: Object.freeze({
  actor: 'The restore is made as the approving administrator (their own Jira permissions apply). The app never writes as itself and never from a scheduled or queued entry.',
  atlassianRecords: 'Jira records the change in its own audit log under the approving administrator\'s account (Settings > System > Audit log). The exact audit event name and its retention are UNVERIFIED until a hosted run. Atlassian also keeps platform request and app invocation logs that FirstTry cannot see.',
  firstTryRecords: 'FirstTry records a tamper-evident audit event at proposal, approval, execution start, every item outcome and the end. Person references are per-installation pseudonyms; no account id, name or e-mail address is stored.',
  notABackup: 'This restores only fields that Jira still holds in its trash. It is not a backup: contexts, options, screens and issue data come back only if Jira retained them (UNVERIFIED), and FirstTry holds none of them.',
} as const),
    effects: Object.freeze([
  { code: 'VISIBLE_AGAIN', status: 'VERIFIED', source: 'S1', text: 'The field reappears on every issue screen it is configured on; users can immediately view it and store data against it.' },
  { code: 'DATA_RETURNS', status: 'VERIFIED', source: 'S1,S2', text: 'The field is re-added to the places it was used together with all of its stored data (values hidden since the field was trashed become visible again, for 60 days after trashing).' },
  { code: 'RETENTION_60_DAYS', status: 'VERIFIED', source: 'S1,S2', text: 'A trashed field and its data are permanently deleted 60 days after trashing; a later restore is impossible and the restore itself cannot be undone by FirstTry.' },
  { code: 'CONTEXT_SCREEN_DETAIL', status: 'UNKNOWN', source: null, text: 'Which contexts, field configurations and screens come back, and whether any association was changed while the field was trashed, is not documented in detail; FirstTry records what it can read before and after.' },
  { code: 'ACCESS_WIDENING', status: 'UNKNOWN', source: 'S3', text: 'Restoring MAY widen access: a field used in a permission scheme or issue security scheme exists (Jira refuses to delete such a field, S3), and whether grants or security levels that depend on a trashed field are suspended and then reactivated by a restore is NOT documented. Treat a restore as capable of re-exposing data and re-activating field-based access rules.' },
  { code: 'FILTERS_DASHBOARDS_JQL', status: 'UNKNOWN', source: 'S4', text: 'Saved filters, dashboard gadgets, board queries and subscriptions that reference the field may have been broken while it was trashed; whether they work again, or return different issues, after a restore is not documented.' },
  { code: 'AUTOMATION_AND_APPS', status: 'UNKNOWN', source: 'S1,S2', text: 'Atlassian says automations, workflow functions and apps using a trashed field may break or are removed; whether a restore re-attaches them is described inconsistently (S2: "re-added to all of the places it was used"; S1 does not say). Verify before relying on either.' },
  { code: 'NOT_A_BACKUP', status: 'VERIFIED', source: null, text: 'FirstTry holds no copy of the field, its options or its data; the exact reversal (move to trash) is manual unless a separately approved rollback scope exists.' },
] as const),
    /** Step fields of the (never automatically run) re-trash that reverses a restore. */
    trashStep: (fieldId: string) => ({
      jiraOperation: `POST /rest/api/3/field/${fieldId}/trash`, requiresScope: 'delete:field:jira (NOT requested: the app cannot run this step)',
      manualAlternative: 'A Jira administrator trashes the field again in Settings > Issues > Custom fields.', verifyBy: `GET /rest/api/3/field/search/trashed?id=${fieldId} lists the field`,
    }),
  },

  /** C1 create one corrective task (createTask.ts). */
  createTask: {
    scopes: { write: ['write:issue:jira', 'write:comment:jira', 'write:comment.property:jira', 'write:attachment:jira', 'read:issue:jira'], readForVerification: ['read:issue-meta:jira', 'read:issue-security-level:jira', 'read:issue.vote:jira', 'read:issue.changelog:jira', 'read:avatar:jira', 'read:status:jira', 'read:user:jira', 'read:field-configuration:jira', 'read:issue-details:jira', 'read:field.default-value:jira', 'read:field.option:jira', 'read:field:jira', 'read:group:jira'], rejectedClassic: ['write:jira-work'] },
    disclosure: Object.freeze({
  actor: 'The issue is created as the approving administrator (their own Jira permissions apply: Browse and Create issues in the target project). The app never creates issues as itself and never from a scheduled or queued entry.',
  atlassianRecords: 'Jira shows the issue with the approving administrator as reporter and records its creation in the issue history. Whether Jira administration audit logs list issue creation is UNVERIFIED. Atlassian also keeps platform request and app invocation logs that FirstTry cannot see. Project automation rules and notifications fire as for any new issue and are NOT controlled by FirstTry.',
  firstTryRecords: 'FirstTry records a tamper-evident audit event at proposal, approval, execution start and end; person references are per-installation pseudonyms. The issue text you approve is stored in the change record (bounded, identifier-shaped text replaced).',
  notProof: 'A created task is not evidence that the finding is resolved. Resolution still needs fresh read evidence.',
  rollback: 'Compensation only: a person closes or deletes the issue in Jira. FirstTry never edits, transitions or deletes issues.',
} as const),
    searchLagDetail: 'Jira search can lag behind a write; wait and try again, or declare that none exists after the wait.',
  },

  configRestore: {
    effects: {
      snapshotOrigin: 'The signature proves the snapshot is unchanged since a holder of the trusted key signed it. It does not prove that the collection read Jira completely and correctly, or that the key was never misused before a revocation was recorded; the recorded key standing is part of this plan.',
      interleavingChanges: 'Changes made in Jira after the snapshot are not reconciled; a restored object may conflict with later configuration.',
    },
    /** Classic scopes the union of components would otherwise need; none is requested. */
    rejectedClassic: ['manage:jira-configuration', 'manage:jira-project'],
  },

  notes: {
    historicalRecovery: 'Authorisation record only: no executor exists on this branch, no Jira write is possible, write scopes are not held. Recovery is not complete until the read-back verification passes.' as const,
    /** Separate authorisations a person-level restorable tier would need before it could exist. */
    platformAdapterAuthorisation: 'any Jira adapter' as const,
  },
} as const;
