/**
 * Release-mode gate: negative controls. Engineering success is never release acceptance.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import crypto from 'crypto';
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
const SHA = 'a'.repeat(40);
const WORKFLOWS = ['CI Core - Forge App Tests', 'Marketplace Readiness Audit', 'CI Marketplace Pack (Privacy & Security)', 'Reviewer Demo Guard', 'Validate Pages Publication'];
interface Ev { pr?: { state?: string; merged?: boolean; base?: string; head?: string; merge?: string } | null; issue?: number; decisionHash?: string; login?: string; type?: string; perm?: string | null; body?: string | null; runs?: { name: string; head_sha: string; conclusion: string }[] | null; head?: string; sha?: string }
function evidence(o: Ev = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-gh-'));
  const sha = o.sha ?? SHA;
  const body = o.body === undefined ? `RELEASE-APPROVE ${sha}\r\nCONTACT-MONITORING-VERIFIED\r\nFORGE-COLD-INSTALL-VERIFIED\r\n` : o.body;
  if (body !== null) fs.writeFileSync(path.join(dir, 'comment.json'), JSON.stringify({ issue_url: `https://api.github.com/repos/o/r/issues/${o.issue ?? 7}`, user: { login: o.login ?? 'owner', type: o.type ?? 'User' }, body }));
  if (o.pr !== null) fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify({ state: o.pr?.state ?? 'open', merged: o.pr?.merged ?? false, base: { ref: o.pr?.base ?? 'main' }, head: { sha: o.pr?.head ?? sha }, merge_commit_sha: o.pr?.merge ?? null }));
  if (o.perm !== null) fs.writeFileSync(path.join(dir, 'perm.txt'), o.perm ?? 'admin');
  if (o.runs !== null) fs.writeFileSync(path.join(dir, 'runs.json'), JSON.stringify({ total_count: (o.runs ?? WORKFLOWS).length, workflow_runs: (o.runs ?? WORKFLOWS.map((name) => ({ name, head_sha: sha, conclusion: 'success', status: 'completed' }))).map((r: any) => ({ status: 'completed', ...r })) }));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env bash\nD="${dir}"\ncase "$2" in\nrepos/*/pulls/*) cat "$D/pr.json" || exit 1;;\n repos/*/issues/comments/*) cat "$D/comment.json" || exit 1;;\n repos/*/collaborators/*/permission) cat "$D/perm.txt" || exit 1;;\n repos/*/actions/runs*) cat "$D/runs.json" || exit 1;;\n *) exit 1;;\nesac\n`, { mode: 0o755 });
  return { bin, dir, head: o.head ?? SHA, sha };
}
const run = (args: string[], app?: string, ev: ReturnType<typeof evidence> | null = app ? evidence() : null) => {
  const full = [...args];
  if (app && ev && !args.includes('--release-sha')) full.push('--release-sha', ev.sha, '--approval-comment-id', '4242', '--repo', 'o/r', '--pr', '7');
  return spawnSync('bash', [GATE, ...full], { encoding: 'utf8', env: { ...process.env, ...(app && ev ? { FT_RELEASE_APP_ROOT: app, FT_RELEASE_SELFTEST: '1', FT_RELEASE_HEAD_SHA: ev.head, PATH: `${ev.bin}:${process.env.PATH}` } : {}) } });
};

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
  it('an audit decision file is optional and carries no authority: absent is fine, a supplied unreadable one blocks', () => {
    const t = tree({ decision: null });
    expect(run(['--mode', 'release'], t.app).status).toBe(0);                      // evidence is the GitHub records, not the file
    expect(run(['--mode', 'release', '--audit-decision', t.dec], t.app).status).toBe(1); // supplied but missing
    const ok = tree();
    expect(run(['--mode', 'release', '--audit-decision', ok.dec], ok.app).status).toBe(0);
  });
  it('an ACCEPT decision file alone can never authorise release (no GitHub evidence arguments)', () => {
    const t = tree();
    const r = spawnSync('bash', [GATE, '--mode', 'release', '--audit-decision', t.dec], { encoding: 'utf8', env: { ...process.env, FT_RELEASE_APP_ROOT: t.app, FT_RELEASE_SELFTEST: '1' } });
    expect(r.status).toBe(1); expect(r.stderr).toContain('--release-sha');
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

  describe('evidence is bound to GitHub records and the exact SHA (R18 closure)', () => {
    const rel = (ev: ReturnType<typeof evidence>, mode = 'release') => { const t = tree(); return run(['--mode', mode, '--audit-decision', t.dec], t.app, ev); };
    it('passes only with a matching HEAD, an admin human approval comment with the exact lines, and green runs for that SHA', () => {
      const r = rel(evidence()); expect(r.status, r.stderr).toBe(0);
    });
    it('self-attested repository files without any GitHub evidence arguments cannot authorise release', () => {
      const t = tree(); const r = spawnSync('bash', [GATE, '--mode', 'release', '--audit-decision', t.dec], { encoding: 'utf8', env: { ...process.env, FT_RELEASE_APP_ROOT: t.app, FT_RELEASE_SELFTEST: '1' } });
      expect(r.status).toBe(1); expect(r.stderr).toContain('--release-sha');
    });
    it('blocks when HEAD is not the approved SHA', () => { const r = rel(evidence({ head: 'b'.repeat(40) })); expect(r.status).toBe(1); expect(r.stderr).toContain('not the checked-out HEAD'); });
    it('blocks when the approval comment cannot be read', () => { expect(rel(evidence({ body: null })).status).toBe(1); });
    it('blocks when the author is not an admin', () => { const r = rel(evidence({ perm: 'write' })); expect(r.status).toBe(1); expect(r.stderr).toContain('admin permission'); });
    it('blocks when the author is a bot account', () => { expect(rel(evidence({ type: 'Bot' })).status).toBe(1); });
    it('blocks an approval for a different SHA', () => { const r = rel(evidence({ body: `RELEASE-APPROVE ${'c'.repeat(40)}\nCONTACT-MONITORING-VERIFIED\nFORGE-COLD-INSTALL-VERIFIED\n` })); expect(r.status).toBe(1); expect(r.stderr).toContain('RELEASE-APPROVE'); });
    it('blocks an approval that embeds the line inside other text', () => { expect(rel(evidence({ body: `please RELEASE-APPROVE ${SHA} later\nCONTACT-MONITORING-VERIFIED\nFORGE-COLD-INSTALL-VERIFIED` })).status).toBe(1); });
    it('blocks without the contact-monitoring attestation', () => { expect(rel(evidence({ body: `RELEASE-APPROVE ${SHA}\nFORGE-COLD-INSTALL-VERIFIED` })).status).toBe(1); });
    it('release blocks without the Forge cold-install attestation; publication does not need it', () => {
      const body = `RELEASE-APPROVE ${SHA}\nCONTACT-MONITORING-VERIFIED`;
      expect(rel(evidence({ body })).status).toBe(1);
      const t = tree({ decision: null }); expect(run(['--mode', 'publication'], t.app, evidence({ body, runs: null })).status).toBe(0);
    });
    it('blocks when a required workflow has no successful run for the exact SHA', () => {
      for (const missing of WORKFLOWS) {
        const runs = WORKFLOWS.filter((w) => w !== missing).map((name) => ({ name, head_sha: SHA, conclusion: 'success' }));
        const r = rel(evidence({ runs })); expect(r.status, missing).toBe(1); expect(r.stderr).toContain(missing);
      }
    });
    it('blocks a green run for a DIFFERENT SHA, and a failed run for the right SHA even if another succeeded', () => {
      expect(rel(evidence({ runs: WORKFLOWS.map((name) => ({ name, head_sha: 'd'.repeat(40), conclusion: 'success' })) })).status).toBe(1);
      const runs = [...WORKFLOWS.map((name) => ({ name, head_sha: SHA, conclusion: 'success' })), { name: WORKFLOWS[0], head_sha: SHA, conclusion: 'failure' }];
      expect(rel(evidence({ runs })).status).toBe(1);
    });
    it('blocks when the CI runs cannot be read', () => { expect(rel(evidence({ runs: null })).status).toBe(1); });
    it('a malformed --release-sha or comment id is rejected', () => {
      const t = tree(); const ev = evidence();
      const r = spawnSync('bash', [GATE, '--mode', 'release', '--audit-decision', t.dec, '--release-sha', 'abc', '--approval-comment-id', 'x; rm -rf /', '--repo', 'o/r'], { encoding: 'utf8', env: { ...process.env, FT_RELEASE_APP_ROOT: t.app, FT_RELEASE_SELFTEST: '1', FT_RELEASE_HEAD_SHA: ev.head, PATH: `${ev.bin}:${process.env.PATH}` } });
      expect(r.status).toBe(1);
    });
    it('ignores approval lines inside fenced code blocks, HTML comments and quoted prose', () => {
      const lines = `RELEASE-APPROVE ${SHA}\nCONTACT-MONITORING-VERIFIED\nFORGE-COLD-INSTALL-VERIFIED`;
      expect(rel(evidence({ body: '```\n' + lines + '\n```' })).status).toBe(1);
      expect(rel(evidence({ body: '<!--\n' + lines + '\n-->' })).status).toBe(1);
      expect(rel(evidence({ body: lines.split('\n').map((l) => '> ' + l).join('\n') })).status).toBe(1);
      expect(rel(evidence({ body: '~~~\n' + lines + '\n~~~' })).status).toBe(1);
      expect(rel(evidence({ body: '````\n```\n' + lines + '\n```\n````' })).status).toBe(1);
      expect(rel(evidence({ body: '<pre>\n' + lines + '\n</pre>' })).status).toBe(1);
      expect(rel(evidence({ body: '<details>\n' + lines + '\n</details>' })).status).toBe(1);
      expect(rel(evidence({ body: '```\n' + lines })).status).toBe(1); // unclosed fence swallows the rest
      for (const tag of ['PRE', 'Pre', 'DETAILS', 'CODE', 'blockquote', 'samp', 'textarea']) expect(rel(evidence({ body: `<${tag}>\n${lines}\n</${tag}>` })).status, tag).toBe(1);
      expect(rel(evidence({ body: '<details>\n<pre>\nx\n</pre>\n' + lines + '\n</details>' })).status).toBe(1); // nested
      expect(rel(evidence({ body: '<pre\nclass=x>\n' + lines + '\n</pre>' })).status).toBe(1);
      // a genuine approval after a closed fence still counts
      expect(rel(evidence({ body: '```\nexample\n```\n' + lines })).status).toBe(0);
    });
    it('blocks when a required workflow also has an unfinished, action_required or startup_failure run for the SHA', () => {
      const ok = WORKFLOWS.map((name) => ({ name, head_sha: SHA, conclusion: 'success', status: 'completed' }));
      for (const extra of [{ conclusion: null, status: 'in_progress' }, { conclusion: 'action_required', status: 'completed' }, { conclusion: 'startup_failure', status: 'completed' }]) {
        expect(rel(evidence({ runs: [...ok, { name: WORKFLOWS[1], head_sha: SHA, ...extra }] })).status, JSON.stringify(extra)).toBe(1);
      }
    });
    it('a skipped duplicate next to a success does not block (only unfinished or unsuccessful runs do)', () => {
      const ok = WORKFLOWS.map((name) => ({ name, head_sha: SHA, conclusion: 'success', status: 'completed' }));
      expect(rel(evidence({ runs: [...ok, { name: WORKFLOWS[0], head_sha: SHA, conclusion: 'skipped', status: 'completed' }] })).status).toBe(0);
    });
    it('blocks when more than 100 runs exist (cannot be evaluated completely)', () => {
      const dir = evidence(); const rp = path.join(dir.dir, 'runs.json');
      const j = JSON.parse(fs.readFileSync(rp, 'utf8')); j.total_count = 101; fs.writeFileSync(rp, JSON.stringify(j));
      expect(rel(dir).status).toBe(1);
    });

  describe('approval is bound to a specific pull request (product reality check)', () => {
    const rel = (ev: ReturnType<typeof evidence>) => { const t = tree({ decision: null }); return run(['--mode', 'release'], t.app, ev); };
    it('passes for an open PR into main whose head is the release SHA and whose approval comment is on that PR', () => { const r = rel(evidence()); expect(r.status, r.stderr).toBe(0); expect(r.stderr).toContain('APPROVAL_IDENTITY: login=owner pr=7'); });
    it('passes for a merged PR whose merge commit is the release SHA', () => { expect(rel(evidence({ pr: { state: 'closed', merged: true, head: 'f'.repeat(40), merge: SHA } })).status).toBe(0); });
    it('blocks when the PR head is a different SHA', () => { const r = rel(evidence({ pr: { head: 'e'.repeat(40) } })); expect(r.status).toBe(1); expect(r.stderr).toContain('pull request #7'); });
    it('blocks when the PR does not target main', () => { expect(rel(evidence({ pr: { base: 'develop' } })).status).toBe(1); });
    it('blocks a closed, unmerged PR', () => { expect(rel(evidence({ pr: { state: 'closed', merged: false } })).status).toBe(1); });
    it('blocks a merged PR whose merge commit is not the release SHA', () => { expect(rel(evidence({ pr: { state: 'closed', merged: true, merge: 'a1'.repeat(20) } })).status).toBe(1); });
    it('blocks an approval comment that belongs to a different issue or pull request', () => { const r = rel(evidence({ issue: 8 })); expect(r.status).toBe(1); expect(r.stderr).toContain('does not belong to pull request #7'); });
    it('blocks when the PR cannot be read', () => { expect(rel(evidence({ pr: null })).status).toBe(1); });
    it('blocks a missing or malformed --pr', () => {
      const t = tree({ decision: null }); const ev = evidence();
      for (const bad of [[], ['--pr', 'x']]) {
        const r = spawnSync('bash', [GATE, '--mode', 'release', '--release-sha', ev.sha, '--approval-comment-id', '4242', '--repo', 'o/r', ...bad], { encoding: 'utf8', env: { ...process.env, FT_RELEASE_APP_ROOT: t.app, FT_RELEASE_SELFTEST: '1', FT_RELEASE_HEAD_SHA: ev.head, PATH: `${ev.bin}:${process.env.PATH}` } });
        expect(r.status).toBe(1);
      }
    });
  });
  });
});
