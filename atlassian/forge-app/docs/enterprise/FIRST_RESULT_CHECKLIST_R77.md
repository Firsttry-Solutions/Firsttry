# First-result checklist (R77, XP18)

Key `ft_getFirstResultChecklist_v1` (ADMIN, VIEW_EVIDENCE, free floor, lapse class EVIDENCE_ACCESS, routine read) and the panel `governance/firstResultPanel.ts`. It reads stored state only: no request to the site, nothing stored, no personal data.

| Step | How it is known |
|---|---|
| Installed | Observed: the app answered for an administrator. |
| First full collection | Observed: a committed collection with permission data exists (IN_PROGRESS while a collection runs, BLOCKED with the reason when a prerequisite is unmet). |
| Look through the findings | Your step: reviews are read-only and not recorded. |
| First evidence file | Observed only when the saved audit trail holds an allowed evidence-export-opened event (bounded read of 500 events). It records that an export was started, not that a file was saved. An absent, partly kept or unreadable trail leaves it as your step: absence is never read as "not done". |
| Check the file offline | Your step: it happens on your computer and cannot be seen by the app. |

## Why there is no stored acknowledgement for the remaining steps

A stored "I did this" marker would need a new control record: a new name in `CONTROL_RECORD_NAMES`, a route in `entityStore.CONTROL_ENTITY_KEY`, an id in `storageWritePolicy.FTJOB_CONTROL_IDS`, a store wired through `deps`, the registry and the Forge adapter, and edits to three pinned tests (`storageFamiliesR66`, `storageWriteGuardR77`, `deletionAllStoresR76g`). That changes the set of control records that delete-all and the write guard enumerate, which is outside "existing control-record and delete-all coverage". It is also a self-attestation (a click), so it would add little evidence. Not built; the checklist says plainly which steps FirstTry has not seen.
