/** Per-capability kill switch (composed enterprise variant): each capability has its OWN switch chain in the existing WRITE_CHANGE family; the unscoped (installation-wide) switch of the single-capability variants is unchanged. */
import { describe, it, expect } from 'vitest';
import { createKvWriteSwitch } from '../../../src/infra/enterprise/writeChangeStore';
import { writeSwitchSlotKey, writeSwitchPrefix, writeChangeSlotKey, KEY_FAMILIES } from '../../../src/domain/enterprise/storageKeys';
import { memoryKv } from '../../support/r77/journeyWorld.mts';

describe('scoped write switches', () => {
  it('a scoped switch is independent of the unscoped one and of every other scope; default OFF; turning one on authorises nothing else', async () => {
    const kv = memoryKv(); const all = createKvWriteSwitch(kv); const a = createKvWriteSwitch(kv, 'CONFIG_RESTORE'); const b = createKvWriteSwitch(kv, 'ACCESS_REMOVAL');
    expect([await all.enabled(), await a.enabled(), await b.enabled()]).toEqual([false, false, false]);
    expect(await a.set(true, 1)).toBe(true); expect([await all.enabled(), await a.enabled(), await b.enabled()]).toEqual([false, true, false]);
    expect(await all.set(true, 2)).toBe(true); expect([await all.enabled(), await a.enabled(), await b.enabled()]).toEqual([true, true, false]);
    expect(await a.set(false, 3)).toBe(false); expect([await all.enabled(), await a.enabled(), await b.enabled()]).toEqual([true, false, false]);
  });
  it('the keys stay inside the WRITE_CHANGE family, a scope never collides with the unscoped chain or with a change record, and a malformed scope is refused', () => {
    const k = writeSwitchSlotKey(1, 'TARGET_CHANGE'); expect(k.startsWith(KEY_FAMILIES.WRITE_CHANGE.prefix)).toBe(true); expect(k).not.toBe(writeSwitchSlotKey(1)); expect(k.startsWith(writeSwitchPrefix())).toBe(false); expect(writeSwitchSlotKey(1).startsWith(writeSwitchPrefix('TARGET_CHANGE'))).toBe(false);
    expect(k).not.toBe(writeChangeSlotKey('wc_' + 'a'.repeat(32), 1)); for (const bad of ['', 'lower', 'A', 'A B', 'X:Y', 'A'.repeat(40), '../x']) expect(() => writeSwitchSlotKey(1, bad), bad).toThrow();
  });
  it('FINDING: the unscoped switch used by every single-capability variant is ONE installation-wide chain (turning it on in one variant turns it on for all capabilities wired from the same KV)', async () => {
    const kv = memoryKv(); const restoreView = createKvWriteSwitch(kv); const accessView = createKvWriteSwitch(kv);
    expect(await accessView.enabled()).toBe(false); await restoreView.set(true, 1); expect(await accessView.enabled()).toBe(true);
  });
});
