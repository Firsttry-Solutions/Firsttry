/**
 * verify_claims_consistency.sh contact checks (6-8): pending-state handling with negative controls.
 * PENDING is only accepted when CONTACTS.json is in the owner-approved pending state AND the document states it;
 * release mode (FT_REQUIRE_VERIFIED_CONTACTS=1) never accepts it.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const APP = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(APP, 'tools/marketplace/verify_claims_consistency.sh');

type Opts = { contactsJson?: object | null; docText?: string; email?: string | null; env?: Record<string, string> };
const PENDING_JSON = { status: 'contact channel being set up', support_email: null, security_email: null, privacy_email: null, disclosure_email: null };
const PENDING_DOC = 'Security: *contact channel being set up*\n';

function run(o: Opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-claims-'));
  fs.mkdirSync(path.join(root, 'tools/marketplace'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(root, 'tools/marketplace/verify_claims_consistency.sh'));
  fs.mkdirSync(path.join(root, 'docs/trust'), { recursive: true });
  if (o.contactsJson !== null) fs.writeFileSync(path.join(root, 'docs/trust/CONTACTS.json'), JSON.stringify(o.contactsJson ?? PENDING_JSON));
  for (const d of ['support-sla.md', 'security.md', 'vulnerability-disclosure.md']) fs.writeFileSync(path.join(root, 'docs/trust', d), o.docText ?? PENDING_DOC);
  fs.writeFileSync(path.join(root, 'docs/trust/access-scope-and-permissions.md'), 'Scopes: read:jira-work\n');
  const ev = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-claims-ev-'));
  fs.mkdirSync(path.join(ev, '02_claims'), { recursive: true });
  fs.writeFileSync(path.join(ev, '02_claims/product_facts.json'), JSON.stringify({ external_url_count: 0, manifest_declares_external_access: false, egress_scanner: 'ok', unverified_destination_count: 0, scopes: ['read:jira-work'], has_webtrigger: false, has_scheduled: true, storage_usage_count: 1 }));
  const e = o.email === undefined ? null : o.email;
  fs.writeFileSync(path.join(ev, '02_claims/trust_doc_claims.json'), JSON.stringify({
    no_egress_security_md: 'no external', no_egress_permissions_md: 'no external', read_only_claim: 'null', retention_period: 'retention policy',
    deletion_timeline: 'deletion request', encryption_claim: 'TLS', encryption_properly_scoped: 'true',
    support_email: e, security_email: e, disclosure_email: e, disclosure_timeline: '90 day',
  }));
  return spawnSync('bash', [path.join(root, 'tools/marketplace/verify_claims_consistency.sh'), ev], { encoding: 'utf8', env: { ...process.env, ...(o.env ?? {}) } });
}

describe('claims consistency: contact checks', () => {
  it('passes with PENDING warnings in the approved pending state', () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('PENDING');
  });
  it('FAILS in release mode (FT_REQUIRE_VERIFIED_CONTACTS=1) in the same state', () => {
    const r = run({ env: { FT_REQUIRE_VERIFIED_CONTACTS: '1' } });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('Missing support email');
  });
  it('FAILS when the document does not state that the channel is being set up', () => {
    expect(run({ docText: 'Contact us anytime.\n' }).status).not.toBe(0);
  });
  it('FAILS when CONTACTS.json is not in the approved pending state', () => {
    expect(run({ contactsJson: { ...PENDING_JSON, status: 'verified' } }).status).not.toBe(0);
    expect(run({ contactsJson: { ...PENDING_JSON, support_email: 'x@example.org' } }).status).not.toBe(0);
  });
  it('FAILS when CONTACTS.json is missing', () => {
    expect(run({ contactsJson: null }).status).not.toBe(0);
  });
  it('passes without PENDING when real addresses are present in the documents', () => {
    const r = run({ email: 'contact.us@opsiq.solutions', docText: 'Write to contact.us@opsiq.solutions\n', env: { FT_REQUIRE_VERIFIED_CONTACTS: '1' } });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('PENDING');
  });
});
