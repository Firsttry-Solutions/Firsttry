# Contact, monitoring and security-contact status (2026-12-03)

Intended contact: **contact.us@opsiq.solutions** (dotted). Never the undotted variant.

| Item | Status | Evidence / gap |
|---|---|---|
| Smallest safe public contact correction | **Already prepared as PR #22** (replaces the obsolete firsttry.run contact with the provisional dotted address), stacked on #14; contained in #23. Not merged, not published. A local build of #23 contains no `firsttry.run` and, by the repository's own gate, intentionally **no e-mail address** (the gate requires "contact channel being set up" until the owner verifies a channel). Publishing the address therefore needs a deliberate change to docs/CONTACTS.md, the email allowlist and the gate together (owner-reviewed). | Repository gates |
| Live Pages site | still shows five `firsttry.run` addresses (fetched 2026-12-02) | Public site |
| Marketplace listing links | `vendorLinks.supportTicketSystem` and `privacy` point to the GitHub Pages support/privacy pages, i.e. to the stale pages | Marketplace API |
| Mailbox monitoring arrangement | **Not verified.** Earlier work established that the connected mailbox receives mail for the dotted address; there is no evidence of a rota, auto-acknowledgement, escalation, or who is on call. I do not self-attest that monitoring works. | Gap |
| Role separation (support / security / privacy) | single shared mailbox | Gap |
| Security contact registration | No evidence that a security contact is registered with Atlassian (Marketplace Security Self-Assessment / Bug Bounty programme) or published as `security.txt`; the listing's `topVendor` status is "not-requested". | Gap |
| Operational ownership | owner (sole) | Not documented as a process |
| Response-time promises | **none made**; do not add any until monitoring is proven | Policy |

## Smallest actions for the owner (no engineering needed)
1. Send a test message to the dotted address from an outside account and confirm it is read by a person within a day; keep the evidence privately.
2. Decide whether the same mailbox serves support, security and privacy for the first release, and say so plainly in the policy.
3. Register the security contact in the Marketplace partner portal security programme (owner account) and add a `security.txt` to the site that hosts the product pages.
4. Then approve the one-line change set (CONTACTS.md, allowlist, gate, Marketplace listing links).
