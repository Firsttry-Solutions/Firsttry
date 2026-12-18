/**
 * GATE SELF-TEST: tools/marketplace/verify_contacts.sh
 *
 * The marketplace-pack gate used to require well-formed addresses in docs/trust/CONTACTS.json, which cannot hold while no
 * contact address is verified. The gate now accepts exactly two states:
 *   (a) every address is on the owner-verified allowlist docs/CONTACTS_VERIFIED.json with a complete entry, or
 *   (b) the approved temporary state: status "contact channel being set up" and null addresses.
 * These tests feed real gate input (a throw-away fixture tree) and prove the accepted states pass AND that every
 * fabricated / unverified / malformed / placeholder input is still rejected.
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const APP_ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(APP_ROOT, 'tools/marketplace/verify_contacts.sh');
const REGENERATE = path.join(APP_ROOT, 'tools/marketplace/regenerate_trust_facts.sh');
const APPROVED = 'contact channel being set up';

const GOOD_ENTRY = {
  address: 'support@verified-owner-domain.test',
  verified_by: 'owner',
  verified_at: '2026-01-02',
  inbound_test: 'received 2026-01-02 (evidence ref ev-1)',
  outbound_test: 'sent 2026-01-02 (evidence ref ev-2)',
  evidence_ref: 'ev-1,ev-2',
};

type Contacts = Record<string, unknown>;

function approved(): Contacts {
  return {
    status: APPROVED,
    support_email: null,
    security_email: null,
    privacy_email: null,
    disclosure_email: null,
  };
}

function runGate(contacts: Contacts | null, verified: unknown[]): { rc: number; out: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-contacts-'));
  try {
    const app = path.join(root, 'atlassian', 'forge-app');
    fs.mkdirSync(path.join(app, 'docs', 'trust'), { recursive: true });
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    const evidence = path.join(root, 'evidence');
    fs.mkdirSync(path.join(evidence, '02_contacts'), { recursive: true });
    if (contacts !== null) {
      fs.writeFileSync(path.join(app, 'docs', 'trust', 'CONTACTS.json'), JSON.stringify(contacts, null, 2));
    }
    fs.writeFileSync(
      path.join(root, 'docs', 'CONTACTS_VERIFIED.json'),
      JSON.stringify({ schema_version: 1, verified_contacts: verified }, null, 2),
    );
    const r = spawnSync('bash', [SCRIPT, evidence, app], { encoding: 'utf-8' });
    return { rc: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('[GATE] verify_contacts.sh accepts only verified contacts or the approved temporary state', () => {
  it('jq is available (the gate and its callers require it)', () => {
    expect(spawnSync('jq', ['--version']).status).toBe(0);
  });

  it('PASS: approved "contact channel being set up" state with null addresses and an empty allowlist', () => {
    const r = runGate(approved(), []);
    expect(r.rc, r.out).toBe(0);
    expect(r.out).toContain('PASS');
  });

  it('PASS: the real repository CONTACTS.json against the real allowlist', () => {
    const real = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'docs/trust/CONTACTS.json'), 'utf-8'));
    const allow = JSON.parse(fs.readFileSync(path.resolve(APP_ROOT, '../../docs/CONTACTS_VERIFIED.json'), 'utf-8'));
    const r = runGate(real, allow.verified_contacts);
    expect(r.rc, r.out).toBe(0);
  });

  it('PASS: an address that has a complete allowlist entry (case-insensitive), others null under the approved status', () => {
    const c = approved();
    c.support_email = 'Support@Verified-Owner-Domain.test';
    const r = runGate(c, [GOOD_ENTRY]);
    expect(r.rc, r.out).toBe(0);
  });

  // ---- mutations: each must be rejected -------------------------------------------------------------------------------
  it('MUTATION: a fabricated address that is not on the allowlist fails', () => {
    const c = approved();
    c.support_email = 'help@fabricated-domain.test';
    const r = runGate(c, []);
    expect(r.rc).not.toBe(0);
    expect(r.out).toMatch(/support_email is not a verified address/);
  });

  it('MUTATION: a well-formed address next to a DIFFERENT verified address still fails', () => {
    const c = approved();
    c.support_email = 'other@fabricated-domain.test';
    const r = runGate(c, [GOOD_ENTRY]);
    expect(r.rc).not.toBe(0);
    expect(r.out).toMatch(/not a verified address/);
  });

  it('MUTATION: the legacy FirstTry-domain addresses fail, even if someone adds them to the allowlist', () => {
    for (const addr of ['support@firsttry.solutions', 'contact@firsttry.run', 'x@firsttry.io']) {
      const c = approved();
      c.support_email = addr;
      expect(runGate(c, []).rc, `${addr} without allowlist`).not.toBe(0);
      expect(runGate(c, [{ ...GOOD_ENTRY, address: addr }]).rc, `${addr} with allowlist entry`).not.toBe(0);
    }
  });

  it('MUTATION: an allowlist entry missing any verification field does not verify the address', () => {
    for (const field of ['verified_by', 'verified_at', 'inbound_test', 'outbound_test', 'evidence_ref']) {
      const entry: Record<string, unknown> = { ...GOOD_ENTRY };
      delete entry[field];
      const c = approved();
      c.support_email = GOOD_ENTRY.address;
      const r = runGate(c, [entry]);
      expect(r.rc, `missing ${field}`).not.toBe(0);
    }
    const blank = { ...GOOD_ENTRY, evidence_ref: '   ' };
    const c = approved();
    c.support_email = GOOD_ENTRY.address;
    expect(runGate(c, [blank]).rc, 'blank evidence_ref').not.toBe(0);
    const badDate = { ...GOOD_ENTRY, verified_at: 'yesterday' };
    expect(runGate(c, [badDate]).rc, 'non-date verified_at').not.toBe(0);
  });

  it('MUTATION: null addresses without the approved status fail', () => {
    const noStatus = approved();
    delete noStatus.status;
    expect(runGate(noStatus, []).rc).not.toBe(0);
    const wrongStatus = approved();
    wrongStatus.status = 'verified';
    expect(runGate(wrongStatus, []).rc).not.toBe(0);
    const nearStatus = approved();
    nearStatus.status = 'Contact channel being set up';
    expect(runGate(nearStatus, []).rc, 'status text must match exactly').not.toBe(0);
  });

  it('MUTATION: empty-string, missing, placeholder and malformed addresses fail', () => {
    const cases: Array<[string, (c: Contacts) => void]> = [
      ['empty string', (c) => (c.support_email = '')],
      ['missing key', (c) => delete c.security_email],
      ['example.com placeholder', (c) => (c.privacy_email = 'privacy@example.com')],
      ['TODO placeholder', (c) => (c.disclosure_email = 'TODO@somewhere.test')],
      ['malformed', (c) => (c.support_email = 'not-an-address')],
    ];
    for (const [name, mutate] of cases) {
      const c = approved();
      mutate(c);
      const r = runGate(c, [GOOD_ENTRY]);
      expect(r.rc, name).not.toBe(0);
    }
  });

  it('MUTATION: a missing CONTACTS.json fails', () => {
    expect(runGate(null, []).rc).not.toBe(0);
  });
});

describe('[GATE] regenerate_trust_facts.sh renders a pending contact as the approved statement, never "null"', () => {
  function renderWithFunction(value: string, kind: string): string {
    const src = fs.readFileSync(REGENERATE, 'utf-8');
    const m = src.match(/contact_or_pending\(\) \{[\s\S]*?\n\}\n/);
    expect(m, 'contact_or_pending() must exist in regenerate_trust_facts.sh').not.toBeNull();
    const r = spawnSync('bash', ['-c', `${m![0]}\ncontact_or_pending "$1" "$2"`, 'bash', value, kind], {
      encoding: 'utf-8',
    });
    return r.stdout.trim();
  }

  it('null and empty become "*<kind> contact channel being set up*"', () => {
    expect(renderWithFunction('null', 'support')).toBe('*support contact channel being set up*');
    expect(renderWithFunction('', 'security')).toBe('*security contact channel being set up*');
  });

  it('a (verified) address is passed through unchanged', () => {
    expect(renderWithFunction('a@b.test', 'support')).toBe('a@b.test');
  });

  it('the script no longer prints the literal "null" for a contact: it never interpolates a raw jq contact value', () => {
    const src = fs.readFileSync(REGENERATE, 'utf-8');
    expect(src).not.toMatch(/^(SUPPORT|SECURITY|PRIVACY|DISCLOSURE)_EMAIL=\$\(jq -r/m);
  });
});
