# R18 owner runbook (only what cannot be done from the automation environment)

Status of this document: procedures prepared 2026-12-02. Nothing here has been executed against Atlassian or a Jira site.
No credential is ever pasted into chat or committed.

## 1. Contact: support, security, vulnerability disclosure
Shared address (decided): `contact.us@opsiq.solutions`. The undotted `contactus@` is a different, unverified, suppressed address: never use it.

Existing arrangement observed (read-only, 2026-12-02): the shared mailbox is a single Google Workspace inbox with 95 messages of which 83 unread. That is not evidence of a monitored support process.
Routing prepared in the mailbox: labels `FirstTry/Support`, `FirstTry/Security`, `FirstTry/Vulnerability-Disclosure`. The Gmail connector cannot create filters, so assignment is manual until the owner adds filters (for example subject or body containing "vulnerability" or "security" to the Security label).
To mark the contact verified, the owner adds a complete entry to `docs/CONTACTS_VERIFIED.json` (`address, verified_by, verified_at, inbound_test, outbound_test, evidence_ref`) and sets the three addresses in `atlassian/forge-app/docs/trust/CONTACTS.json`. `tools/release/verify_release_mode.sh --mode release|publication` then enforces it.
Do not publish a response-time commitment until someone owns the mailbox.

Reply-To evidence: the controlled Resend message `01a233c0-b77b-70bd-9bf5-b984fbda7505` was delivered and received; headers show `Reply-To: contact.us@opsiq.solutions` (DKIM-signed), SPF, DKIM and DMARC pass. The Gmail connector reply tool addresses the From address, so reply routing was NOT exercised. To exercise it, reply from a normal mail client (Gmail web) to that message and confirm the reply is addressed to `contact.us@` rather than `no-reply@` (which has no mailbox).

## 2. Atlassian security contact (interactive; not performed)
Sources (official): <https://developer.atlassian.com/platform/marketplace/security-requirements/> ("You must identify at least one email as a security contact", in the table for ALL Marketplace cloud apps, with no free/paid distinction), <https://developer.atlassian.com/platform/marketplace/vulnerability-review-practices-for-atlassian-partners/> and <https://developer.atlassian.com/platform/marketplace/become-a-partner/> ("Adding roles to your contacts"). Atlassian states it "may remove your app if you have no one identified as a security contact". A paid app is NOT required for this; do not create one. (The separate "Partner Portal" access has its own eligibility rule, paid-via-Atlassian app plus a private-domain email; that is a different thing and is not needed for the security contact.)
One precise action (web-based; works in a mobile browser, use "Desktop site" if the profile menu is hidden):
1. Make sure `contact.us@opsiq.solutions` is a registered Atlassian/Marketplace user: create the account at <https://id.atlassian.com/signup?application=mpac> using exactly that address (the page's error for an unregistered address is "the email address does not match any known user"), then sign in once.
2. Sign in to <https://marketplace.atlassian.com/> as the partner account holder; profile menu (top right), **Manage vendor account**, **Contacts**, **Add contact**, enter `contact.us@opsiq.solutions`, **Add**.
3. In **Contacts**, **Manage**, select that contact and add the role **Security**.
4. For AMS tickets Atlassian also requires an `ecosystem.atlassian.net` account for that person (create at that site); changes can take up to 24 hours to apply to existing tickets.
Record a dated screenshot of the saved contact list in the ledger (no credentials). The registration is not claimed until you have done this; the wording above ("Manage vendor account" / "Manage partner account") varies between Atlassian pages, so confirm the label on screen.

## 2b. Lean mailbox monitoring process (existing Gmail account and existing labels only; no spend)
Goal: an owner can show the mailbox is looked at, without treating unread counts as proof either way.
- Labels (already created): `FirstTry/Support`, `FirstTry/Security`, `FirstTry/Vulnerability-Disclosure`. Classification rule when triaging: subject or body mentioning vulnerability, CVE, exploit, disclosure → Vulnerability-Disclosure; security, incident, breach, abuse → Security; everything else → Support. Never delete, never bulk mark-as-read; leave unrelated mail untouched.
- Cadence the owner commits to (set it to what is true; nothing is published): check on each working day; Security and Vulnerability-Disclosure first. Keep a one-line log per check (date, count by label, anything outstanding) in a private note, not the repository.
- Gmail filter to add once (Settings, Filters and Blocked Addresses): `subject:(vulnerability OR CVE OR security OR disclosure)` → apply label `FirstTry/Security`, never mark as read.
- Evidence for the release record: a dated screenshot of the labelled mailbox plus one inbound and one outbound message ids (the two controlled messages already received qualify as the receipt evidence). The approval comment line `CONTACT-MONITORING-VERIFIED` (section 6) is the owner's attestation that this process is operating.
- Native Gmail reply routing (Reply-To honoured when replying from Gmail) remains an owner-side check: reply to the controlled message from the Gmail app and confirm the recipient is `contact.us@opsiq.solutions` (not `no-reply@`). Do not use the connector reply tool: it ignores Reply-To.

## 3. Forge access (authentication lane stopped)
No Forge credentials exist in the automation environment; the Atlassian connector credential does not authenticate Forge (`forge whoami` with placeholders: `UserNotFoundError`, tested once; not repeated).
Secure procedure: (1) create an Atlassian API token at id.atlassian.com (Security, API tokens) with the Forge developer account; (2) store `FORGE_EMAIL` and `FORGE_API_TOKEN` as environment secrets in the Claude environment settings, not in chat; (3) re-run the procedure below.

