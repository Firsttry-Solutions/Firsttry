# Collection and deletion lock: behaviour and recovery

Internal operations note for the proposed upgrade. It is not a statement about released version 2.2.0, which has no collection, storage or deletion.

## Behaviour

- Evidence collection and stored-evidence deletion share one lock record, `ft:scan:lock:v2`, created with Forge KVS create-if-absent (`FAIL_IF_EXISTS`).
- The record is written with a time-to-live of 120 seconds. A time-to-live does not guarantee physical removal after 120 seconds.
- Atlassian documents that an expired KVS record can remain present, and can continue to block create-if-absent writes, until it is physically removed. The documented asynchronous deletion window is up to 48 hours after expiry.
- While the record exists, a new collection or deletion is refused with `SCAN_IN_PROGRESS`, `OPERATION_IN_PROGRESS` or `LOCK_UNAVAILABLE`. The app never overwrites or deletes a lock it does not own.
- A normal invocation releases its own lock before it ends. A lock is left behind only when an invocation is killed before it can release it, for example by the platform timeout (default 25 seconds) on a very large site, or by a platform fault.
- The lock key `v1` written by version 2.0.0 is ignored. It cannot block the proposed upgrade.
- This is a fail-closed design: availability is traded for safety. The limitation is accepted for controlled staging only. It is not accepted for production on the strength of this note.

## Support and recovery procedure (no unconditional lock deletion)

1. Confirm the refusal code and the time of the failed attempt. The administrator sees the message "An evidence collection or deletion is already running".
2. Check that nothing is actually running: in the developer console or with `forge logs -e <environment>`, look for `[FT_ACCESS_SCAN_START]` or `[FT_DELETE_SNAPSHOTS]` entries in the last minute without a matching completion. If one is still running, wait for it to finish (a collection normally takes seconds; the platform stops any invocation after 25 seconds).
3. If no invocation is running and the refusal persists, treat the lock as abandoned. Do not delete the key by hand or by an unconditional script: a deletion cannot tell an abandoned lock from a lock just taken by another administrator.
4. Wait for Atlassian's physical removal of the expired record. Plan for up to 48 hours after the 120-second expiry. Collection and deletion work again as soon as the record is gone; no data is lost meanwhile and evidence already stored is unaffected.
5. If the wait is not acceptable, the supported lever is a release: a new application version that uses the next lock key version (`v3`). A key that was never written cannot be blocked by the abandoned record. This is a code change that needs the normal build, approval and deployment steps; it is not a runtime action.
6. If a deletion job was left open (an administrator started a deletion and did not finish), any Jira administrator can finish it from the "Delete stored evidence" panel by continuing it. Collection stays refused until the job is finished.
7. Record the incident (time, refusal code, invocation identifiers) so the frequency of abandoned locks can be judged before any production decision.
