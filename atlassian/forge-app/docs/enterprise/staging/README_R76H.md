# Staging tracks A, B and C (R76H): comparison and sequencing

Docs only; nothing deployed, approved or executed. Guard `b13b39af` (successor guard v4), staging environment `b4f77793-245c-413b-805f-50a3576ecb79`, app `21f0bae2-05f4-49ab-96a6-cc4f245bde86`. Each package is a separate owner decision with its own one-time approval.

| | A: FREE | B: LICENSING | C: EXTENDED |
|---|---|---|---|
| Package | `STAGING_APPROVAL_A_FREE_R76H.md` | `STAGING_APPROVAL_B_LICENSING_R76H.md` | `STAGING_APPROVAL_C_EXTENDED_R76H.md` |
| App SHA | `02274e04` (integration/r76h) | `02274e04` (same as A) | `40a6fa89` (feature/track-c-r76h) |
| Manifest | `manifest.yml` `181abc6c` | `manifest.nonprod-licence.yml` `a257aae9` | `manifest.nonprod-licence.yml` `fec8a215` (free extended `a80f124e`) |
| Licensing | off | on (`--license` modes) | on (`--license` modes) |
| Scopes | 3 (unchanged) | 3 | 4 (+`report:personal-data`) |
| Modules added | none | none | +`jira:globalPage` (`unlicensedAccess: [unlicensed]`) |
| Build digest | `2bc1fab2` | `bba0ec8d` | `e25df72c` |
| Assets digest | `edd60ea6` | `edd60ea6` | `6707aded` |
| Proves | free floor, upgrade, storage, deletion/erasure, retention, signed export (staging key), gadget delegated access, refusal of paid keys | everything in A plus governance W3-W9 execution and SIMULATED/HOSTED_API licence behaviour | everything in B plus auditor page (licensed and unlicensed auditors) and personal-data reporting with published test accounts |
| Extra owner decisions | flags (optional) | flags (optional) | flags (4), distribution/Sharing, major-upgrade consent |
| Not provable | commercial licence, paid workflows | commercial licence, auditor page, privacy reporting | commercial licence |

Constraints: a staging environment holds one deployment of the app at a time, so A, B and C are staged SEQUENTIALLY, never concurrently, each with its own approval, window (at most 7 days), cost plan and termination. Suggested order: A (smallest, free manifest equals production), then B (adds licensing; the only manifest difference from A is two lines), then C (adds a scope and a module; a MAJOR upgrade needing consent). C may be run alone if the owner decides to skip A/B, but then A/B evidence is not inferred from it. Evidence from one package never transfers to another (different manifest, build digest and, for C, a different SHA).
