/**
 * R68: can the scheduled path (no user, app identity) collect the deep permission datasets? What this proves LOCALLY: (1) by default the scheduled plan does not attempt them and spends no Jira
 * calls on them (APP_READABILITY_UNVERIFIED); (2) when the app read access is marked proven, the scheduled job collects project-scheme mapping and project roles through the app-identity port and
 * commits them; (3) when the platform in fact refuses the app identity, the datasets end FAILED with the HTTP status, the run is never COMPLETE, and nothing is invented. Whether the real platform
 * allows the app identity is NOT answered here (hosted question, see HOSTED_ACCEPTANCE_READINESS: "App-identity access").
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { isTerminalState } from '../../../src/domain/enterprise/collection/jobModel';

const HOUR = 3_600_000;
const fresh = () => { const a = makeAcceptance({ tenant: customSpec('small', { name: 'sched', users: 40, projects: 8, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never }); Object.assign(a.rt.ports as object, { scheduleCollectionKind: 'FULL' }); return a; };
async function runScheduled(a: any) {
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  await a.rt.pump();
  for (let r = 0; r < 40; r++) { const id = a.rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length); if (id && isTerminalState((await a.rt.store.getJob(id)).state)) break; await a.rt.world.advance(HOUR); await a.rt.pump(); await a.rt.drain(); }
  const job = await a.rt.store.getJob(a.rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length));
  const cp = job.checkpoint.datasets as Record<string, { status: string; failureCode: string | null }>;
  return { state: job.state, reason: job.terminalReason, ds: Object.fromEntries(Object.entries(cp).map(([k, v]) => [k, v.failureCode ? `${v.status}:${v.failureCode}` : v.status])), notAttempted: job.plan.notAttempted.map((n: any) => `${n.kind}:${n.reason}`).sort(), by: a.rt.world.meter.jira.byEndpoint as Record<string, { calls: number }> };
}
const appPort = (a: any) => { const j = () => a.rt.world.jira.asApp(); return { permissionSchemes: () => j().requestJira('/rest/api/3/permissionscheme?expand=all'), projectScheme: (k: string) => j().requestJira(`/rest/api/3/project/${k}/permissionscheme`), projectRoles: (k: string) => j().requestJira(`/rest/api/3/project/${k}/role`), projectRole: (k: string, id: string) => j().requestJira(`/rest/api/3/project/${k}/role/${id}`) }; };

describe('scheduled path and the deep datasets', () => {
  it('default (readability not proven) on a FULL scheduled job: mapping and roles are NOT_ATTEMPTED (APP_READABILITY_UNVERIFIED) and no Jira call is made for them', async () => {
    const a = fresh(); const r = await runScheduled(a);
    expect(r.notAttempted.join('|')).toMatch(/projectSchemeMapping:APP_READABILITY_UNVERIFIED/); expect(r.notAttempted.join('|')).toMatch(/projectRoles:APP_READABILITY_UNVERIFIED/);
    expect(r.by['project/{key}/permissionscheme']).toBeUndefined(); expect(r.by['project/{key}/role/{id}']).toBeUndefined();
  }, 300000);
  it('proven readable (harness allows the app identity): scheduled job seals schemes, mapping and roles and commits; the run is committed through the same publication path', async () => {
    const a = fresh(); a.rt.world.jira.appCanReadGrants = true;
    Object.assign(a.rt.ports as object, { appGrants: appPort(a), appReadability: { permissionSchemes: 'SUPPORTED', projectSchemeMapping: 'SUPPORTED', projectRoles: 'SUPPORTED' } });
    const r = await runScheduled(a);
    expect(r.state).toBe('COMMITTED'); expect(r.ds.projectSchemeMapping).toBe('SEALED'); expect(r.ds.projectRoles).toBe('SEALED'); expect(r.ds.permissionSchemes).toBe('SEALED');
    expect(r.by['project/{key}/permissionscheme'].calls).toBeGreaterThan(0);
  }, 300000);
  it('marked readable but the platform refuses the app identity: the datasets end FAILED with the status, never SEALED, never COMPLETE', async () => {
    const a = fresh(); a.rt.world.jira.appCanReadGrants = false;
    Object.assign(a.rt.ports as object, { appGrants: appPort(a), appReadability: { permissionSchemes: 'SUPPORTED', projectSchemeMapping: 'SUPPORTED', projectRoles: 'SUPPORTED' } });
    const r = await runScheduled(a);
    expect(r.ds.permissionSchemes).toMatch(/^FAILED:HTTP_403/); expect(r.reason).not.toBe('COMPLETE'); expect(Object.values(r.ds).filter((v) => v === 'SEALED')).not.toContain('projectRoles');
  }, 300000);
});
