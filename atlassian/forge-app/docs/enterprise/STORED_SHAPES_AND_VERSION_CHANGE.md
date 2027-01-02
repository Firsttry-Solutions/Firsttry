# Stored shapes and version change

Status: local and simulated. Nothing here has run on a real Jira site. Engineering document; not part of the published pages.

## 1. The stored shapes (made by a program, never by hand)
`node tools/stored_shapes_inventory.mjs` lists every key family, every checker of a stored record, every direct writer and the legacy key patterns. The committed lock `tests/ci/stored_shapes.lock.json` must equal a fresh run (`tests/ci/stored_shapes_inventory.test.ts`). The fields of the three single records (settings, control, job) are locked separately at their schema number (`tests/ci/stored_record_fields.lock.json`, `tests/ci/stored_record_fields.test.ts`).
The first release is the first shape: every stored record is at schema number 1. Nothing older exists, so there is no reader for an older number and no migration framework.

## 2. The rules
1. **One helper sorts the number** (`src/domain/enterprise/collection/storedVersion.ts`), the same for settings, control and job records:
   - *current*: this version's number. The record is then checked in full; an unknown or missing field is a damaged record.
   - *supported older*: a whole number below this version's that has a documented reader. The list is empty today.
   - *newer*: a whole number above this version's. Written by a newer version. Answer: update the app.
   - *invalid*: everything else (no number, 0, negative, fractional, text, null, an older number with no reader). Answer: contact support. Never "update the app".
   One exception is kept as found: the settings record reads the text number "2" and null as newer (pinned by an existing negative control).
2. **A later version that adds, removes or renames a field of the settings, control or job record raises that record's number** and brings the reader for the old number. The field lock turns red if a field changes at an unchanged number, and it cannot be rewritten while the number is unchanged. (The control record with a field this version does not know is answered as newer, as the existing rule says.)
3. **A break is made in two releases**: release N reads both forms; release N+1 writes the new form; the old form goes only when no supported version needs it.
4. **A record this version cannot read is never trusted, changed or deleted.** It is counted, named on the page in plain words with a closed code (UNKNOWN_FIELD, UNKNOWN_VALUE, HIGHER_VERSION, DAMAGED), and everything that does not depend on it goes on: retention, expiry, export, delete-all.
5. **A failed storage read is temporary**: the answer says so and can be retried; it is never called a damaged record. **A record that was read and does not validate is never temporary**: the answer is not retryable and nothing changes.
6. **Deletion is never confirmed while a record could not be read or removed**: a person's erasure and delete-all say "not complete", how many are left and why.

## 3. Supported and refused ways, by commit
| From | To | Status |
|---|---|---|
| 3.0.0 (`4628a27964d657f3c7ce93b8353c1ee453f6b36e`) | the enterprise release | Supported. The existing upgrade tests (`tests/upgrade`) cover it with stored 3.0.0 data. Not yet run against the real 3.0.0 build: open for production acceptance. |
| the enterprise release | the next release | Supported: update forward. |
| a release | a later fixed release, after a page says "This version cannot read …" | Supported: forward fix (section 4). |
| the enterprise release | 3.0.0 | **Refused.** The 3.0.0 source does not know enterprise records, and its delete-all can report DELETED while enterprise records remain: a false deletion confirmation. |
| any other order, or any other commit | | Refused. |

## 4. When a page says "This version cannot read …"
1. Do not delete anything. Turn scheduled collection off in the settings if it is on. (If the settings or control record is the one that cannot be read, nothing starts anyway and the page says so.)
2. Export the evidence first. The export reads committed evidence by key and does not need the unreadable record. Keep the export file and its hash.
3. Newer version cause (code HIGHER_VERSION, or UNKNOWN_FIELD on the control record): update the app to its latest version (Settings > Apps > Manage apps). Any other cause: contact support with the time you saw the message. Do not edit or delete records by hand.
4. After the update wait for one hourly run. The page must then show no unreadable record. A collection that lost its slot shows as ended SUPERSEDED; a slot whose job could not be read shows INTERRUPTED with reason JOB_UNREADABLE.
5. Turn scheduled collection on again only after step 4 shows none.
Who decides: the Jira administrator who installed the app; stop and contact support whenever step 4 still shows an unreadable record after one hourly run.