### Non-production deployment and cold-install procedure (run only after authentication)
Use a Jira Cloud development site and synthetic data only. Never touch the production environment or a customer site.
1. `cd atlassian/forge-app && npm ci && npm run build:gadget && forge lint`
2. `forge deploy -e development` (runtime `nodejs22.x` candidate; this is the first real validation of that runtime)
3. `forge install -e development -p Jira -s <dev-site>.atlassian.net` and confirm the scope prompt equals `read:jira-user read:jira-work storage:app`
4. Add the dashboard gadget; confirm initialisation and that no setup is required
5. Permission checks: non-admin user sees only what the product claims; evidence generation through "refresh"; confirm stored snapshot
6. Export: generate an export; confirm `metadata.schemaVersion` is `1.0`
7. Scheduled behaviour: `forge logs -e development` after the daily drift trigger fires; confirm the weekly snapshot is OFF by default
8. Upgrade: redeploy a trivial change and `forge install --upgrade`; confirm stored data persists
9. Uninstall: `forge uninstall`; confirm data removal per `docs/trust/data-retention-deletion.md`
Record each result with date and commit SHA.

## 4. Vercel preview: mobile acceptance checklist (manual visual; not developer-level verification)
Deployment: `dpl_6LFYD3fp3JxG5zARQ5cnQwZ4JKC7` (project o-ps-iq, branch `feature/opsiq-evidence-tab`, commit `3349c47b`). A provider share link exists until 2026-12-03 08:18 (connector time): generate a fresh one from the Vercel dashboard if expired; do not paste it anywhere.
On a phone: (1) open the preview, go to Home then FirstTry Evidence; (2) layout fits without horizontal scroll; (3) the analytics preference control is visible on the product page; (4) accept: control shows accepted; (5) withdraw: control shows declined and persists after reload; (6) set FirstTry and OpsIQ preferences differently and confirm each stays independent; (7) no unexpected login or redirect to another origin.
Still required from a developer browser session (NOT replaced by the manual checks): the Network tab shows no analytics request before consent and none after withdrawal, request attribution names the right product, storage keys are separate per product, console has no errors.

## 5. Hardcoded-path audit (executable code)
251 tracked files contain `/workspaces/`; 0 in `.github/workflows`. 16 are executable files in `atlassian/forge-app` (tools, scripts, one test fixture assertion). Historical audit evidence, markdown and deliberate negative-test fixtures are left unedited. Rewriting the 16 is mechanical and left for a dedicated change.

## 6. Release approval record (what strict release mode actually verifies)
`tools/release/verify_release_mode.sh --mode release|publication` does not trust repository files. It requires `--pr`, `--release-sha`, `--approval-comment-id` and `--repo` (pinned to `Firsttry-Solutions/Firsttry`) and checks GitHub itself:
- the checked-out HEAD equals `--release-sha`;
- the pull request targets `main` and is either open with head == the SHA, or merged with merge commit == the SHA;
- the approval comment belongs to THAT pull request, its author is a human account with ADMIN permission (the login is printed as `APPROVAL_IDENTITY`), and its body has the exact prose lines (code fences, HTML containers, comments and quotes are ignored) `RELEASE-APPROVE <40-hex sha>`, `CONTACT-MONITORING-VERIFIED` and (release only) `FORGE-COLD-INSTALL-VERIFIED`;
- (release only) each required workflow (Core, Marketplace Readiness, Marketplace Pack, Reviewer Demo Guard, Validate Pages) has a successful run for that exact SHA and no unfinished or unsuccessful run.
An audit decision file is optional and is NOT evidence: a self-attested `ACCEPT` proves nothing independent, so it cannot authorise anything (if supplied it must still read exactly `ACCEPT`, otherwise it blocks). `release-manual.yml` runs from `main` only. For Pages set repository variables `FT_PUBLICATION_APPROVAL_COMMENT_ID` and `FT_PUBLICATION_PR_NUMBER`; unset means blocked.
Post the approval comment only AFTER the facts are true; a different SHA needs a new comment.
Limits: the attestation lines are the admin's statement (the gate proves who made them, for which PR and SHA, with which CI results; it cannot prove the Forge install happened); workflows are matched by name and head SHA.

## 7. Historical production policy: how to establish it (needs Forge access; nothing destructive)
Do not guess which revision was deployed. Established so far from the repository only: commit `d1232b9d` changed the export schema constant 1.0 to 2.0 and phase6 `max_days` 90 to 180, and it is contained in `main` and tag `v8.20.0-marketplace-submission` (package 2.14.0). Whether that was ever LIVE is UNKNOWN until provider records are read.
With a legitimate authenticated Forge session (never paste a token in chat; store `FORGE_EMAIL` / `FORGE_API_TOKEN` as environment secrets), on the PRODUCTION environment, read-only:
1. List deployments and installations for the app (`forge deploy list --environment production`, `forge install list`; confirm exact subcommands with `forge --help`): record each deployed version number and date.
2. In the Marketplace partner view of the listing, record the published app versions and dates.
3. Map each production version to a git commit through the release tag or `package.json` version (2.14.0 / tag v8.20.0 contain `d1232b9d`; earlier versions do not). If a version at or after the commit was deployed to production, schema 2.0 / 180-day retention WAS live for that period.
4. Do not run any data-modifying command. Record the answer (with dates) in the ledger. Until then: UNKNOWN.
Note (found in the product reality check): with the storage API in use, TTL arguments are ignored, so records written by any version do not expire; the practical question is which `max_days`/schema a stored policy or export carries, not automatic deletion.
