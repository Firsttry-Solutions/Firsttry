# Trust document publication candidate (review only)

Scope: ten pages under site/trust/ (privacy-policy, security-overview, security-contact, vulnerability-disclosure-policy, security-txt, terms-of-service, subprocessors, support [new], customer-upgrade [new], index [new Trust Center]), their site/raw/trust/*.md copies, and the contact block of site/index.html. Nothing else changes. Not published: Pages deploys on push to main (.github/workflows/deploy-pages.yml), so merge into main is the publication act and needs separate owner authorisation at an exact SHA.

Proposed public URLs (base https://firsttry-solutions.github.io/Firsttry): /trust/privacy-policy.html, /trust/security-overview.html, /trust/security-contact.html, /trust/vulnerability-disclosure-policy.html, /trust/security-txt.html, /trust/terms-of-service.html, /trust/subprocessors.html, /trust/support.html, /trust/customer-upgrade.html, /trust/index.html.

Link replacement after publication (owner edits; none executed): Forge public app privacy link /privacy/ -> /trust/privacy-policy.html; terms /legal/terms-of-service.html -> /trust/terms-of-service.html; contact /support/ -> /trust/support.html; Marketplace questionnaire publicSecurityPoliciesLink /security/ -> /trust/security-overview.html; questionnaire securityContact -> contact.us@opsiq.solutions.

Facts relied on: manifest of released 2.2.0 (via Forge GraphQL): no scopes, no storage, no egress, licensing off; staging candidate manifest scopes read:jira-user, read:jira-work, storage:app; Atlassian Forge docs on permission approval and 28-day hosted-storage retention after uninstall.

Not claimed anywhere: GDPR/CCPA compliance, DPA, data residency, certifications, deletion function, response times, bounty, legal safe harbour. No legal review has been performed; legal approval is not implied. The "proposed upgrade" statements must be re-checked against the verified staging behaviour before the upgrade is released.

Known limits: about 14 other pages under site/trust/, site/operations/ and site/procurement/ still contain firsttry.run addresses or response-time statements and are outside this candidate (they are cross-linked as not re-checked); the sidebar of unchanged pages does not list Support or the upgrade page; the page body text for 2.2.0 describes what the manifest declares, not the visible UI, which awaits the owner's screenshot.
