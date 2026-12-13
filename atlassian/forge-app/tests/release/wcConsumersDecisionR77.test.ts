/**
 * R77 WC-C1 / WC-C2 consumer decision pins. Neither the write-create-task nor the write-restore-field-rollback variant has a supported consuming journey, and this file pins the facts that decision rests on, so that a
 * later change must revisit it deliberately. No consumer is wired here: nothing in this file enables a write.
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

describe('WC-C1 create task: the journey kit has no slot or engine that fits the bespoke task workflow', () => {
  it('the journey driver slot is a closed union of four restore/removal/recertification/deploy journeys; the task workflow keeps its own record type and is not a governed-engine item', () => {
    const kit = read('src/resolvers/enterprise/modules/journeyKit.ts');
    expect(kit).toMatch(/readonly slot: 'opsRestore' \| 'opsAccess' \| 'opsRecert' \| 'opsDeploy'/);
    expect(kit).toMatch(/readonly engine: GovernedEngine<any>/);
    const task = read('src/domain/enterprise/writes/createTask.ts');
    expect(task).toMatch(/export interface TaskRecord/);
    expect(task).not.toMatch(/GovernedEngine/);
  });
  it('the existing corrective-link correlation is read-only over the stored link ledger: it can never create a Jira task', () => {
    const port = read('src/infra/enterprise/correctiveLinkPort.ts');
    expect(port).toMatch(/READ-ONLY/); expect(port).not.toMatch(/requestJira|createIssue|asUser|asApp/);
  });
  it('no resolver, registry or deps wiring of the task workflow exists in shipped source', () => {
    for (const f of ['src/resolvers/enterprise/registry.ts', 'src/infra/enterprise/deps.ts']) expect(read(f), f).not.toMatch(/writeCreateTask|createTask/);
  });
});

describe('both variants stay inert and the shipped manifest stays unchanged', () => {
  it.each(['write-create-task', 'write-restore-field-rollback'])('%s has no overlay (no consumer is wired)', (v) => { expect(registry[v].overlay).toBeUndefined(); });
  it('the shipped manifest holds none of the scopes these variants add', () => {
    const shipped = scopesOf(read('manifest.yml'));
    const taskScopes = Array.isArray(TASK_SCOPES) ? TASK_SCOPES : Object.values(TASK_SCOPES as object).flat();
    expect(taskScopes.length).toBeGreaterThan(0);
    for (const s of [...taskScopes, 'write:field:jira', 'delete:field:jira']) if (/^(write|delete):/.test(String(s))) expect(shipped, String(s)).not.toContain(String(s));
  });
});
