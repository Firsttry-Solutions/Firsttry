/**
 * Forge adapter of the C3 trash-field WRITE port (R77, VARIANT: NOT part of `src/`, not built, not imported by any resolver; the scope it needs, `delete:field:jira`, exists only in
 * `variants/write-trash-field/manifest.write-trash-field.variant.yml`). Composition of two reviewed, allowlisted adapters: the READ half of the restore adapter (GET only: field state and associations)
 * and the single trash call (`POST /rest/api/3/field/{customfield_N}/trash`, asUser, no body). The object returned exposes exactly three methods; there is no restore and no delete method.
 * DANGER (stated, owner decision): the granted scope `delete:field:jira` technically also covers `DELETE /field/{id}` (permanent). Only the allowlist of the trash adapter stands between this app and that call.
 */
import type { FieldTrashWritePort } from '../../src/domain/enterprise/writes/trashField';
import { forgeRestoreFieldWritePort } from '../write-restore-field/forgeRestoreFieldPort';
import { forgeTrashFieldPort } from '../write-restore-field-rollback/forgeTrashFieldPort';

export function forgeTrashFieldWritePort(nowMs: () => number = Date.now): FieldTrashWritePort {
  const reads = forgeRestoreFieldWritePort(nowMs); const trash = forgeTrashFieldPort(nowMs);
  return {
    readField: (id) => reads.readField(id),
    readAssociations: (id) => reads.readAssociations(id),
    trashField: (id, _idempotencyKey) => trash.trashField(id),   // the key is persisted by the workflow BEFORE the call; Jira's trash call is naturally idempotent (a second call on a trashed field is refused and resolved by a read)
  };
}
