# Storage write guard, rollout and deletion evidence (R77, Candidate 8)

## What the guard is
`src/infra/storageWriteGuard.ts`, installed by every manifest entry (`gadget-resolver`, `enterprise/scheduled`, `enterprise/consumer`). It checks the key of every persistent write
(`kvs.set`, `setSecret`, `batchSet`, `entity().set`, `transact().set`) against the storage registry at the moment of the write. It does not read an inventory or a source scan.

## Modes
| Where | Mode | Effect of an undeclared write |
|---|---|---|
| unit tests, CI, local development | STRICT | the write is rejected before anything is stored |
| Forge `development` and `staging` environments (`FORGE_ENVIRONMENT` set and not `production`) | STRICT | same |
| production, default | DETECT (temporary) | the write proceeds; bounded counter; at most 20 log lines of kind + first key token; a marker record is stored |
| any environment, `FT_STORAGE_GUARD=strict` | STRICT | same as the first row. This is the production fail-closed switch: set the Forge environment variable, no code change |

DETECT is a compatibility-observation stage only. It ends on `DETECT_STAGE_EXPIRES_ON` (2027-03-31, a constant the owner may move). After that date the guard reports `detectStageExpired` (stats and one log line);
nothing changes by itself.

## Linkage to deletion
An undeclared write seen in DETECT stores `ft:guard:undeclared:v1` (log-safe shapes only; registry row `OPS:undeclared-write-marker`, a minimal tombstone that deliberately survives delete-all).
While it exists, or while this process has counted an undeclared write, delete-all cannot report a complete deletion: it ends `DELETED_IDENTIFIED` (`LEGACY_RECORDS_NOT_PROVEN`).
Clearing the marker is an owner action after the undeclared key space has been registered and its data deleted.

## Production fail-closed enforcement (prepared, NOT enabled)
1. Stage: deploy to staging with default STRICT; run the acceptance flows (collection, review, export, deletion). Expected undeclared writes: 0.
2. Production DETECT observation: read the `[FT_STORAGE_GUARD]` log lines and the marker for one release cycle. Any shape found is registered (or the writer removed), then the marker is cleared.
3. Before the switch: confirm 0 shapes and no marker across the observation window; confirm `detectStageExpired` is false or the owner has extended the date.
4. Switch: set `FT_STORAGE_GUARD=strict` (Forge environment variable). Requires owner approval (production change).
5. Recovery verification: after the switch run the same flows in production against a test site; a rejected write surfaces as `FT_UNDECLARED_STORAGE_WRITE` in the resolver error. Rollback = set `FT_STORAGE_GUARD=detect` (immediate, no deploy).

## Deletion fence for legacy families
While a deletion job is open (`ft:delete:job:v1`), writes to the legacy families are refused with `DELETION_IN_PROGRESS` (the fence the enterprise writers already obey), so status writes, ledger updates, exports and
collection stubs cannot recreate data during deletion. After the job closes, normal use recreates records (for example a status snapshot on the next dashboard load); that is ordinary operation, not a deletion failure.

## Evidence that is sufficient for COMPLETE_VERIFIED_DELETION
Not a successful delete call, and not an empty listing. All of: every key the operation knew and deleted reads back absent by DIRECT point read; every registered prefix and exact key is listed to exhaustion twice, a settle
interval apart, and nothing listed reads back present; the fence held; no undeclared-write marker; enterprise stage proven. Anything less is `DELETED_IDENTIFIED` / `PARTIAL` / `IN_PROGRESS`.
Disclosed limits (also in the receipt): a key never listed and never known (hidden by an eventually consistent listing, or tenant-first phase 6 keys under a tenant token this installation cannot name) cannot be proven absent;
the `t/` prefix of the pre-R77 collection layout is listed best-effort.

## Individual identity erasure for the five possibly-personal families (design, not implemented)
Investigated from the writers. ECL actions: actor ROLE only, caller-supplied metadata. Drift acknowledgement: role and a ticket id. Phase 4: Jira setting values. Phase 6: customer-authored names and descriptions. None stores an
account id, so there is nothing to erase by person except possibly free text, which has no person index. Attestation ledger: `attestedBy` (a person identifier) and `notes` sit inside records whose `attestationHash` chains the ledger;
rewriting one record breaks every later hash. Design if required: replace `attestedBy`/`notes` by a redaction marker plus the original hash kept as `redactedPayloadHash`, recompute nothing, and make the verifier accept a marker as
"content erased, hash retained" (the pattern the audit store already uses). All five writers have no caller in the shipped build, so only data from earlier versions is affected; delete-all removes them today.
