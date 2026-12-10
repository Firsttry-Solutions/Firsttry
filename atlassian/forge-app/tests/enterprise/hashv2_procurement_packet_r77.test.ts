import { describe, it, expect } from 'vitest';
import { generateProcurementPacket, verifyProcurementPacketHash, checkProcurementPacketHash, computeProcurementPacketHash } from '../../src/phase9/procurement_packet';
import { LEGACY_HASH_LABEL, legacySha256HexV1 } from '../../src/shared/canonicalV2';

const mk = () => generateProcurementPacket('t1', 'c1');
describe('procurement packet hash (hv:2)', () => {
  it('new packets are hv:2 and verify', () => { const p = mk(); expect(p.hash_version).toBe('hv:2'); expect(verifyProcurementPacketHash(p)).toBe(true); });
  it('altering a nested claim (retention policy) fails verification', () => {
    const p: any = JSON.parse(JSON.stringify(mk())); p.data_handling.retention_policy = 'Kept forever'; expect(verifyProcurementPacketHash(p)).toBe(false);
  });
  it('legacy packets (no tag, v1 hash) verify as hv:1-legacy with the weaker-guarantee label', () => {
    const p: any = JSON.parse(JSON.stringify(mk())); delete p.hash_version; const { packet_hash, ...rest } = p; p.packet_hash = legacySha256HexV1(rest);
    expect(checkProcurementPacketHash(p)).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL });
  });
  it('downgrade: tag stripped from a v2 packet is rejected (also with a nested edit)', () => {
    const p: any = JSON.parse(JSON.stringify(mk())); delete p.hash_version; expect(verifyProcurementPacketHash(p)).toBe(false);
    p.data_handling.retention_policy = 'x'; expect(verifyProcurementPacketHash(p)).toBe(false);
  });
  it('hash changes when nested content changes', () => {
    const a = mk(); const b: any = JSON.parse(JSON.stringify(a)); b.data_handling.storage_location = 'elsewhere';
    expect(computeProcurementPacketHash(b)).not.toBe(computeProcurementPacketHash(a));
  });
});
