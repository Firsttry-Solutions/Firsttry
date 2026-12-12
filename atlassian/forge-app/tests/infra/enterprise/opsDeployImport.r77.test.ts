/**
 * OPS-DEPLOY snapshot IMPORT (R77): the three administrator keys that let the deployment journey receive another site's signed snapshot, through the REAL resolver handlers, the REAL imported-source store and the REAL
 * deployment journey over a SYNTHETIC target site. Proves: default-deny; size, schema and hostile-input refusals; tampered, unsigned, untrusted, cross-environment, cross-tenant, too-old, replay and revoked imports are
 * refused and store NOTHING; provenance is shown; imports expire and can be revoked; an import is never the installation's own snapshot and is never restorable by this installation's own restore engine; the deployment
 * journey runs from an import end to end; no production path wires any of it. Signing seeds are synthetic test seeds; no production key or trust source is shipped or activated.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { opsDeployImportModule, OPS_DEPLOY_IMPORT_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsDeployImport';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { MANDATORY_AUDIT_KEYS as AUDITED_KEYS } from '../../../src/domain/enterprise/auditedKeys';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { IMPORT_MAX_OBJECTS, IMPORT_MAX_STORED, IMPORT_MAX_TEXT_CHARS, IMPORT_SCHEMA, importConfigured, parseImportText, verifyImport } from '../../../src/domain/enterprise/writes/importedSource';
import { loadAndVerifySnapshot, verifySnapshotProvenance } from '../../../src/domain/enterprise/writes/snapshotProvenance';
import { createKvConfigSnapshotStore } from '../../../src/infra/enterprise/configSnapshotStore';
import { KEY_FAMILIES, familyForKey } from '../../../src/domain/enterprise/storageKeys';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { C9_OTHER_SEED, C9_POLICY, C9_SEED, C9_TENANT, buildC9Parts } from '../../support/r77/governedFixtures.mts';
import { GRANT_MAPPING, TARGET_TENANT } from '../../support/r77/deployWorld.mts';
import { OWNER_CONFIG, docOf, importWorld, textOf } from '../../support/r77/importWorld.mts';

const ISRC = KEY_FAMILIES.IMPORTED_SOURCE.prefix; const SRC16 = scopeDigestOf(C9_TENANT).slice(0, 16);
const refused = async (w: ReturnType<typeof importWorld>, doc: unknown, code: string) => { const r = await w.imp(doc); expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: false, code }); expect(w.isrc(), 'a refused import stores nothing').toEqual([]); return r; };

describe('default-deny: with no owner configuration every import is REFUSED and nothing is stored', () => {
  it('no source tenant and trust policy configured; a policy without a trusted fingerprint; an invalid policy', async () => {
    const parts = buildC9Parts();
    for (const config of ['none', { sourceTenantId: C9_TENANT, policy: { ...C9_POLICY, trustedFingerprints: [] } }, { sourceTenantId: C9_TENANT, policy: { nonsense: true } as never }, { sourceTenantId: 'x', policy: C9_POLICY }] as const) {
      const w = importWorld({ config }); await refused(w, docOf(parts), 'IMPORT_NOT_CONFIGURED'); expect(importConfigured(w.cfg.current)).toBe(false);
    }
    const w = importWorld({ config: 'none' }); const l = await w.invoke('ft_opsDeployImports_v1', {}); expect(l.data).toMatchObject({ configured: false, imports: [] }); expect(l.data.note).toMatch(/every import is refused/);
  });
  it('not wired (the production shell): every key answers ENTERPRISE_ADAPTER_NOT_WIRED; flag off: the import answers WRITE_DISABLED but list and revoke still work; a non-administrator is refused', async () => {
    const w = importWorld(); for (const k of Object.keys(opsDeployImportModule.resolvers)) expect(await w.invoke(k, {}, 1, { wired: false })).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' });
    expect(await w.invoke('ft_opsDeployImport_v1', { document: textOf(docOf(buildC9Parts())) }, 1, { flag: false })).toMatchObject({ ok: false, code: 'WRITE_DISABLED' }); expect(w.isrc()).toEqual([]);
    expect((await w.invoke('ft_opsDeployImports_v1', {}, 1, { flag: false })).ok).toBe(true);
    for (const k of Object.keys(opsDeployImportModule.resolvers)) expect(await w.invoke(k, {}, 1, { admin: false })).toMatchObject({ ok: false, code: 'ADMIN_REQUIRED' });
    expect(await w.invoke('ft_opsDeployImport_v1', { document: '{}', extra: 1 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID', reasons: ['REQUEST_UNKNOWN_FIELD'] });
  });
});

describe('a valid, signed, trusted import is stored with its provenance', () => {
  it('imports, shows source tenant ref hash, signature format v2 (generation authenticated), signer, standing, times and expiry; every key is in the IMPORTED_SOURCE family, create-only, 90-day TTL', async () => {
    const w = importWorld(); const r = await w.imp(docOf(buildC9Parts())); expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.data.imported.provenance).toMatchObject({ sourceTenantRef: SRC16, signatureFormat: 'V2_GENERATION_AUTHENTICATED', generationAuthenticated: true, environment: 'staging', snapshotId: w.dw.snap.snapshotId, digest: w.dw.snap.snapshotDigest });
    expect(r.data.imported.provenance.signerKeyId).toMatch(/\S/); expect(r.data.imported).toMatchObject({ state: 'ACTIVE', objectCount: 3 }); expect(JSON.stringify(r.data)).not.toContain(C9_TENANT);   // the source tenant id itself is never shown
    expect(Date.parse(r.data.imported.expiresAtUtc)).toBeGreaterThan(w.dw.clock.t); expect(Date.parse(r.data.imported.expiresAtUtc) - w.dw.clock.t).toBeLessThanOrEqual(7 * 86_400_000);
    expect(w.isrc()).toHaveLength(1); for (const k of w.isrc()) { expect(familyForKey(k)).toBe('IMPORTED_SOURCE'); expect(k).not.toContain('/'); }
    expect(w.sets).toHaveLength(2); for (const x of w.sets) expect(x.options).toEqual({ ttl: { unit: 'DAYS', value: 90 }, failIfExists: true }); expect(w.slots()).toHaveLength(1);
    const l = await w.invoke('ft_opsDeployImports_v1', {}); expect(l.data).toMatchObject({ configured: true, sourceTenantRef: SRC16 }); expect(l.data.imports).toHaveLength(1); expect(l.data.imports[0].provenance.sourceTenantRef).toBe(SRC16); expect(JSON.stringify(l.data)).not.toMatch(/restored-group|descriptor/);   // listing: provenance only
    expect(l.data.copy.provenance).toMatch(/cannot be restored here|authorises nothing/);
  });
});

describe('hostile and tampered imports are refused and store nothing', () => {
  const p = () => buildC9Parts();
  it('TAMPERED: a changed descriptor, a changed header field, a swapped per-object digest, a forged signature value', async () => {
    const w = importWorld(); const a = docOf(p()) as any; a.objects[1].descriptor = { ...a.objects[1].descriptor, permission: 'ADMINISTER' }; await refused(w, a, 'SNAPSHOT_PAYLOAD_DIGEST_MISMATCH');
    const b = docOf(p()) as any; b.header.collectedAtUtc = '2026-12-10T09:00:00Z'; await refused(w, b, 'SNAPSHOT_DIGEST_MISMATCH');
    const c = docOf(p()) as any; c.header.datasets[0].objects[0].descriptorDigest = 'f'.repeat(64); await refused(w, c, 'SNAPSHOT_DIGEST_MISMATCH');
    const d = docOf(p()) as any; d.header.signature.value = d.header.signature.value.replace(/^./, (x: string) => (x === 'a' ? 'b' : 'a')); expect((await w.imp(d)).ok).toBe(false); expect(w.isrc()).toEqual([]);
  });
  it('UNSIGNED, UNTRUSTED signer, CROSS-ENVIRONMENT (a production snapshot against the staging policy), CROSS-TENANT (a header of a site that is not the configured source), too old, from the future', async () => {
    const w = importWorld();
    await refused(w, docOf(buildC9Parts({ sign: null })), 'SNAPSHOT_SIGNATURE_REQUIRED'); await refused(w, docOf(buildC9Parts({ sign: { seedHex: C9_OTHER_SEED, generation: 1 } })), 'SNAPSHOT_SIGNER_UNTRUSTED');
    await refused(w, docOf(buildC9Parts({ environment: 'production' })), 'SNAPSHOT_ENVIRONMENT_MISMATCH'); await refused(w, docOf(buildC9Parts({ tenantId: 'tenant-Z' })), 'SNAPSHOT_CROSS_TENANT');
    await refused(w, docOf(buildC9Parts({ collectedAtUtc: '2026-12-11T10:00:00Z' })), 'SNAPSHOT_FROM_FUTURE');
    w.dw.clock.t += 3 * 86_400_000; await refused(w, docOf(buildC9Parts()), 'SNAPSHOT_TOO_OLD'); w.dw.clock.t += 6 * 86_400_000; await refused(w, docOf(buildC9Parts()), 'SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY');
  });
  it('INCOMPLETE or PADDED object set: a missing descriptor, an extra descriptor, a descriptor for an unsealed ref, a duplicate ref; a header with no descriptors is not an import', async () => {
    const w = importWorld(); const miss = docOf(p()) as any; miss.objects.pop(); await refused(w, miss, 'IMPORT_OBJECTS_MISSING');
    const extra = docOf(p()) as any; extra.objects.push({ ref: 'EXTRA', descriptor: { a: 1 } }); await refused(w, extra, 'IMPORT_OBJECTS_EXTRA');
    const swap = docOf(p()) as any; swap.objects[0].ref = 'NOT_SEALED'; await refused(w, swap, 'IMPORT_OBJECT_NOT_SEALED');
    const dup = docOf(p()) as any; dup.objects[1] = { ...dup.objects[0] }; await refused(w, dup, 'IMPORT_MALFORMED'); await refused(w, docOf(p(), { objects: [] }), 'IMPORT_OBJECTS_MISSING');
  });
  it('SIZE: a text over the bound is refused BEFORE it is parsed; more objects than the bound; an oversized single descriptor is refused by the same bound', async () => {
    const w = importWorld(); await refused(w, 'x'.repeat(IMPORT_MAX_TEXT_CHARS + 1), 'IMPORT_TOO_LARGE'); expect(parseImportText('{'.repeat(IMPORT_MAX_TEXT_CHARS + 1))).toMatchObject({ ok: false, code: 'IMPORT_TOO_LARGE' });
    const many = docOf(p()) as any; many.objects = Array.from({ length: IMPORT_MAX_OBJECTS + 1 }, (_x, k) => ({ ref: `R${k}`, descriptor: {} })); await refused(w, many, 'IMPORT_TOO_LARGE');
    const big = docOf(p()) as any; big.objects[0].descriptor = { pad: 'y'.repeat(IMPORT_MAX_TEXT_CHARS) }; await refused(w, big, 'IMPORT_TOO_LARGE');
  });
  it('HOSTILE JSON and structure: not JSON, null, an array, a number, a missing or unknown field, a wrong schema, __proto__ and constructor keys, nested depth, wrong types; never an exception', async () => {
    const w = importWorld(); for (const t of ['', '   ', '{', 'null', '[]', '42', '"s"', 'true', '{"schema":1}', '\u0000', '{"a":NaN}']) { const r = await w.imp(t); expect(r.ok, t).toBe(false); expect(typeof r.code).toBe('string'); }
    expect(await w.imp(7 as never)).toMatchObject({ ok: false }); expect(await w.invoke('ft_opsDeployImport_v1', {})).toMatchObject({ ok: false, code: 'IMPORT_DOCUMENT_REQUIRED' });
    await refused(w, docOf(p(), { schema: 'ft.importedSource@2' }), 'IMPORT_MALFORMED'); await refused(w, docOf(p(), { extra: 1 }), 'IMPORT_MALFORMED'); const nh = docOf(p()) as any; delete nh.header; await refused(w, nh, 'IMPORT_MALFORMED');
    await refused(w, textOf(docOf(p())).replace('"objects":', '"__proto__":{"x":1},"objects":'), 'IMPORT_MALFORMED'); await refused(w, textOf(docOf(p())).replace('"descriptor":{', '"descriptor":{"constructor":{"x":1},'), 'IMPORT_MALFORMED');
    const wrongType = docOf(p()) as any; wrongType.objects[0] = 'x'; await refused(w, wrongType, 'IMPORT_MALFORMED'); const extraKey = docOf(p()) as any; extraKey.objects[0].note = 'x'; await refused(w, extraKey, 'IMPORT_MALFORMED');
    const ref = docOf(p()) as any; ref.objects[0].ref = 'has space'; await refused(w, ref, 'IMPORT_MALFORMED'); let deep: any = {}; const root = deep; for (let k = 0; k < 60; k++) { deep.n = {}; deep = deep.n; } const dd = docOf(p()) as any; dd.objects[0].descriptor = root; expect((await w.imp(dd)).ok).toBe(false); expect(w.isrc()).toEqual([]);
    expect(verifyImport({ doc: docOf(p()), config: OWNER_CONFIG, nowMs: NaN })).toMatchObject({ ok: false });
  });
  it('PERSON DATA: an account id or e-mail address in a descriptor, or a person-named key, is refused', async () => {
    const w = importWorld(); const mail = buildC9Parts(); (mail.payloads.get([...mail.payloads.keys()][1]) as any).descriptor.contact = 'someone@example.com'; const r = await w.imp(docOf(mail)); expect(r).toMatchObject({ ok: false, code: 'SNAPSHOT_CONTAINS_PERSON_DATA' }); expect(w.isrc()).toEqual([]);
    const k = docOf(p()) as any; k.objects[0].descriptor = { accountId: 'x' }; expect((await w.imp(k)).ok).toBe(false); expect(w.isrc()).toEqual([]);
  });
  it('REPLAY: the same snapshot id is never overwritten; a different valid snapshot imports; the quota bounds the number of stored imports', async () => {
    const w = importWorld(); expect((await w.imp(docOf(p()))).ok).toBe(true); const before = JSON.stringify([...w.base.data]); expect(await w.imp(docOf(p()))).toMatchObject({ ok: false, code: 'IMPORT_REPLAY' }); expect(JSON.stringify([...w.base.data])).toBe(before);
    const other = buildC9Parts({ snapshotId: 'snap_00000000000000aa' }); expect((await w.imp(docOf(other))).ok).toBe(true); expect(w.isrc()).toHaveLength(2);
    for (let n = 0; n < IMPORT_MAX_STORED - 2; n++) expect((await w.imp(docOf(buildC9Parts({ snapshotId: `snap_${(n + 1).toString(16).padStart(16, '0')}` })))).ok).toBe(true);
    expect(await w.imp(docOf(buildC9Parts({ snapshotId: 'snap_00000000000000bb' })))).toMatchObject({ ok: false, code: 'IMPORT_QUOTA_REACHED' }); expect(w.isrc()).toHaveLength(IMPORT_MAX_STORED);
  });
  it('a store that fails answers a typed refusal and never reports an import', async () => {
    const w = importWorld(); (w.kv as any).set = async () => { throw new Error('boom'); }; expect(await w.imp(docOf(p()))).toMatchObject({ ok: false, code: 'IMPORT_STORE_UNAVAILABLE' });
    const w2 = importWorld(); (w2.kv as any).list = async () => { throw new Error('boom'); }; expect(await w2.invoke('ft_opsDeployImports_v1', {})).toMatchObject({ ok: false, code: 'IMPORT_STORE_UNAVAILABLE' });
  });
});

describe('expiry and revocation', () => {
  it('an import expires with the source snapshot maximum age: afterwards it is listed EXPIRED and the source view answers NOT_FOUND', async () => {
    const w = importWorld(); const parts = buildC9Parts(); const r = await w.imp(docOf(parts)); expect(r.ok).toBe(true); const id = parts.record.snapshotId;
    expect((await w.store.get(scopeDigestOf(C9_TENANT), id)).status).toBe('OK'); w.dw.clock.t = Date.parse(r.data.imported.expiresAtUtc) + 1;
    expect((await w.store.get(scopeDigestOf(C9_TENANT), id)).status).toBe('NOT_FOUND'); expect((await w.store.getPayload(scopeDigestOf(C9_TENANT), id, [...parts.payloads.keys()][0])).status).toBe('NOT_FOUND');
    expect((await w.invoke('ft_opsDeployImports_v1', {})).data.imports[0].state).toBe('EXPIRED');
  });
  it('revocation deletes the import, leaves a tombstone that blocks a replay, and the source view answers NOT_FOUND; it needs no configuration to clean up (by source reference); a bad id or an unknown import is refused', async () => {
    const w = importWorld(); const parts = buildC9Parts(); await w.imp(docOf(parts)); const id = parts.record.snapshotId;
    expect(await w.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: 'nope' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); expect(await w.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: 'snap_00000000000000cc' })).toMatchObject({ ok: false, code: 'IMPORT_NOT_FOUND' });
    expect(await w.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: id })).toMatchObject({ ok: true, data: { revoked: id } }); expect(w.isrc().some((k) => k.includes(':x:'))).toBe(true); expect(w.isrc().filter((k) => !k.includes(':x:'))).toEqual([]);
    expect((await w.store.get(scopeDigestOf(C9_TENANT), id)).status).toBe('NOT_FOUND'); expect((await w.invoke('ft_opsDeployImports_v1', {})).data.imports).toEqual([]);
    expect(await w.imp(docOf(parts))).toMatchObject({ ok: false, code: 'IMPORT_REVOKED' }); expect((await w.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: id })).ok).toBe(true);   // idempotent
    const w2 = importWorld(); await w2.imp(docOf(parts)); w2.cfg.current = undefined; expect(await w2.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: id })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await w2.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: id, sourceTenantRef: SRC16 })).toMatchObject({ ok: true }); expect(await w2.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: id, sourceTenantRef: 'XYZ' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  });
  it('a stored value that is not an import (a foreign or corrupted record under the key) is never read as one', async () => {
    const w = importWorld(); const parts = buildC9Parts(); const id = parts.record.snapshotId; w.base.data.set(`${ISRC}${SRC16}:${id}`, { schema: 'something-else' }); expect((await w.store.get(scopeDigestOf(C9_TENANT), id)).status).toBe('ERROR');
    const l = await w.invoke('ft_opsDeployImports_v1', {}); expect(l.data.invalid).toBe(1); expect(l.data.imports).toEqual([]);
  });
});

describe('an import is NOT the installation\'s own snapshot and is never restorable by this installation', () => {
  it('this installation\'s own restore verification (target tenant) refuses the imported header with SNAPSHOT_CROSS_TENANT, and its own store (target scope) finds no such snapshot; the imported store answers nothing for the target scope', async () => {
    const w = importWorld(); const parts = buildC9Parts(); await w.imp(docOf(parts)); const id = parts.record.snapshotId; const nowMs = w.dw.clock.t;
    expect(verifySnapshotProvenance({ record: parts.record, tenantId: TARGET_TENANT, snapshotId: id, snapshotDigest: parts.record.digest, nowMs, policy: C9_POLICY, requirements: [] })).toMatchObject({ ok: false, code: 'SNAPSHOT_CROSS_TENANT' });
    expect(await loadAndVerifySnapshot(w.store, { tenantId: TARGET_TENANT, snapshotId: id, snapshotDigest: parts.record.digest, nowMs, policy: C9_POLICY, requirements: [] })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    expect((await w.store.get(scopeDigestOf(TARGET_TENANT), id)).status).toBe('NOT_FOUND');
    const own = createKvConfigSnapshotStore(w.kv, true, () => nowMs); expect((await own.get(scopeDigestOf(TARGET_TENANT), id)).status).toBe('NOT_FOUND'); expect((await own.get(scopeDigestOf(C9_TENANT), id)).status).toBe('NOT_FOUND');
    expect((await own.list(scopeDigestOf(TARGET_TENANT))).entries).toEqual([]); expect((await own.list(scopeDigestOf(C9_TENANT))).entries).toEqual([]);
  });
  it('the two families share no key: an own snapshot key never reads as an import, an import key never reads as an own snapshot', () => {
    expect(KEY_FAMILIES.IMPORTED_SOURCE.prefix).not.toBe(KEY_FAMILIES.CONFIG_SNAPSHOT.prefix); expect(KEY_FAMILIES.IMPORTED_SOURCE.prefix.startsWith(KEY_FAMILIES.CONFIG_SNAPSHOT.prefix)).toBe(false); expect(KEY_FAMILIES.CONFIG_SNAPSHOT.prefix.startsWith(KEY_FAMILIES.IMPORTED_SOURCE.prefix)).toBe(false);
    expect(familyForKey(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${SRC16}:snap_00000000000000aa:h`)).toBe('CONFIG_SNAPSHOT'); expect(familyForKey(`${ISRC}${SRC16}:snap_00000000000000aa`)).toBe('IMPORTED_SOURCE');
  });
});

describe('the deployment journey runs from an import, end to end, and only from an active one', () => {
  it('before an import every proposal is refused; after it the journey proposes, a DIFFERENT administrator approves, the confirmed run adds ONE grant to the TARGET, verification reads it back; source tenant never written', async () => {
    const w = importWorld(); const d = w.dw; const grantOn = () => d.jira.hasGrant('20000', 'BROWSE_PROJECTS', 'group', 'prod-group');
    const pre = await d.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: d.snap.snapshotId, snapshotDigest: d.snap.snapshotDigest, acknowledgeEffects: await d.ack() }); expect(pre.ok).toBe(false); expect(JSON.stringify(pre)).toMatch(/SNAPSHOT_NOT_FOUND|SOURCE_VIEW|NOT_FOUND/); expect(d.store.rows.size).toBe(0);
    expect((await w.imp(docOf(d.parts))).ok).toBe(true); const j = await d.planned(GRANT_MAPPING); expect(j.proposed.data.view.context).toMatchObject({ sourceEvidenceRole: 'PROVENANCE_ONLY', sourceScope: scopeDigestOf(C9_TENANT), targetScope: scopeDigestOf(TARGET_TENANT) });
    expect(grantOn()).toBe(false); const run = await d.run(j); expect(run.ok, JSON.stringify(run)).toBe(true); expect(d.jira.posts).toHaveLength(1); expect(grantOn()).toBe(true);
    const v = await d.invoke('ft_opsDeployVerify_v1', { changeId: j.changeId, recId: j.recId }, 2); expect(v.data.verified).toBe(true);
  });
  it('a REVOKED import stops the journey: a plan made before the revocation is refused at the run, no write is sent; a new proposal is refused; an import that EXPIRED after planning likewise', async () => {
    const w = importWorld(); const d = w.dw; await w.imp(docOf(d.parts)); const j = await d.planned(GRANT_MAPPING);
    expect((await w.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: d.snap.snapshotId })).ok).toBe(true);
    const run = await d.run(j); expect(run).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(d.jira.posts).toHaveLength(0);
    const again = await d.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: d.snap.snapshotId, snapshotDigest: d.snap.snapshotDigest, acknowledgeEffects: await d.ack() }); expect(again.ok).toBe(false);
    const w2 = importWorld({ config: { sourceTenantId: C9_TENANT, policy: { ...C9_POLICY, maxAgeMs: 4 * 3_600_000 + 600_000 } } }); const d2 = w2.dw; expect((await w2.imp(docOf(d2.parts))).ok).toBe(true); const j2 = await d2.planned(GRANT_MAPPING); d2.clock.t += 15 * 60_000; const r2 = await d2.run(j2); expect(r2).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(d2.jira.posts).toHaveLength(0);
  });
  it('a source view whose snapshot was imported under a DIFFERENT trust policy does not verify: removing the owner policy later refuses the run (default-deny is re-evaluated by the engine, not at import time only)', async () => {
    const w = importWorld(); const d = w.dw; await w.imp(docOf(d.parts)); const j = await d.planned(GRANT_MAPPING); (d.port as any).source = { ...(d.port as any).source, snapshotPolicy: { ...C9_POLICY, trustedFingerprints: [] } };
    const run = await d.run(j); expect(run).toMatchObject({ ok: false, code: expect.stringMatching(/^SNAPSHOT_/) }); expect(d.jira.posts).toHaveLength(0);
  });
});

describe('quota is race-safe as far as create-only slots allow', () => {
  const ids = (n: number) => Array.from({ length: n }, (_x, k) => buildC9Parts({ snapshotId: `snap_${(k + 1).toString(16).padStart(16, '0')}` }));
  it('15 CONCURRENT imports of distinct snapshots store exactly the bound (create-only slots decide, not a list-then-write); the rest are IMPORT_QUOTA_REACHED and write nothing', async () => {
    const w = importWorld(); const rs = await Promise.all(ids(15).map((p) => w.imp(docOf(p)))); expect(rs.filter((r) => r.ok)).toHaveLength(IMPORT_MAX_STORED); expect(rs.filter((r) => r.code === 'IMPORT_QUOTA_REACHED')).toHaveLength(15 - IMPORT_MAX_STORED);
    expect(w.slots()).toHaveLength(IMPORT_MAX_STORED); expect(w.isrc().filter((k) => /:snap_/.test(k))).toHaveLength(IMPORT_MAX_STORED);
  });
  it('a CONCURRENT replay of the same snapshot stores one and releases the loser\'s slot; revoking frees a slot; an expired import\'s slot is reaped; an in-flight claim inside the grace period is not', async () => {
    const w = importWorld(); const one = buildC9Parts(); const rs = await Promise.all([w.imp(docOf(one)), w.imp(docOf(one)), w.imp(docOf(one))]); expect(rs.filter((r) => r.ok)).toHaveLength(1); expect(w.slots()).toHaveLength(1);
    const all = ids(IMPORT_MAX_STORED); const w2 = importWorld(); for (const p of all) expect((await w2.imp(docOf(p))).ok).toBe(true); const extra = buildC9Parts({ snapshotId: 'snap_00000000000000ee' });
    expect((await w2.imp(docOf(extra))).code).toBe('IMPORT_QUOTA_REACHED'); expect((await w2.invoke('ft_opsDeployImportRevoke_v1', { snapshotId: all[0].record.snapshotId })).ok).toBe(true); expect((await w2.imp(docOf(extra))).ok).toBe(true);
    const w3 = importWorld(); for (const p of all) await w3.imp(docOf(p)); w3.dw.clock.t += 21 * 3_600_000; const fresh = buildC9Parts({ snapshotId: 'snap_00000000000000ef', collectedAtUtc: new Date(w3.dw.clock.t - 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z') }); expect((await w3.imp(docOf(fresh))).ok).toBe(true);   // the earlier imports expired; their slots were reaped
    const w4 = importWorld(); for (let n = 0; n < IMPORT_MAX_STORED; n++) w4.base.data.set(`${ISRC}${SRC16}:q:${String(n).padStart(2, '0')}`, { schema: 'ft.importedSourceSlot@1', snapshotId: 'snap_00000000000000dd', claimedAtMs: w4.dw.clock.t }); expect((await w4.imp(docOf(buildC9Parts()))).code).toBe('IMPORT_QUOTA_REACHED');
  });
});

describe('registry, classification, audit, boundaries', () => {
  const root = join(__dirname, '../../..'); const src = join(root, 'src');
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const q = join(d, f); return statSync(q).isDirectory() ? walk(q) : [q]; });
  it('the module is valid, its three keys are classified, administrator-only, in the central lapse table; import and revoke are audited, the read-only list is not', () => {
    expect(() => validateEnterpriseModules([declareWiring(opsDeployImportModule)])).not.toThrow(); expect(Object.keys(opsDeployImportModule.resolvers).sort()).toEqual(['ft_opsDeployImportRevoke_v1', 'ft_opsDeployImport_v1', 'ft_opsDeployImports_v1']);
    for (const c of Object.values(opsDeployImportModule.classification ?? {})) expect((c as any).class).toMatch(/^ADMIN/);
    for (const [k, c] of Object.entries(OPS_DEPLOY_IMPORT_LAPSE_CLASS)) expect((KEY_LAPSE_CLASS as Record<string, string>)[k], k).toBe(c);
    expect(Object.keys(AUDITED_KEYS)).toContain('ft_opsDeployImport_v1'); expect(Object.keys(AUDITED_KEYS)).toContain('ft_opsDeployImportRevoke_v1'); expect(Object.keys(AUDITED_KEYS)).not.toContain('ft_opsDeployImports_v1');
  });
  it('NO PRODUCTION PATH wires the import: the shipped shell never sets it, the manifest is unchanged (three read scopes, only the pre-existing pump trigger), no source file other than the module, registry and module list names it', () => {
    const m = readFileSync(join(root, 'manifest.yml'), 'utf8'); expect(m).not.toMatch(/opsDeploy|importedSource|isrc/); expect(m).not.toMatch(/delete:|write:|manage:/);
    expect(m.match(/^\s+scheduledTrigger:\n((?:\s+- key: .+\n\s+function: .+\n\s+interval: .+\n)+)/m)![1].match(/key: (.+)/g)).toEqual(['key: ft-collection-pump']);
    const offenders = walk(src).filter((q) => /\.(ts|tsx|js|mjs)$/.test(q) && /opsDeployImport\s*[:=]|\.opsDeployImport\b|createKvImportedSourceStore/.test(readFileSync(q, 'utf8')) && !q.endsWith('/resolvers/enterprise/modules/opsDeployImport.ts') && !q.endsWith('/resolvers/enterprise/registry.ts') && !q.endsWith('/infra/enterprise/importedSourceStore.ts'));
    expect(offenders.map((q) => q.slice(root.length + 1))).toEqual([]); expect(readFileSync(join(src, 'infra/enterprise/deps.ts'), 'utf8')).not.toMatch(/opsDeployImport|importedSource/);
    for (const f of ['variants/ops-deploy/deploySource.ts', 'variants/ops-deploy/overlay/deps.overlay.ts']) expect(readFileSync(join(root, f), 'utf8')).not.toMatch(/seedHex|BEGIN (PRIVATE|PUBLIC)|FT_[A-Z_]*SEED/);   // no signing key or trust source is shipped
  });
  it('the new domain file is platform-neutral; the new infra and resolver files swallow nothing (every catch uses or returns its error as a value)', () => {
    const dom = readFileSync(join(src, 'domain/enterprise/writes/importedSource.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''); expect(dom).not.toMatch(/jira|atlassian|forge/i);
    for (const f of ['infra/enterprise/importedSourceStore.ts', 'resolvers/enterprise/modules/opsDeployImport.ts', 'domain/enterprise/writes/importedSource.ts']) { const t = readFileSync(join(src, f), 'utf8'); expect(t, f).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/); expect(t, f).not.toMatch(/\.catch\(\s*\(\)\s*=>\s*(undefined|null|\{\s*\})\s*\)/); }
  });
});
