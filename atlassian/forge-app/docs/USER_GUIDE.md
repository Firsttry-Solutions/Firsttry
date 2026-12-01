# FirstTry User Guide

Verified against the code in this tree on 2026-11-29. No live-Jira run of this build is recorded.

## What the gadget does

The gadget shows the stored access-review record for your Jira site. A Jira administrator can run a new review and export the stored record.

### Running an access review (Jira administrators)

1. Add the gadget "FirstTry: Audit Evidence for Jira" to a Jira dashboard.
2. Choose **Run Access Review**.
3. The app reads the user list, the membership of the group `jira-administrators` and the project list, and stores the result. The gadget then shows a Scan Result card.

### What the Scan Result shows

| Item | Meaning |
|------|---------|
| Users (total / active) | Counts of users the app could see when the scan ran |
| Members of `jira-administrators` | Up to 10 account IDs |
| Projects | Count of projects the app could see |
| Public project keys | Up to 10 keys of projects flagged "public" by a name/flag heuristic |
| Completeness | PARTIAL (always) |
| Risk tier | UNKNOWN (always) |
| Heuristic indications | Labelled as heuristics; not verified findings |

The app does not calculate a compliance score and does not state that your site is or is not compliant.

### Exporting

A Jira administrator can download the stored record as a ZIP of report files from the gadget. Exports are generated on demand; the app stores a small metadata record of each export.

## Troubleshooting

| Problem | What to do |
|---------|-----------|
| Run Access Review or export is not offered, or is refused | The action requires Jira administrator permission, checked on the server. |
| The gadget shows an error | Reload the dashboard. If it persists, contact *general contact channel being set up* with the time and what you saw. |

## What the app does not do

- No scheduled collection that reaches the gadget; no drift detection.
- No reading of issues, comments, attachments, workflows or permission schemes.
- No deletion of stored data. What happens to the app's storage on uninstall is a Forge platform behaviour that this repository has not verified; see `UNINSTALL.md`.

## Contact

Email: *general contact channel being set up*
