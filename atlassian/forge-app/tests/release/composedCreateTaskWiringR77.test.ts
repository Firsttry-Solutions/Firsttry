/**
 * Create-task (WC-C1) in the COMPOSED variant wiring (R77): the real composeOpsWiring wires deps.writeCreateTask only when the overlay supplies the (reduced-scope) task port, with its OWN schema-bound store and its OWN kill switch
 * (scope CREATE_TASK, default OFF); the flag ENTERPRISE_WRITE_CREATE_TASK gates it; enabling task creation never enables another capability; production stays isolated (no shipped-shell reference). Synthetic port, LOCAL_PROVEN.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { composeOpsWiring, SWITCH_SCOPES } from '../../variants/ops-composed/compose';
import { writeCreateTaskModule } from '../../src/resolvers/enterprise/modules/writeCreateTask';
import { writeRestoreFieldModule } from '../../src/resolvers/enterprise/modules/writeRestoreField';
import { createKvSchemaChangeStore } from '../../variants/common/kvChangeStore';
import { SyntheticJira } from '../support/r77/syntheticJira.mts';
import { FakeTaskPort, AuditSink, actorOf } from '../support/r77/writeFakes.mts';
import { memoryKv } from '../support/r77/journeyWorld.mts';

const APP = join(__dirname, '../..');
function world(flags: string[], withPort = true) {
  const jira = new SyntheticJira(); const kv = memoryKv(); const audit = new AuditSink(); const clock = { t: Date.parse('2026-12-10T10:00:00Z') }; const env: Record<string, string | undefined> = {}; for (const f of flags) env[f] = 'true';
  const port = new FakeTaskPort(); const wired = composeOpsWiring({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t, ...(withPort ? { taskPort: () => port } : {}) });
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...wired } } as any);
  const mods: Record<string, any> = { ...writeCreateTaskModule.resolvers, ...writeRestoreFieldModule.resolvers };
  const invoke = async (key: string, payload: Record<string, unknown> = {}, who = 1): Promise<any> => { clock.t += 1000; return mods[key]({ payload }, call(who)); };
  return { kv, wired, invoke, port };
}

describe('composed variant: create-task wiring', () => {
  it('the slot exists only when the overlay supplies the port; the shipped-shell file never references the task port or the composed wiring', () => {
    expect(world([], true).wired.writeCreateTask).toBeDefined(); expect(world([], false).wired.writeCreateTask).toBeUndefined();
    expect(readFileSync(join(APP, 'src/infra/enterprise/deps.ts'), 'utf8')).not.toMatch(/writeCreateTask|forgeTaskPort|composeOpsWiring/);
    expect(readFileSync(join(APP, 'variants/ops-composed/overlay/deps.overlay.ts'), 'utf8')).toMatch(/forgeTaskWritePort/); expect(SWITCH_SCOPES.createTask).toBe('CREATE_TASK');
  });
  it('default OFF: without the flag the capability is DISABLED_BY_DEPLOYMENT; with the flag but without the switch it is SWITCHED_OFF; the switch alone cannot override the flag', async () => {
    const off = world([]); expect((await off.invoke('ft_writeCreateTaskGet_v1')).data.status).toBe('DISABLED_BY_DEPLOYMENT'); expect((await off.invoke('ft_writeCreateTaskEnable_v1')).code).toBe('WRITE_DISABLED'); expect(off.port.calls).toHaveLength(0);
    const on = world(['ENTERPRISE_WRITE_CREATE_TASK']); expect((await on.invoke('ft_writeCreateTaskGet_v1')).data.status).toBe('SWITCHED_OFF');
    expect((await on.invoke('ft_writeCreateTaskEnable_v1')).ok).toBe(true); expect((await on.invoke('ft_writeCreateTaskGet_v1')).data.status).toBe('AVAILABLE'); expect((await on.invoke('ft_writeCreateTaskDisable_v1')).ok).toBe(true); expect((await on.invoke('ft_writeCreateTaskGet_v1')).data.status).toBe('SWITCHED_OFF');
  });
  it('capability isolation: enabling task creation switches no other capability on, and its store is schema-bound (it rejects another capability\'s schema)', async () => {
    const w = world(['ENTERPRISE_WRITE_CREATE_TASK', 'ENTERPRISE_WRITE_RESTORE_FIELD']); expect((await w.invoke('ft_writeCreateTaskEnable_v1')).ok).toBe(true);
    expect((await w.invoke('ft_writeCreateTaskGet_v1')).data.status).toBe('AVAILABLE'); expect((await w.invoke('ft_writeRestoreFieldGet_v1')).data.status).toBe('SWITCHED_OFF');
    const wrong = createKvSchemaChangeStore<any>(w.kv, 'ft.writeChange.restoreField@1'); await expect(wrong.create('x', 'wc_' + '1'.repeat(32), { changeId: 'wc_' + '1'.repeat(32), schema: 'ft.writeChange.createTask@1' })).rejects.toThrow('STORED_CHANGE_CORRUPT');
  });
});
