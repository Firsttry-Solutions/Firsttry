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

## 2. Atlassian security contact (not performed)
The Atlassian connector exposes Jira/Confluence operations only. Owner action: in the Atlassian Marketplace partner portal, set the vendor/app security contact to `contact.us@opsiq.solutions` and complete Atlassian's security requirements for the listing (security self-assessment and bug-bounty enrolment as Atlassian currently requires). The exact page names were not verified from this environment: follow the partner portal's "Security" / "Contacts" settings. Registration is not claimed complete until the portal shows it.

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
