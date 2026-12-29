/**
 * S1b D1/D2 (offline, synthetic): the executor wrapper that captures the principal that ACTUALLY executed each read (transportPrincipalRecorder around the real admin port factory),
 * and the attestation key lifecycle on the existing installation-isolated keyed provider. Everything is disposable and in memory. Production supplies no `attest` dependency, no provider
 * and no recorder (pinned in attestationV2.test.ts), so every production manifest stays version 1 and nothing is established.
 */
import { describe, it, expect } from 'vitest';
import { createWorld, customSpec } from '../support/scale/index.mts';
import { kvOf } from '../__mocks__/publication-harness';
import { CollectionExecutor } from '../../src/infra/enterprise/collectionExecutor';
import { createKeyedRefProvider, type KeyedRefProvider } from '../../src/infra/enterprise/keyedRefProvider';
import { forgeSecretPort } from '../../src/infra/enterprise/installSecret';
import { prepareAttestationProvider, loadExistingAttestationProvider } from '../../src/infra/enterprise/attestationKeyProvider';
import { createTransportRecorder, recordingApi } from '../../src/infra/enterprise/transportPrincipalRecorder';
import { forgeAdminGrantsPort } from '../../src/infra/enterprise/collectionForgeAdmin';
import { initialCheckpoint, type Checkpoint } from '../../src/domain/enterprise/collection/checkpoint';
import { verifyAttestationV2, type AttestationKeyProvider } from '../../src/domain/enterprise/collection/attestationV2';
import { deriveDatasetId } from '../../src/domain/enterprise/shardedEvidence';
import { manifestKey } from '../../src/domain/enterprise/storageKeys';

const rnd = { bytes: (n: number) => Uint8Array.from({ length: n }, () => Math.floor(Math.random() * 256)) };
const PLAN_HASH = 'a'.repeat(64);
const RAW_INSTALL_A = 'ari:cloud:jira::site/SYN-INSTALL-AAAA', RAW_INSTALL_B = 'ari:cloud:jira::site/SYN-INSTALL-BBBB';
const safeInst = (s: string) => s.replace(/[^A-Za-z0-9._:-]/g, '-');
const SCHEMES = { permissionSchemes: [{ id: 1, name: 'Default', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }] }] };
const resp = (body: unknown) => ({ ok: true, status: 200, headers: new Map(), json: async () => body, text: async () => JSON.stringify(body) });

function rig(o: { installation?: string; world?: ReturnType<typeof createWorld> } = {}) {
  const world = o.world ?? createWorld({ tenant: customSpec('small', { name: 'att', users: 4, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }), autoDrive: true, jira: { burst: false } });
  const kv = kvOf(world); const port = forgeSecretPort((world.kvs as any).kvs);
  const providerFor = (inst: string): KeyedRefProvider => createKeyedRefProvider(port, rnd, safeInst(inst));
  const stats = { requests: 0, pointsCharged: 0, burst429: 0, quota429: 0, retries: 0 };
  const governor: any = { stats, execute: async (r: { call: () => Promise<any> }) => { const x = await r.call(); stats.requests++; return { kind: 'OK', status: 200, body: await x.json(), points: 1 }; } };
  const calls = { user: 0, app: 0 };
  const fakeApi = { asUser: () => ({ requestJira: async () => { calls.user++; return resp(SCHEMES); } }), asApp: () => ({ requestJira: async () => { calls.app++; return resp(SCHEMES); } }) };
  const job = (jobId: string) => ({ jobId, contextKind: 'ADMIN_INITIATED', collectionKind: 'FULL', plan: { datasets: ['permissionSchemes'], notAttempted: [] } }) as any;
  const first = (jobId: string): Checkpoint => { const r = initialCheckpoint(jobId, PLAN_HASH, { collect: ['permissionSchemes'], notAttempted: [] }); if (!r.ok) throw new Error('cp'); return r.value; };
  const exec = (extra: Record<string, unknown>) => new CollectionExecutor({ kv, store: {} as any, clock: { nowMs: () => world.clock.now() } as any, chain: {} as any, jira: {} as any, ...extra } as any);
  const run = async (e: CollectionExecutor, jobId: string) => { await e.runBatch({ job: job(jobId), checkpoint: first(jobId), holder: {} as any, budget: { softExceeded: () => false } as any, governor }); return (await kv.get(manifestKey(deriveDatasetId(jobId, 'permissionSchemes')))) as any; };
  const nowMs = () => world.clock.now();
  return { world, kv, port, providerFor, fakeApi, calls, exec, run, nowMs };
}
const GATE_OK = () => ({ verified: true, invocationDigest: 'd'.repeat(64) });
const verify = (m: any, provider: AttestationKeyProvider | null, nowMs: number) => verifyAttestationV2(m, { provider, nowMs, maxAgeMs: 3_600_000, required: ['permissionSchemes'] });

