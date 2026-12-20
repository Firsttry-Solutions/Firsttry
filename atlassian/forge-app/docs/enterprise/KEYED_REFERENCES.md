# Installation-isolated keyed references (R76)

`src/infra/enterprise/keyedRefProvider.ts`. Default OFF: nothing constructs it in production; the reporting module uses it only if `remediationHistory.refKeys` is supplied.

- SDK facts (verified in @forge/kvs 2.1.3 typings, `kvs.d.ts`): `kvs.getSecret`, `kvs.setSecret` (with `keyPolicy`, as already used by the actor secret via `forgeSecretPort`), `kvs.deleteSecret` exist. UNVERIFIED here (needs a hosted run): behaviour of FAIL_IF_EXISTS conflict error shape in production (the port matches 409/412/"exists"), secret value size and per-call latency.
- Key: 32 random bytes per installation and generation in secret storage `ft:gov:v1:refsec:<gen>` (separate from the actor secret). Subkey per purpose (`issue-ref`, `source-head-ref`): HKDF-SHA-256 (salt `ft-ref:v1:<installationId>`, info `ft-ref:v1:purpose:<purpose>`); reference = HMAC-SHA-256 over the message. No egress, no new permission.
- Run-local: messages include the run id, so references do not correlate across packs; the key lets the installation recompute them (head refs link a pack to the internal chain). Persistent cross-pack correlation is NOT provided. Without a usable key, pack-local ordinals ("Issue 3") are used.
- Rotation: `rotate()` creates generation g+1 (create-only) then deletes older generations; references made earlier no longer recompute or correlate. Max 64 generations (fails closed). Crash between the two writes: highest generation wins, next rotate/erase cleans up.
- Deletion: `erase()` deletes all generations: the installation can no longer recompute or re-identify any issued reference (privacy erasure lever). A later `prepare()` creates a fresh key.
- Pseudonymisation is NOT anonymisation: while the key exists the installation can recompute references from a known id, and issue ids are small integers. Only key destruction removes that ability.
- Errors are constant codes (REF_KEY_UNAVAILABLE, REF_PURPOSE_INVALID, REF_ROTATION_EXHAUSTED, REF_INSTALLATION_ID_INVALID); no key material in logs, errors or packs.


## G1: purpose `collection-page-fp`
Third purpose (internal only, never exported or logged): the keyed repeated-page fingerprint of the accounts listing stored in the job checkpoint. Message = job id + sorted canonical account-id list; the stored value carries the key generation and a 16-hex key-check so that rotation, erasure or replacement of the key is detected and continuation is refused. See PERSONAL_DATA_INVENTORY_R76.md row 12 and the G1 change record.
