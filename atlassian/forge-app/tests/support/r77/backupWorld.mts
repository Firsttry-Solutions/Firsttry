/** World for the OPS-BACKUP tests (R77): a SYNTHETIC Jira seen through (a) the snapshot source GET port (what the collector reads) and (b) the restore adapter (what the restore journey reads and writes), one in-memory KV, the REAL opsBackup / opsRestore modules. No network, no customer data. */
import { opsBackupModule } from '../../../src/resolvers/enterprise/modules/opsBackup';
import { opsRestoreModule } from '../../../src/resolvers/enterprise/modules/opsRestore';
import { opsLicenceModule } from '../../../src/resolvers/enterprise/modules/opsLicence';
import { createKvConfigSnapshotStore } from '../../../src/infra/enterprise/configSnapshotStore';
import { createJiraConfigRestoreAdapter } from '../../../variants/write-config-restore/jiraConfigRestorePort';
import type { SnapshotReadPort } from '../../../src/infra/enterprise/snapshotJiraSource';
import type { SnapshotTrust } from '../../../src/resolvers/enterprise/modules/configSnapshots';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { SyntheticJira } from './syntheticJira.mts';
import { AuditSink, MemoryWriteStore, actorOf } from './writeFakes.mts';
import { memoryKv } from './journeyWorld.mts';
import { C9_POLICY, C9_SEED } from './governedFixtures.mts';

export const T0 = Date.parse('2026-12-10T10:00:00Z');
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body }) as never;

/** The snapshot-source view of a SyntheticJira. `script(path)` may answer a fault instead. */
export function sourcePortOf(jira: SyntheticJira, script: { fn: ((path: string) => ReturnType<typeof res> | undefined) | null }, log: string[]): SnapshotReadPort {
  return { async get(path: string) {
    log.push(path); const f = script.fn?.(path); if (f) return f; let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/rest\/api\/3\/field\/search\?type=custom&startAt=([0-9]+)&maxResults=([0-9]+)$/))) {
      const all = [...jira.fields.entries()].filter(([, f2]) => f2.state === 'ACTIVE').map(([id]) => ({ id })).sort((a, b) => (a.id < b.id ? -1 : 1)); const s = Number(m[1]), n = Number(m[2]);
      return res(200, { startAt: s, maxResults: n, total: all.length, isLast: s + n >= all.length, values: all.slice(s, s + n) });
    }
    if (path === '/rest/api/3/permissionscheme?expand=permissions') return res(200, { permissionSchemes: [...jira.schemes.entries()].map(([id, s]) => ({ id: Number(id), permissions: s.grants.map((g) => ({ permission: g.permission, holder: { type: g.holder.type, parameter: g.holder.parameter } })) })) });
    if (path.startsWith('/rest/api/3/project/search')) return res(200, { values: [...new Set([...jira.roles.keys()].map((k) => k.split('|')[0]))].map((key) => ({ key })), isLast: true });
    if ((m = path.match(/^\/rest\/api\/3\/project\/([A-Z0-9_]+)\/role$/))) { const o: Record<string, string> = {}; for (const k of jira.roles.keys()) { const [pk, rid] = k.split('|'); if (pk === m[1]) o[`Role${rid}`] = `https://x.invalid/rest/api/3/project/${pk}/role/${rid}`; } return res(200, o); }
    if ((m = path.match(/^\/rest\/api\/3\/project\/([A-Z0-9_]+)\/role\/([0-9]+)$/))) { const r = jira.roles.get(`${m[1]}|${m[2]}`); return r ? res(200, { actors: r.actors }) : res(404, {}); }
    return res(404, {});
  } };
}

export function backupWorld(over: { wired?: boolean; trust?: 'signed' | 'unsigned' | 'none'; extraFields?: number; tenant?: string } = {}) {
  const jira = new SyntheticJira().addField('customfield_10001', 'ACTIVE').addField('customfield_10002', 'ACTIVE').addScheme('10000').addRole('OPS', '10002')
    .withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors').withGrant('10000', 'CREATE_ISSUES', 'group', 'team-a').withGroupActor('OPS', '10002', 'legacy-actors');
  // a holder the restore cannot represent (application role) makes the permission dataset honestly PARTIAL; the default world keeps only representable holders
  const sch = jira.schemes.get('10000')!; sch.grants = sch.grants.filter((g: any) => g.holder.type === 'group');
  for (let i = 0; i < (over.extraFields ?? 0); i += 1) jira.addField(`customfield_${20000 + i}`, 'ACTIVE');
  for (const g of ['temp-contractors', 'team-a', 'legacy-actors']) jira.groups.add(g);   // the groups still exist in the directory; only the grants/actors were removed
  const clock = { t: T0 }; const kv = memoryKv(); const audit = new AuditSink(); const log: string[] = []; const script: { fn: ((path: string) => any) | null } = { fn: null };
  const env: Record<string, string | undefined> = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: 'staging', ENTERPRISE_WRITE_CONFIG_RESTORE: 'true' };
  const kill = { allow: true };
  const trust: SnapshotTrust = over.trust === 'none' ? { policy: null } : over.trust === 'unsigned' ? { policy: C9_POLICY } : { policy: C9_POLICY, signer: { seedHex: C9_SEED, generation: 1 } };
  const adapter = createJiraConfigRestoreAdapter({ transport: jira, nowMs: () => clock.t, allowWrites: async () => kill.allow, readPolicy: async () => ({ status: 'OK', value: { version: 'p1', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] } as never }) });
  const sourcePort = sourcePortOf(jira, script, log); const snapStore = createKvConfigSnapshotStore(kv, true, () => clock.t);
  const restorePort = { fields: adapter.fields, permissions: adapter.permissions, roles: adapter.roles, access: adapter.access, snapshots: snapStore, snapshotPolicy: C9_POLICY };
  const restoreStore = new MemoryWriteStore();
  const backupWiring = { readPort: () => sourcePort, trust: () => trust, presence: () => ({ fields: adapter.fields, permissions: adapter.permissions, roles: adapter.roles }) };
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: over.tenant ?? 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) },
      ...(over.wired === false ? {} : { opsBackup: backupWiring, opsLicence: { enabled: true }, opsRestore: { store: restoreStore, port: () => restorePort, killSwitchAllows: async () => kill.allow, setSwitch: async (on: boolean) => { kill.allow = on; return on; },
        proposerOf: async (id: string) => ((restoreStore.rows.get(`${scopeDigestOf('tenant-A')}|${id}`) as any)?.record.proposer as any) ?? null } }) } } as any);
  const mods = { backup: opsBackupModule, restore: opsRestoreModule, licence: opsLicenceModule };
  const invoke = async (journey: keyof typeof mods, key: string, payload: Record<string, unknown>, who = 1): Promise<any> => { clock.t += 1000; return mods[journey].resolvers[key]({ payload }, call(who)); };
  return { jira, kv, audit, clock, env, kill, log, script, trust, snapStore, restorePort, call, invoke, res };
}
export type BackupWorld = ReturnType<typeof backupWorld>;
