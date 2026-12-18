/**
 * R77 WC-C1 / WC-C2 pins. WC-C1 (create task) has its own isolated consumer: resolver module, change store and Jira adapter wired ONLY by the non-production variants write-create-task and write-create-task-min
 * (behaviour is tested in writeCreateTaskModule.wc, writeTaskUi.wc.dom and the writeCreateTask*Wc tests). WC-C2 rollback has no consumer (no second recovery engine). This file keeps the isolation pins: nothing here enables a write.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rollbackPlanFor } from '../../src/domain/enterprise/writes/restoreField';
import { TASK_SCOPES } from '../../src/domain/enterprise/writes/createTask';

const APP = join(__dirname, '..', '..');
const read = (r: string): string => readFileSync(join(APP, r), 'utf8');
const registry = JSON.parse(read('tools/variants/variants.json')).variants as Record<string, { overlay?: string; manifest?: string }>;
const scopesOf = (y: string): string[] => { const i = y.indexOf('  scopes:'); return y.slice(i).split('\n').slice(1).map((l) => l.match(/^\s+-\s+(\S+)/)?.[1]).filter((x): x is string => !!x); };

describe('WC-C2 rollback: the only supported recovery is the existing, separately governed trash journey (no second recovery engine)', () => {
  it('the rollback plan of a restore is exact but NOT automated, and its inverse is the trash operation that the ops-journey variant already carries', () => {
    const p = rollbackPlanFor('a'.repeat(64), [{ seq: 1, fieldId: 'customfield_10001' }, { seq: 2, fieldId: 'customfield_10002' }]);
    expect(p.automated).toBe(false);
    expect(p.steps.map((s) => s.operation)).toEqual(['TRASH_FIELD', 'TRASH_FIELD']);
    expect(p.steps.map((s) => s.fieldId)).toEqual(['customfield_10002', 'customfield_10001']);
    expect(p.statement).toMatch(/does not run it/);
    expect(p.statement).toMatch(/does not recreate anything/);
  });
  it('the ops-journey variant already ships the delete scope the rollback needs; the rollback variant only adds write:field:jira (restore) on top of that set', () => {
    const trash = scopesOf(read(registry['write-trash-field'].manifest!)); const rb = scopesOf(read(registry['write-restore-field-rollback'].manifest!));
    expect(registry['ops-journey'].manifest).toBe(registry['write-trash-field'].manifest);
    expect(trash).toContain('delete:field:jira');
    expect(rb.filter((s) => !trash.includes(s))).toEqual(['write:field:jira']);
  });
  it('the restore journey states that a restore is a re-creation, not a rollback (no universal rollback claim)', () => {
    expect(read('src/resolvers/enterprise/modules/opsRestore.ts')).toMatch(/A restore is a re-creation, not a rollback/);
  });
});

describe('WC-C1 create task: the consumer is the existing workflow behind its own resolver module, isolated to non-production variants', () => {
  it('the journey driver slot stays a closed union and the task workflow keeps its own record type (it is not forced into the governed engine)', () => {
    const kit = read('src/resolvers/enterprise/modules/journeyKit.ts');
    expect(kit).toMatch(/readonly slot: 'opsRestore' \| 'opsAccess' \| 'opsRecert' \| 'opsDeploy'/);
    const task = read('src/domain/enterprise/writes/createTask.ts');
    expect(task).toMatch(/export interface TaskRecord/); expect(task).not.toMatch(/GovernedEngine/);
  });
  it('the corrective-link port stays read-only; the task module links only through the existing remediation confirmation and records no verification', () => {
    const port = read('src/infra/enterprise/correctiveLinkPort.ts'); expect(port).toMatch(/READ-ONLY/); expect(port).not.toMatch(/requestJira|createIssue|asUser|asApp/);
    const mod = read('src/resolvers/enterprise/modules/writeCreateTask.ts');
    expect(mod).toMatch(/ft_remConfirmLink_v1/); expect(mod).toMatch(/countsAsRemediation: false/); expect(mod).not.toMatch(/recordVerification|recordProof|markHandedOff|@forge\/api|requestJira/);
  });
  it('the shipped Forge shell never supplies the task store or port; only the variant overlays do', () => {
    expect(read('src/infra/enterprise/deps.ts')).not.toMatch(/writeCreateTask|forgeTaskPort/);
    for (const v of ['write-create-task', 'write-create-task-min']) { const o = JSON.parse(read(registry[v].overlay!)); expect(o.wires).toEqual(['deps.writeCreateTask']); expect(read(`variants/${v}/overlay/deps.overlay.ts`)).toMatch(/forgeTaskWritePort/); }
  });
});

describe('production isolation and default-off', () => {
  it('the rollback variant stays inert (no overlay, no consumer)', () => { expect(registry['write-restore-field-rollback'].overlay).toBeUndefined(); });
  it('the shipped manifest holds none of the scopes these variants add; the reduced task variant adds exactly the five write-side scopes', () => {
    const shipped = scopesOf(read('manifest.yml'));
    const taskScopes = Array.isArray(TASK_SCOPES) ? TASK_SCOPES : Object.values(TASK_SCOPES as object).flat(); expect(taskScopes.length).toBeGreaterThan(0);
    for (const s of [...taskScopes, 'write:field:jira', 'delete:field:jira']) if (/^(write|delete):/.test(String(s))) expect(shipped, String(s)).not.toContain(String(s));
    const min = scopesOf(read(registry['write-create-task-min'].manifest!)); expect(min.filter((x) => !shipped.includes(x))).toEqual(['write:issue:jira', 'write:comment:jira', 'write:comment.property:jira', 'write:attachment:jira', 'read:issue:jira']);
    expect(scopesOf(read(registry['write-create-task'].manifest!)).filter((x) => !shipped.includes(x))).toHaveLength(18);
  });
  it('the capability is default OFF: the flag is not in the shipped manifest', () => { expect(read('manifest.yml')).not.toMatch(/ENTERPRISE_WRITE_CREATE_TASK/); });
});
