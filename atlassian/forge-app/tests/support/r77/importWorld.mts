/** World for the snapshot IMPORT tests (R77 OPS-DEPLOY): the REAL import resolvers and the REAL imported-source store over a recording in-memory KV, on top of the deploy world (a synthetic TARGET site). The source site is a DIFFERENT synthetic installation; its signed snapshot comes from the C9 fixtures. No network, no customer data, no production key (the signing seeds are synthetic). */
import { opsDeployImportModule } from '../../../src/resolvers/enterprise/modules/opsDeployImport';
import { createKvImportedSourceStore } from '../../../src/infra/enterprise/importedSourceStore';
import { IMPORT_SCHEMA, type ImportConfig } from '../../../src/domain/enterprise/writes/importedSource';
import type { KvStore, SetOptions } from '../../../src/domain/enterprise/kvPort';
import { C9_POLICY, C9_TENANT, buildC9Parts } from './governedFixtures.mts';
import { deployWorld } from './deployWorld.mts';
import { memoryKv } from './journeyWorld.mts';

export type Parts = ReturnType<typeof buildC9Parts>;
/** the sealed import document of a source snapshot: the signed header and the descriptor of every recorded object */
export const docOf = (p: Parts, over: Record<string, unknown> = {}): Record<string, unknown> => ({ schema: IMPORT_SCHEMA, header: p.record, objects: [...p.payloads.values()].map((v: any) => ({ ref: v.ref, descriptor: v.descriptor })), ...over });
export const textOf = (d: unknown): string => JSON.stringify(d);
export const OWNER_CONFIG: ImportConfig = { sourceTenantId: C9_TENANT, policy: C9_POLICY };
export function importWorld(over: { config?: ImportConfig | undefined | 'none'; parts?: Parts } = {}) {
  const dw = deployWorld({ noSource: true, ...(over.parts ? { parts: over.parts } : {}) });
  const sets: { key: string; options: SetOptions | undefined }[] = [];
  const base = memoryKv(); const kv: KvStore & { data: Map<string, unknown> } = Object.assign(Object.create(base), { data: base.data,
    get: (k: string) => base.get(k), delete: (k: string) => base.delete(k), list: (p: string, c: string | null, l: number) => base.list(p, c, l),
    set: (k: string, v: unknown, o?: SetOptions) => { sets.push({ key: k, options: o }); return base.set(k, v, o); } });
  const cfg = { current: (over.config === 'none' ? undefined : over.config === undefined ? OWNER_CONFIG : over.config) as ImportConfig | undefined };
  const store = createKvImportedSourceStore(kv, () => dw.clock.t);
  const wiring = { store, config: () => cfg.current };
  const source = { current: true };
  const attach = () => { if (source.current) (dw.port as any).source = { tenantId: C9_TENANT, snapshots: store, snapshotPolicy: C9_POLICY }; };
  attach();
  const call = (who = 1, o: { wired?: boolean; admin?: boolean; flag?: boolean } = {}) => { const c = dw.call(who); c.deps = { ...c.deps, kv, ...(o.wired === false ? {} : { opsDeployImport: wiring }) }; if (o.admin === false) c.authz = { adminCheck: 'NOT_ADMIN', entitlement: 'LICENSED' }; if (o.flag === false) c.deps.flagEnv = () => ({}); return c; };
  const invoke = async (key: string, payload: Record<string, unknown>, who = 1, o: { wired?: boolean; admin?: boolean; flag?: boolean } = {}): Promise<any> => { dw.clock.t += 1000; return (opsDeployImportModule.resolvers as any)[key]({ payload }, call(who, o)); };
  const imp = (doc: unknown, who = 1) => invoke('ft_opsDeployImport_v1', { document: typeof doc === 'string' ? doc : textOf(doc) }, who);
  const isrc = () => [...base.data.keys()].filter((k) => k.startsWith('ft:gov:v1:isrc:') && !k.includes(':q:'));   // records and tombstones; quota slots are counted separately
  const slots = () => [...base.data.keys()].filter((k) => k.startsWith('ft:gov:v1:isrc:') && k.includes(':q:'));
  return { dw, kv, base, sets, store, cfg, wiring, call, invoke, imp, isrc, slots, attach };
}
export type ImportWorld = ReturnType<typeof importWorld>;
