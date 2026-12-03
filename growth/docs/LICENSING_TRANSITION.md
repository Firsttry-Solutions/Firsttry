# Native licensing: transition for this existing free listing (prepared, NOT activated)

## What the official documentation says (developer.atlassian.com, read 2026-12-03)
- **Payment-model changes** (pricing-payment-and-billing): "Free to Paid via Atlassian" **cannot be changed by editing the listing's pricing field**. The documented fix is to "release a new version with this change in place" and, for Forge apps, add `app.licensing.enabled` to `manifest.yml`. (The earlier "conflict" was between the pricing-field rule and this release rule: they are consistent.)
- **Forge licensing** (listing-forge-apps): enabling needs the manifest attribute and a production deploy. Existing installations of a previously free Forge app are treated as **unlicensed until the site admin subscribes in the Admin Hub**. Atlassian recommends a deprecation policy, a grace period keeping existing features free, and gating only new features behind a licence. `license.active` is available in the context; non-production licence states can be simulated with `forge install --license active|inactive|trial`. Production installs of paid apps are billed (including the developer's own), so test only in development/staging. Production installs are blocked until the listing is approved.
- Versioning: licensing changes are major (admin consent required) per the Forge versions page.

## Not documented / needs Atlassian clarification
Whether an existing public free listing keeps its current installs' access automatically through the transition, the approval turnaround for converting this specific listing, and how "unlicensed" existing installs behave for features that stay free (documentation says they remain usable only if the app chooses not to gate them). Questions for the Marketplace partner support request (to be submitted by the owner through the partner portal; not submitted): (1) confirm the supported route for converting an existing free Forge listing to Paid via Atlassian; (2) confirm treatment of existing free installations and the consent flow; (3) confirm whether a new version/listing review is required and the typical timing; (4) confirm free-tier/small-site options within Standard edition.

## Proposed design (preserves current customers)
1. Keep every capability that exists today free for existing installations; implement `license.active` gating only for **new** capabilities.
2. Candidate paid capabilities (not yet built, to be decided by demand evidence): scheduled automatic rechecks, longer history, multi-site comparison. None is built now.
3. Use Marketplace-native trial and Standard edition; no external billing, no duplicate app, no custom licence server.
4. Test all states in development with `forge install --license ...`; production deployment only after owner approval and listing approval.
5. Communicate a deprecation/grace policy before release.

## Status
NOT READY and NOT ACTIVATED. Blocking: demand evidence for any paid feature, Atlassian clarification, owner approval, existing-customer communication.
