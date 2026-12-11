import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { validateUiRelay, tenantRef, errorClass, UI_RELAY_MARKERS } from '../../src/shared/hotfixLogSafe';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../..');
const src = (p: string) => readFileSync(resolve(root, p), 'utf8');

describe('hotfix5 logging (r77)', () => {
  it('tenantRef is stable, 12 hex, never contains the input', () => {
    const t = 'cloud-id-SECRET-1234';
    const a = tenantRef(t);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(tenantRef(t)).toBe(a);
    expect(a).not.toContain('SECRET');
  });
  it('errorClass never returns the message', () => {
    expect(errorClass(new TypeError('tenant-xyz leaked'))).not.toContain('tenant-xyz');
  });
  it('relay validator accepts closed schema, discards extra, rejects free text', () => {
    const m = UI_RELAY_MARKERS[0];
    const ok = validateUiRelay({ marker: m, ui_git_sha: 'abcdef1', ui_req_id: 'ui_1700000000000_abc123', extra: 'free text' }) as any;
    expect(ok.ok).toBe(true);
    expect(JSON.stringify(ok)).not.toContain('free text');
    expect((validateUiRelay({ marker: 'ARBITRARY', ui_git_sha: 'abcdef1', ui_req_id: 'ui_1700000000000_abc123' }) as any).ok).toBe(false);
    expect((validateUiRelay({ marker: m, ui_git_sha: 'abcdef1', ui_req_id: 'ui_1700000000000_abc123', other: 1 }) as any).ok).toBe(false);
  });
  it('ft_uiLogRelay_v1 never logs free text and always returns ok', async () => {
    const mod: any = await import('../../src/gadget-resolver');
    const logs: string[] = [];
    const spies = ['log', 'info', 'warn', 'error'].map((k) => vi.spyOn(console, k as any).mockImplementation((...a: any[]) => { logs.push(a.map(String).join(' ')); }));
    const r1 = await mod.ft_uiLogRelay_v1({ payload: { marker: UI_RELAY_MARKERS[0], ui_git_sha: 'abcdef1', ui_req_id: 'ui_1700000000000_abc123', extra: 'PII-free-text' } });
    const r2 = await mod.ft_uiLogRelay_v1({ payload: { marker: 'x', extra: 'PII-other' } });
    spies.forEach((s) => s.mockRestore());
    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });
    expect(logs.join('\n')).not.toMatch(/PII/);
    expect(logs.join('\n')).toContain('UI_RELAY_REJECTED');
  });
  it('shipped sources no longer log token/binding references or raw tenant prefixes', () => {
    const del = src('src/resolvers/ft_deleteSnapshots_v1.ts');
    expect(del).not.toMatch(/tokenRef|storedRef/);
    expect(src('src/resolvers/ensureFirstSnapshot.ts')).not.toMatch(/tenantKey\.substring\(0, ?12\)/);
    expect(src('src/enterprise/lifecyclePanel.ts')).not.toMatch(/return tenantKey\.slice/);
  });
});