describe('executor wrapper: the principal that EXECUTED is attested, never the planned one', () => {
  it('production default (no attest dependency): version 1 manifest, no attestation', async () => {
    const r = rig(); const m = await r.run(r.exec({ adminGrants: forgeAdminGrantsPort(r.fakeApi) }), 'job-att-aaaa0001');
    expect(m.schemaVersion).toBe(1); expect('attestation' in m).toBe(false); expect(r.calls).toEqual({ user: 1, app: 0 });
  });
  it('enabled + synthetic provider + trusted gate + a read observed as the user: version 2 USER attestation that verifies', async () => {
    const r = rig(); const rec = createTransportRecorder(); const p = await prepareAttestationProvider(r.providerFor(RAW_INSTALL_A));
    const e = r.exec({ adminGrants: forgeAdminGrantsPort(recordingApi(r.fakeApi, rec)), attestation: { enabled: true, recorder: rec, provider: p, gate: GATE_OK } });
    const m = await r.run(e, 'job-att-aaaa0002');
    expect(m.schemaVersion).toBe(2); expect(m.attestation).toMatchObject({ v: 2, principal: 'USER', fallback: false, read: { outcome: 'COMPLETE', totalKnown: true }, gate: { verified: true } });
    const loaded = await loadExistingAttestationProvider(r.providerFor(RAW_INSTALL_A));
    expect(verify(m, loaded, r.nowMs())).toEqual({ established: true, reasons: [] });
  });
  it('a read that actually ran as the APP (planner said asUser) is attested APP with fallback and is NEVER established', async () => {
    const r = rig(); const rec = createTransportRecorder(); const p = await prepareAttestationProvider(r.providerFor(RAW_INSTALL_A));
    const rec_ = recordingApi(r.fakeApi, rec) as any;
    const grants = { ...forgeAdminGrantsPort(r.fakeApi), permissionSchemes: () => rec_.asApp().requestJira('x') };   // a port bug / silent downgrade: the transport that ran is the app
    const m = await r.run(r.exec({ adminGrants: grants, attestation: { enabled: true, recorder: rec, provider: p, gate: GATE_OK } }), 'job-att-aaaa0003');
    expect(m.attestation).toMatchObject({ principal: 'APP', fallback: true });
    const v = verify(m, await loadExistingAttestationProvider(r.providerFor(RAW_INSTALL_A)), r.nowMs());
    expect(v.established).toBe(false); expect(v.reasons).toContain('PRINCIPAL_FALLBACK');
  });
  it('no trusted gate result, an unverified gate, a disabled flag, no provider, a mixed-principal span or an unobserved (resumed) span: never an established attestation', async () => {
    const r = rig(); const loadedFor = () => loadExistingAttestationProvider(r.providerFor(RAW_INSTALL_A));
    const base = async (id: string, mk: (rec: ReturnType<typeof createTransportRecorder>, p: any) => any, grants?: (rec: any) => any) => {
      const rec = createTransportRecorder(); const p = await prepareAttestationProvider(r.providerFor(RAW_INSTALL_A));
      const adminGrants = grants ? grants(recordingApi(r.fakeApi, rec)) : forgeAdminGrantsPort(recordingApi(r.fakeApi, rec));
      return r.run(r.exec({ adminGrants, attestation: mk(rec, p) }), id);
    };
    const noGate = await base('job-att-bbbb0001', (rec, p) => ({ enabled: true, recorder: rec, provider: p, gate: () => null }));
    expect(noGate.schemaVersion).toBe(1);
    const unverified = await base('job-att-bbbb0002', (rec, p) => ({ enabled: true, recorder: rec, provider: p, gate: () => ({ verified: false, invocationDigest: 'd'.repeat(64) }) }));
    expect(verify(unverified, await loadedFor(), r.nowMs()).reasons).toContain('GATE_NOT_VERIFIED');
    expect((await base('job-att-bbbb0003', (rec, p) => ({ enabled: false, recorder: rec, provider: p, gate: GATE_OK }))).schemaVersion).toBe(1);
    expect((await base('job-att-bbbb0004', (rec) => ({ enabled: true, recorder: rec, provider: null, gate: GATE_OK }))).schemaVersion).toBe(1);
    const mixed = await base('job-att-bbbb0005', (rec, p) => ({ enabled: true, recorder: rec, provider: p, gate: GATE_OK }), (api: any) => ({ ...forgeAdminGrantsPort(api), permissionSchemes: async () => { await api.asApp().requestJira('x'); return api.asUser().requestJira('y'); } }));
    expect(mixed.schemaVersion).toBe(1);
    const resumed = await base('job-att-bbbb0006', (rec, p) => ({ enabled: true, recorder: { ...rec, begin: () => undefined }, provider: p, gate: GATE_OK }));
    expect(resumed.schemaVersion).toBe(1);
  });
});

