# Production signing-key lifecycle: preparation (R77)

Status: **PREPARATION ONLY.** No production key has been generated, stored, published or activated. The code refuses to sign as production unless every guard in section 5 is satisfied, which needs owner actions that have not happened. Staging keys, the staging runbook and the staging-only manage resolver are unchanged. Nothing here is hosted-proven.

## 1. Key ceremony runbook (owner action, two people)
1. Prepare: an offline machine with Node 18+, a clean checkout of `tools/gen_signing_key.mjs` verified against the exact-SHA release, outside any git work tree. Persons A (operator) and B (witness) are different people.
2. Generate: `node tools/gen_signing_key.mjs --environment production --private-out <file>` (file mode 0600; the tool refuses a git work tree and never prints the seed). Record the printed key id and 64-hex fingerprint. A reads the fingerprint aloud, B writes it down independently; they compare.
3. Store: the seed goes only into the Forge production environment as an encrypted variable (`forge variables set --encrypt --environment production ENTERPRISE_SIGNING_SEED_HEX <seed>`), entered by A while B watches. Then the offline file is moved to the owner's sealed backup (two copies, two locations) or destroyed per the owner's decision. The seed never enters chat, tickets, CI logs or the repository. Generating inside Forge secret storage is **not** used for production: an app-generated key cannot be published before first use, and the code refuses it (section 5).
4. Publish the fingerprint BEFORE the first production signature through at least two independent channels (decision B5): (a) the FirstTry-controlled trust page `docs/trust/signing-keys` and `keys.json` (production entry changes from `not_yet_published` to `active` in a reviewed commit by B), (b) the Marketplace listing / support documentation text, and (c) a signed statement in the owner's change record. A third copy is kept by the owner offline.
5. Approve (dual control): B, not A, sets `ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT` to the published fingerprint, then A sets `ENTERPRISE_PRODUCTION_SIGNING=ON` and `ENTERPRISE_SIGNING_ENVIRONMENT=production`. Either variable alone changes nothing.
6. Prove: export one pack and one scoped extract, verify both offline with the pinned fingerprint and `--environment production --require-authentic`; the administrator compares the gadget card fingerprint with the published value; B signs off.

## 2. Pinning guidance (customers and auditors)
Obtain the fingerprint from two channels that do not share an author with the extract (trust page and the customer's own change record). Verify with `--trusted-key-fingerprint <full fingerprint> --environment production --require-authentic`. Keep every fingerprint ever pinned together with its date range. An unpinned result is **internal consistency only**: it says nothing about who issued the file.

## 3. Rotation and revocation semantics for production
- Rotation: owner provides a new seed with a higher `ENTERPRISE_SIGNING_SEED_GENERATION`, publishes the new fingerprint, then switches. Overlap window: both fingerprints are published and pinned for at least 90 days (the Marketplace evidence retention horizon is the owner's decision) so packs issued before the switch keep verifying. The old key is marked retired in the history; it is not deleted from the published list.
- Grace period: verifiers accept packs signed by a retired key (`VERIFIED`) as long as the pack's generation time lies inside the key's validity window. No grace is given after revocation.
- Revocation: append-only; earliest instant kept; non-strict revocation leaves earlier packs `VERIFIED_BUT_KEY_LATER_REVOKED`; strict (compromise) fails every pack of that key. Publication: the revocation is added to `keys.json` (status `revoked`, instant, reason, strict flag) and to the exported key history.
- Emergency revoke: B and A publish the strict revocation in `keys.json` and the listing within the owner-set target (proposed: 4 hours), then rotate. Today the in-app manage resolver does **not** act on production keys (section 6); the published list and exported history are the revocation channel.

## 4. Key-compromise response
1. Contain: unset `ENTERPRISE_PRODUCTION_SIGNING` (exports become unsigned and say so) and remove the seed variable. 2. Revoke strictly in the published list and exported history; record the instant. 3. Notify affected customers through support using only public facts (fingerprint, instant, what to do: stop pinning it). 4. Generate a new key by the ceremony; publish; re-enable. 5. Re-issue important packs on request. 6. Post-incident review, recorded. Whether this triggers an Atlassian or regulatory notification is an owner / counsel decision.

## 5. What guards production signing today (code)
`resolveSigningEnvironment` honours the label `production` only when ALL hold: `ENTERPRISE_PRODUCTION_SIGNING` is exactly `ON`; an owner-provisioned seed exists (no app-generated production key, ever); `ENTERPRISE_PRODUCTION_SIGNING_FINGERPRINT` equals the fingerprint derived from that seed; neither is a published staging fingerprint (blocklist equals `keys.json`, tested). Otherwise the label is void: the export is the explicit UNSIGNED format 6, nothing is loaded or created, and the gadget card states the reason. Tests (`tests/runtime/productionKeyGuardR77.test.ts`) cover flag absent/spoofed, label spoofs, missing/wrong/uppercase approval, staging key reused, no secret or history written.

## 6. Manage resolver in production mode today
`ft_manageSigningKey_v1` refuses: ROTATE returns `ENVIRONMENT_NOT_STAGING`, REVOKE returns `KEY_NOT_STAGING`; the card shows a note that the owner manages production keys. Enabling it for production is a separate change that needs the owner decisions below.

## 7. Key history export (offline verification across rotations)
`ft_getSigningKeys_v1` returns `historyExport` (schema `ft.signing-key-history/1`: public key ids, fingerprints, environment, generation, activation/retirement/revocation instants, reason, strict flag, plus the list of non-revoked fingerprints). The card shows it as read-only text to save as `key-history.json` for `--key-history`. Tested: packs from before and after a staging rotation verify with the exported history; after a strict revocation the old pack fails offline.

## 8. Owner decisions and approvals needed before production keys are enabled
1. Approve the ceremony participants (A, B) and the sealed-backup location; decide whether the offline seed is kept or destroyed.
2. Choose the publication channels (B5) and who may merge a change to `keys.json`.
3. Approve running the ceremony and the Forge production variable changes (production deploy is not authorised by this branch).
4. Decide overlap window, grace period and the emergency-revoke target time.
5. Decide whether the key history export may be offered to customers as a download (current: read-only text in the admin card).
6. Decide whether the manage resolver may ever act on production keys (default: no; owner procedure).
7. Counsel / owner: compromise notification obligations.
8. Hosted proof on a staging site first (Forge secret and variable semantics, concurrent invocations, gadget rendering of the new card sections).
