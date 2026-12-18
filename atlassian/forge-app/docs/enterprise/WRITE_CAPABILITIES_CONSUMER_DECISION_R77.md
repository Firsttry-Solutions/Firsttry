# Consumers of the write-create-task and write-restore-field-rollback variants (R77)

Evidence class: LOCAL_PROVEN at most. Hosted behaviour is UNVERIFIED. The shipped manifest, the production scopes and every default-OFF flag are unchanged; nothing is wired in the Forge shell.

## Requirement IDs

| Variant | IDs |
| --- | --- |
| write-create-task | WC-C1 (corrective task, marker, link); related G15, XP11, R76-12 |
| write-restore-field-rollback | WC-C2, WC-C3, XP15, WC-C9; XP14 scopes stay a deferred-owner item |

## WC-C1: the consumer

The existing workflow (`domain/enterprise/writes/createTask.ts`: TaskRecord state machine, propose, independent approval, dry run, confirmed execution, marker duplicate protection, UNKNOWN_OUTCOME reconciliation, daily cap, read-back) gets its resolver, storage and screens. No second task engine and no forcing into the journey kit.

- Resolver module `resolvers/enterprise/modules/writeCreateTask.ts`: nine keys (`ft_writeCreateTask` + Propose, Approve, Execute, Reconcile, Cancel, Get, Enable, Disable, Link). Rows: person-attributed set, lapse table (Propose/Execute/Enable NEW_PAID_WORK, Approve/Reconcile/Link CONTINUE_AUTHORISED_WORK, Cancel/Disable FREE_FLOOR, Get EVIDENCE_ACCESS), audit table, audit-coverage read list, classification and the central separation-of-duties hook on Approve.
- Storage: the existing WRITE_CHANGE family (append-only create-only slots, audit-period TTL on every slot, installation enumeration and delete-all). Person erasure reaches the records through the sealed-plan class; the plan hash and change id survive. Identifier-shaped text is replaced before storage.
- Screens: `gadget-ui/src/governance/writeTask.ts`, a closed section that requests nothing until opened, typed confirmation `CREATE 1 TASK`, and never says a finding is resolved.
- Link to the finding: `ft_writeCreateTaskLink_v1` hands the COMPLETED task to the existing remediation confirmation `ft_remConfirmLink_v1` (human confirmation, issue must be visible to the confirmer, second link refused). It records no verification; the answer says `countsAsRemediation:false`. A created or linked task is never proof of remediation.
- `findByMarker` returns UNKNOWN (an error outcome) unless the answer is ONE complete, consistent page of the enhanced search (`/rest/api/3/search/jql`: `issues` array of at most the page size, distinct well-formed keys, `isLast` exactly true, no `nextPageToken`). Partial pages, contradictory pagination metadata, a missing or non-boolean `isLast`, oversized or duplicated pages and malformed elements are never absence or uniqueness. The page is not followed (one bounded request); an ambiguous creation is never auto-retried and stays on the UNKNOWN_OUTCOME reconciliation path. Pagination contract taken from Atlassian's documented token-based search; the live documentation was not re-fetched in this session (UNVERIFIED against the current page).
- Reconciliation safeguards: a complete search result is still not proof of global absence (indexing delay, visibility), and elapsed time is never evidence. A known created key is read back directly by key (an unreadable or invisible key stays UNKNOWN; a declaration of absence is refused while a key is known). Only an explicit declaration by the approving administrator, after a quiet period, reopens a new attempt, recorded as NONE_DECLARED_BY_ADMINISTRATOR. The attempt count is persisted in the record and capped at 2 (`ATTEMPT_LIMIT_REACHED`, enforced in execute and in the reopen); a rate-limited pause does not consume an attempt. An ambiguous creation is never resent automatically.
- Wiring: only the non-production variants `write-create-task` (documented 18-scope manifest) and `write-create-task-min` (5 write-side scopes) supply `deps.writeCreateTask` through their own overlay. Flag `ENTERPRISE_WRITE_CREATE_TASK` and the installation kill switch default OFF.

### Scopes (assessed from the repository; hosted behaviour UNVERIFIED)

| Option | Scopes added to production | Consequence |
| --- | --- | --- |
| Production (this change) | none | read-only product claim unchanged |
| write-create-task-min | write:issue, write:comment, write:comment.property, write:attachment, read:issue | smallest granular set to create an issue; the 13 read-verification scopes of the full set duplicate the shipped classic read:jira-work (UNVERIFIED on a hosted install) |
| write-create-task (documented full set) | the 5 above plus 13 reads | broadest consent prompt, no extra capability on paper |
| classic write:jira-work | 1 | grants all Jira work writes; not recommended |

Any write scope turns the product from read-only into write-capable: an update with administrator re-consent, a new Marketplace security and privacy review and a change of the read-only positioning. Activation is an owner decision and needs a hosted proof first.

## WC-C2 and XP15: no consumer

The rollback plan of a restore is exact but `automated:false`; its inverse is the existing separately governed trash journey (`ops-journey`, `delete:field:jira`), which already has independent approval and read-back. The rollback variant adds only `write:field:jira`. Automating the inverse inside the restore workflow would be a second recovery engine and a universal rollback claim; neither is made. WC-C2, WC-C3 and XP15 stay open.

## Pins

`tests/release/wcConsumersDecisionR77.test.ts` pins the isolation facts (variant-only wiring, shipped deps without the task port, production scopes, five-scope reduction, default OFF, read-only corrective-link port, rollback variant inert).
