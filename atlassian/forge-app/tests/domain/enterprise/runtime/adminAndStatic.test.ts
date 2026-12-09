/** Administrator start-job path (driven in the administrator invocation) and static guarantees: no asUser in scheduled/queue paths, no module state, no new scopes, manifest shape. */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import YAML from 'yaml';
import { JiraQuotaPool, customSpec } from '../../../support/scale/index.mts';
import { makeRuntime } from './support/runtimeRig.mts';
import { wakeFor } from '../../../../src/domain/enterprise/collection/queueAdapter';
import { validateRunManifest, runManifestKey } from '../../../../src/domain/enterprise/runManifest';

const APP = resolve(__dirname, '..', '..', '..', '..');
const SRC = join(APP, 'src');
const ID = 'req-admin-0001';

describe('administrator start-job resolver (ADMIN_INITIATED, driven in the administrator invocation)', () => {
  it('admits, drives the job with the administrator listing comparison, commits ADMIN_INITIATED evidence where projects reaches COMPLETE; a duplicate click returns the same job', async () => {
    const rt = makeRuntime({ tenant: customSpec('small', { name: 'rt-admin', users: 80, projects: 20, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) });
    const a = await rt.call('ft_startCollectionJob_v1', { clientRequestId: ID, collectionKind: 'SHALLOW' });
    expect(a).toMatchObject({ ok: true, data: { status: 'ACCEPTED', driven: 'COMMITTED', continuation: null, job: { state: 'COMMITTED', contextKind: 'ADMIN_INITIATED' }, audit: { kind: 'JOB_ADMITTED', actor: { kind: 'NONE' } } } });
    expect(rt.audit.some((e) => e.kind === 'JOB_ADMITTED')).toBe(true);
    const id = a.data.job.jobId as string;
    const rm = validateRunManifest(rt.world.kvs.rawGet(runManifestKey(id)));
    expect(rm.ok && rm.value.collectionContext).toBe('ADMIN_INITIATED');
    expect(rm.ok && Object.fromEntries(rm.value.datasets.map((d) => [d.datasetKind, d.coverageState]))).toEqual({ accounts: 'COMPLETE', projects: 'COMPLETE' });
    const again = await rt.call('ft_startCollectionJob_v1', { clientRequestId: ID, collectionKind: 'SHALLOW' });
    expect(again.data).toMatchObject({ status: 'DUPLICATE', job: { jobId: id } });
    expect(rt.jobKeys().length).toBe(1);
    expect(await rt.call('ft_getCollectionJobStatus_v1', { jobId: id })).toMatchObject({ ok: true, data: { state: 'COMMITTED', terminal: true } });
  });
  it('is refused while a job waits for quota (the waiting job is reported, nothing new is created) and while the kill switch is on', async () => {
    const pool = new JiraQuotaPool(60);
    const rt = makeRuntime({ pool, tenant: customSpec('small', { name: 'rt-adm-q', users: 300, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) });
    const first = await rt.call('ft_startCollectionJob_v1', { clientRequestId: ID });
    expect(first.data.job.state).toBe('WAITING_QUOTA'); expect(first.data.continuation).toBe('CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID');
    const second = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'req-admin-0002' });
    expect(second.data).toMatchObject({ status: 'REFUSED_ACTIVE_JOB', jobId: first.data.job.jobId });   // the active (waiting) job is reported first; nothing new is created
    const ctl = await rt.store.getControl(); expect(ctl.quota.stopUntilMs).toBeGreaterThan(rt.world.clock.now());
    expect(rt.jobKeys().length).toBe(1);
    const rt2 = makeRuntime();
    await rt2.call('ft_setCollectionFlags_v1', { expectedVersion: 0, collectionEnabled: false });
    expect((await rt2.call('ft_startCollectionJob_v1', { clientRequestId: ID })).data).toMatchObject({ status: 'REFUSED_DISABLED' });
    expect(rt2.jobKeys()).toEqual([]);
  });
  it('the queue consumer never executes an administrator job: the wake is dropped with no state change and no Jira call', async () => {
    const pool = new JiraQuotaPool(60);
    const rt = makeRuntime({ pool, tenant: customSpec('small', { name: 'rt-adm-c', users: 300, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) });
    const a = await rt.call('ft_startCollectionJob_v1', { clientRequestId: ID });
    const job = (await rt.store.getJob(a.data.job.jobId))!;
    const calls = rt.world.meter.jira.calls; const before = rt.writes();
    const r = await rt.world.runAsync(() => rt.consumer({ payload: wakeFor(job) }, {}), { limitMs: 300_000 });
    expect(r.status).toBe('COMPLETED');
    expect(rt.world.meter.jira.calls).toBe(calls); expect(rt.writes()).toBe(before);
    expect((await rt.store.getJob(job.jobId))!.seq).toBe(job.seq);
  });
});

function importGraph(entries: string[]): string[] {
  const seen = new Set<string>(); const q = [...entries];
  while (q.length) {
    const f = q.pop()!; if (seen.has(f) || !existsSync(f)) continue; seen.add(f);
    // R67: a TYPE-ONLY import is erased at compile time and executes nothing, so it does not put the imported file on the runtime path (campaigns/evidenceDescriptor imports types from accessGrants).
    for (const m of readFileSync(f, 'utf8').replace(/^\s*import\s+type\s[^;]*;?$/gm, '').matchAll(/(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
      if (!m[1].startsWith('.')) continue;
      const base = resolve(dirname(f), m[1]);
      for (const c of [`${base}.ts`, join(base, 'index.ts')]) if (existsSync(c)) { q.push(c); break; }
    }
  }
  return [...seen];
}
const code = (f: string) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('static guarantees', () => {
  const entries = [join(SRC, 'enterprise', 'scheduled.ts'), join(SRC, 'enterprise', 'consumer.ts')];
  const graph = importGraph(entries);
  it('no file reachable from the scheduled or consumer entries calls asUser (the app identity is the only one), and the executor type has no user-identity method', () => {
    expect(graph.length).toBeGreaterThan(15);
    const hits = graph.filter((f) => /\.asUser\b|\basUser\s*\(|requestConfluence|impersonat/i.test(code(f)));
    expect(hits).toEqual([]);
    expect(graph.some((f) => f.endsWith('collectionForgeAdmin.ts'))).toBe(false);
    expect(graph.some((f) => f.endsWith('modules/collection.ts'))).toBe(false);
  });
  it('the only file of the collection plane that reads Jira as a user is collectionForgeAdmin.ts, imported lazily by the resolver module only', () => {
    const files = ['jobEntityStore', 'queue', 'scheduleRuntime', 'collectionExecutor', 'collectionEvaluation', 'collectionRuntime', 'collectionForge'].map((n) => join(SRC, 'infra', 'enterprise', `${n}.ts`));
    for (const f of files) expect(code(f), f).not.toMatch(/asUser/);
    expect(code(join(SRC, 'infra', 'enterprise', 'collectionForgeAdmin.ts'))).toMatch(/asUser/);
    expect(code(join(SRC, 'resolvers', 'enterprise', 'modules', 'collection.ts'))).toMatch(/require\('\.\.\/\.\.\/\.\.\/infra\/enterprise\/collectionForgeAdmin'\)/);
  });
  it('no module-level mutable state and no ambient clock or randomness in the new runtime files', () => {
    for (const f of [...graph.filter((g) => /infra\/enterprise|src\/enterprise|modules\/collection/.test(g)), join(SRC, 'resolvers', 'enterprise', 'modules', 'collection.ts')]) {
      const c = code(f);
      expect(c, f).not.toMatch(/^(?:let|var)\s/m);
      expect(c, f).not.toMatch(/Math\.random|new Date\(\)/);
      if (!/collectionForge\.ts$/.test(f)) expect(c, f).not.toMatch(/Date\.now\(\)/);
      expect(c, f).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/);
    }
  });
  it('manifest: scopes unchanged, no webtrigger/external/licensing, the pump is hourly with its own timeout, the consumer has a separate 300 s function', () => {
    const m = YAML.parse(readFileSync(join(APP, 'manifest.yml'), 'utf8'));
    // R77 VARIANT BRANCH ONLY: three production scopes plus the 19 extended read scopes
    expect(m.permissions.scopes).toEqual([...["read:jira-user", "read:jira-work", "storage:app", "read:application-role:jira", "read:audit-log:jira", "read:avatar:jira", "read:custom-field-contextual-configuration:jira", "read:field-configuration:jira", "read:field:jira", "read:group:jira", "read:issue-type-scheme:jira", "read:issue-type-screen-scheme:jira", "read:issue-type:jira", "read:notification-scheme:jira", "read:project-category:jira", "read:project-role:jira", "read:project:jira", "read:screen-scheme:jira", "read:screen:jira", "read:user:jira", "read:workflow-scheme:jira", "read:workflow:jira"]]);
    expect(m.permissions.external).toBeUndefined(); expect(m.modules.webtrigger).toBeUndefined(); expect(m.app.licensing).toBeUndefined();
    const fn = Object.fromEntries(m.modules.function.map((f: any) => [f.key, f]));
    expect(m.modules.scheduledTrigger[0].interval).toBe('hour');
    expect(fn['ft-collection-pump-fn']).toMatchObject({ handler: 'enterprise/scheduled.handler', timeoutSeconds: 55 });
    expect(fn['ft-collect-consumer-fn']).toMatchObject({ handler: 'enterprise/consumer.handler', timeoutSeconds: 300 });
    for (const f of Object.values(fn) as any[]) expect(existsSync(join(SRC, f.handler.replace(/\.[^.]+$/, '') + '.ts'))).toBe(true);
    expect(m.modules.scheduledTrigger[0].filter).toBeUndefined();
  });
});