describe('D2 synthetic provider lifecycle (existing keyed-reference infrastructure, two purpose-separated subkeys)', () => {
  const sealed = async (r: ReturnType<typeof rig>, inst: string, jobId: string) => {
    const rec = createTransportRecorder(); const p = await prepareAttestationProvider(r.providerFor(inst));
    return r.run(r.exec({ adminGrants: forgeAdminGrantsPort(recordingApi(r.fakeApi, rec)), attestation: { enabled: true, recorder: rec, provider: p, gate: GATE_OK } }), jobId);
  };
  it('binding: a keyed digest (not the raw installation id), stable, and purpose-separated from other keyed references and from the seal key', async () => {
    const r = rig(); const ref = r.providerFor(RAW_INSTALL_A); const p = await prepareAttestationProvider(ref);
    const b = p.installationBinding() as string; expect(b).toMatch(/^[0-9a-f]{64}$/); expect(b).not.toContain('SYN-INSTALL'); expect(p.installationBinding()).toBe(b);
    expect(ref.keyed('issue-ref').hmacSha256Hex('ft-attest-installation:v1')).not.toBe(b); expect(p.mac('ft-attest-installation:v1')).not.toBe(b);
    expect(p.keyId).toMatch(/^g1\.[0-9a-f]{12}$/);
  });
  it('concurrent initialisation creates exactly ONE key and every racer agrees on it', async () => {
    const r = rig(); const ps = await Promise.all(Array.from({ length: 8 }, () => prepareAttestationProvider(r.providerFor(RAW_INSTALL_A))));
    expect(new Set(ps.map((p) => p.keyId)).size).toBe(1); expect(new Set(ps.map((p) => p.installationBinding())).size).toBe(1);
    expect(((r.world.kvs as any).rawSecretKeys('') as string[]).filter((k) => k.includes('refsec'))).toHaveLength(1);
  });
  it('seal verifies; a tampered manifest, the wrong key, another installation and the same secret under another installation id are all refused', async () => {
    const r = rig(); const m = await sealed(r, RAW_INSTALL_A, 'job-att-cccc0001'); const A = await loadExistingAttestationProvider(r.providerFor(RAW_INSTALL_A));
    expect(verify(m, A, r.nowMs()).established).toBe(true);
    expect(verify({ ...m, datasetHash: 'f'.repeat(64) }, A, r.nowMs()).established).toBe(false);   // the seal binds the dataset hash, job, kind, context and coverage state
    expect(verify({ ...m, jobId: 'job-att-zzzz9999' }, A, r.nowMs()).established).toBe(false);
    const other = rig(); await prepareAttestationProvider(other.providerFor(RAW_INSTALL_A));   // same installation id, DIFFERENT secret
    const wrongKey = verify(m, await loadExistingAttestationProvider(other.providerFor(RAW_INSTALL_A)), r.nowMs()); expect(wrongKey.established).toBe(false); expect(wrongKey.reasons).toContain('SEAL_MISMATCH');
    const bProv = await prepareAttestationProvider(r.providerFor(RAW_INSTALL_B));            // other installation sharing nothing but the store: its own key
    const cross = verify(m, bProv, r.nowMs()); expect(cross.established).toBe(false); expect(cross.reasons).toEqual(expect.arrayContaining(['INSTALLATION_MISMATCH', 'SEAL_MISMATCH']));
    // identical master, different installation id (HKDF salt): the binding and seal differ
    const copy = rig(); const masterRef = r.providerFor(RAW_INSTALL_A); await masterRef.prepareExisting();
    const sec = ((r.world.kvs as any).rawSecretKeys('') as string[]).find((k) => k.includes('refsec:1')) as string; await (copy.port as any).createOnly(sec.replace(/^.*(ft:gov)/, '$1'), await (r.port as any).get(sec.replace(/^.*(ft:gov)/, '$1')));
    const swapped = await loadExistingAttestationProvider(copy.providerFor(RAW_INSTALL_B)); if (swapped) { const v = verify(m, swapped, r.nowMs()); expect(v.established).toBe(false); expect(v.reasons).toContain('INSTALLATION_MISMATCH'); }
  });
  it('missing key: nothing is established and verification never creates a key', async () => {
    const r = rig(); const m = await sealed(r, RAW_INSTALL_A, 'job-att-cccc0002');
    const empty = rig(); const ref = empty.providerFor(RAW_INSTALL_A);
    expect(await loadExistingAttestationProvider(ref)).toBeNull();
    expect(verify(m, null, r.nowMs())).toMatchObject({ established: false, reasons: expect.arrayContaining(['NO_KEY_PROVIDER']) });
    expect(((empty.world.kvs as any).rawSecretKeys('') as string[]).filter((k) => k.includes('refsec'))).toHaveLength(0);
  });
  it('rotation destroys the old key: old seals stop verifying (KEY_ID_MISMATCH, no silent substitution), new seals verify; integrity of old data is unaffected', async () => {
    const r = rig(); const old = await sealed(r, RAW_INSTALL_A, 'job-att-cccc0003'); const ref = r.providerFor(RAW_INSTALL_A); await ref.prepare(); await ref.rotate();
    const P2 = await loadExistingAttestationProvider(r.providerFor(RAW_INSTALL_A)) as any; expect(P2.generation).toBe(2);
    const v = verify(old, P2, r.nowMs()); expect(v.established).toBe(false); expect(v.reasons).toContain('KEY_ID_MISMATCH');
    const fresh = await sealed(r, RAW_INSTALL_A, 'job-att-cccc0004'); expect(verify(fresh, P2, r.nowMs()).established).toBe(true);
  });
  it('revocation / deletion: after erase nothing verifies, and a re-created key is a DIFFERENT key (no silent replacement)', async () => {
    const r = rig(); const m = await sealed(r, RAW_INSTALL_A, 'job-att-cccc0005'); const oldKid = m.attestation.bind.keyId;
    const ref = r.providerFor(RAW_INSTALL_A); await ref.prepare(); await ref.erase();
    expect(await loadExistingAttestationProvider(r.providerFor(RAW_INSTALL_A))).toBeNull();
    const again = await prepareAttestationProvider(r.providerFor(RAW_INSTALL_A)); expect(again.keyId).not.toBe(oldKid);
    const v = verify(m, again, r.nowMs()); expect(v.established).toBe(false); expect(v.reasons).toContain('SEAL_MISMATCH');
  });
  it('privacy and cost: the manifest carries no raw installation id, key material or account id; version 2 adds a bounded number of bytes', async () => {
    const r = rig(); const m = await sealed(r, RAW_INSTALL_A, 'job-att-cccc0006'); const text = JSON.stringify(m);
    expect(text).not.toContain('SYN-INSTALL'); expect(text).not.toMatch(/SYN_|accountId/);
    const secrets = ((r.world.kvs as any).rawSecretKeys('') as string[]).map((k) => String((r.world.kvs as any).rawGet?.(k) ?? ''));
    for (const s of secrets.filter((x) => /^[0-9a-f]{64}$/.test(x))) expect(text).not.toContain(s);
    const pr = rig(); const plain = await pr.run(pr.exec({ adminGrants: forgeAdminGrantsPort(pr.fakeApi) }), 'job-att-cccc0007');
    expect(text.length - JSON.stringify(plain).length).toBeLessThan(700);
  });
});
