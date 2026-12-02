/**
 * Release-mode gate: negative controls. Engineering success is never release acceptance.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const APP = path.resolve(__dirname, '..', '..');
const GATE = path.join(APP, 'tools/release/verify_release_mode.sh');
const GOOD_ENTRY = { address: 'contact.us@opsiq.solutions', verified_by: 'owner', verified_at: '2026-12-02', inbound_test: 'received', outbound_test: 'sent', evidence_ref: 'ledger' };

function tree(o: { contacts?: object | null; allow?: object | null; decision?: string | null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-rel-'));
  const app = path.join(root, 'atlassian/forge-app');
  fs.mkdirSync(path.join(app, 'docs/trust'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  const e = 'contact.us@opsiq.solutions';
  if (o.contacts !== null) fs.writeFileSync(path.join(app, 'docs/trust/CONTACTS.json'), JSON.stringify(o.contacts ?? { status: 'verified', support_email: e, security_email: e, disclosure_email: e }));
  if (o.allow !== null) fs.writeFileSync(path.join(root, 'docs/CONTACTS_VERIFIED.json'), JSON.stringify(o.allow ?? { verified_contacts: [GOOD_ENTRY] }));
  const dec = path.join(root, 'decision.txt');
  if (o.decision !== null) fs.writeFileSync(dec, o.decision ?? 'ACCEPT');
  return { app, dec: o.decision === null ? path.join(root, 'missing.txt') : dec };
}
const run = (args: string[], app?: string) => spawnSync('bash', [GATE, ...args], { encoding: 'utf8', env: { ...process.env, ...(app ? { FT_RELEASE_APP_ROOT: app, FT_RELEASE_SELFTEST: '1' } : {}) } });

describe('release-mode gate', () => {
  it('passes only with verified contacts, a verification artifact and an ACCEPT decision', () => {
    const t = tree();
    const r = run(['--mode', 'release', '--audit-decision', t.dec], t.app);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('RELEASE_MODE_RESULT=PASS');
  });
  it('BLOCKS release when contacts are in the pending state', () => {
    const t = tree({ contacts: { status: 'contact channel being set up', support_email: null, security_email: null, disclosure_email: null }, allow: { verified_contacts: [] } });
    const r = run(['--mode', 'release', '--audit-decision', t.dec], t.app);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('pending state');
  });
  it('a missing mode cannot silently select permissive mode (exit 2)', () => {
    expect(run([]).status).toBe(2);
    expect(run(['--mode', '']).status).toBe(2);
    expect(run(['--mode', 'dev']).status).toBe(2);
  });
  it('engineering mode is labelled and never release acceptance', () => {
    const r = run(['--mode', 'engineering']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('ENGINEERING_MODE_ONLY');
    expect(r.stdout).not.toContain('RELEASE_MODE_RESULT=PASS');
  });
  it('a missing verification artifact blocks release', () => {
    const t = tree({ allow: null });
    const r = run(['--mode', 'release', '--audit-decision', t.dec], t.app);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('verification artifact');
  });
  it('an empty verification artifact (no entry for the address) blocks release', () => {
    const t = tree({ allow: { verified_contacts: [] } });
    expect(run(['--mode', 'release', '--audit-decision', t.dec], t.app).status).toBe(1);
  });
  it('an incomplete verification entry blocks release', () => {
    const t = tree({ allow: { verified_contacts: [{ ...GOOD_ENTRY, outbound_test: '' }] } });
    expect(run(['--mode', 'release', '--audit-decision', t.dec], t.app).status).toBe(1);
  });
  it('CONDITIONAL_ACCEPT does not authorise production release', () => {
    const t = tree({ decision: 'CONDITIONAL_ACCEPT' });
    const r = run(['--mode', 'release', '--audit-decision', t.dec], t.app);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('CONDITIONAL_ACCEPT');
  });
  it('a missing audit decision file blocks release', () => {
    const t = tree({ decision: null });
    expect(run(['--mode', 'release', '--audit-decision', t.dec], t.app).status).toBe(1);
    expect(run(['--mode', 'release'], t.app).status).toBe(1);
  });
  it('the repository as committed is NOT releasable (contacts pending)', () => {
    const r = run(['--mode', 'release']);
    expect(r.status).toBe(1);
  });
  it('publication mode blocks pending contacts but does not need an audit decision', () => {
    const ok = tree({ decision: null });
    expect(run(['--mode', 'publication'], ok.app).status).toBe(0);
    const pending = tree({ contacts: { status: 'contact channel being set up', support_email: null, security_email: null, disclosure_email: null }, allow: { verified_contacts: [] } });
    expect(run(['--mode', 'publication'], pending.app).status).toBe(1);
    expect(run(['--mode', 'publication']).status).toBe(1); // repository as committed
  });

  describe('audit-found bypass attempts (R18 final audit)', () => {
    const e = 'contact.us@opsiq.solutions';
    const ok = { status: 'verified', support_email: e, security_email: e, disclosure_email: e };
    const rel = (t: ReturnType<typeof tree>) => run(['--mode', 'release', '--audit-decision', t.dec], t.app);
    it('an unverified privacy_email blocks release', () => {
      const t = tree({ contacts: { ...ok, privacy_email: 'attacker@evil.com' } });
      const r = rel(t); expect(r.status).toBe(1); expect(r.stderr).toContain('privacy_email');
    });
    it('a non-address contact value blocks release even if the allowlist lists it', () => {
      const t = tree({ contacts: { ...ok, support_email: 'n/a' }, allow: { verified_contacts: [GOOD_ENTRY, { ...GOOD_ENTRY, address: 'n/a' }] } });
      expect(rel(t).status).toBe(1);
    });
    it('a malformed verified_at blocks release', () => {
      const t = tree({ allow: { verified_contacts: [{ ...GOOD_ENTRY, verified_at: 'x' }] } });
      expect(rel(t).status).toBe(1);
    });
    it('pending wording is matched case-insensitively', () => {
      const t = tree({ contacts: { ...ok, status: 'Contact Channel Being Set Up' } });
      expect(rel(t).status).toBe(1);
    });
    it('the audit decision must be exactly ACCEPT (no inner whitespace, no case change)', () => {
      for (const d of ['AC CEPT', 'accept', 'ACCEPT \t x', 'CONDITIONAL_ACCEPT']) {
        expect(rel(tree({ decision: d })).status).toBe(1);
      }
      expect(rel(tree({ decision: 'ACCEPT\n' })).status).toBe(0);
    });
    it('a repeated --mode cannot downgrade to engineering', () => {
      const t = tree({ decision: null });
      expect(run(['--mode', 'release', '--mode', 'engineering'], t.app).status).toBe(2);
    });
    it('FT_RELEASE_APP_ROOT is refused without the self-test flag', () => {
      const r = spawnSync('bash', [GATE, '--mode', 'engineering'], { encoding: 'utf8', env: { ...process.env, FT_RELEASE_APP_ROOT: '/tmp' } });
      expect(r.status).toBe(2);
    });
  });
});
