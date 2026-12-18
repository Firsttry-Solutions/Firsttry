# FirstTry — Audit Evidence Snapshot for Jira

FirstTry is an Atlassian Forge app (a Jira dashboard gadget). A Jira administrator runs an access review that counts users and projects and lists members of the group `jira-administrators`; the app stores the result in its own Forge storage and the administrator can export it. The app is **read-only** towards Jira: it has no Jira write scope. It does not determine or state whether a site is compliant with any standard. See [atlassian/forge-app/README.md](atlassian/forge-app/README.md) for what the code does today.

---

## 🚀 Start Here

**New to FirstTry?** See [docs/index.md](docs/index.md) for a quick introduction and the full documentation index.

---

## 📁 Repository Structure

| Directory | Purpose |
|-----------|---------|
| [`atlassian/forge-app/`](atlassian/forge-app/) | Forge app source code, tests, and build (development / capability-recovery build; built by CI) |
| [`docs/`](docs/) | Public documentation (Jekyll site) |
| [`FirstTry---Audit-Evidence-for-Jira/`](FirstTry---Audit-Evidence-for-Jira/) | Frozen historical copy of an earlier Forge app tree (same app ID in its manifest). **Prohibited as a deployment source**: do not build, deploy or install from it; see [FROZEN_HISTORICAL_NOTICE.md](FirstTry---Audit-Evidence-for-Jira/FROZEN_HISTORICAL_NOTICE.md) and [SUPERSEDED_DEPLOYMENT_INSTRUCTIONS.md](FirstTry---Audit-Evidence-for-Jira/SUPERSEDED_DEPLOYMENT_INSTRUCTIONS.md). Preserved unchanged as evidence |

---

## 🔒 Security & Compliance

- **[SECURITY.md](SECURITY.md)** — Vulnerability disclosure policy and security model
- **[docs/security.md](docs/security.md)** — Security overview and controls summary
- **[docs/privacy.md](docs/privacy.md)** — Data handling, retention, and privacy policy
- **[docs/terms.md](docs/terms.md)** — Terms of service
- **[atlassian/forge-app/legal/PRIVACY_POLICY.md](atlassian/forge-app/legal/PRIVACY_POLICY.md)** — Forge-specific privacy policy
- **[atlassian/forge-app/legal/TERMS_OF_USE.md](atlassian/forge-app/legal/TERMS_OF_USE.md)** — Forge-specific terms of use

---

## 📋 Marketplace & Reviewer Documentation

- **[atlassian/forge-app/audit/REVIEWER_READY_REPORT.md](atlassian/forge-app/audit/REVIEWER_READY_REPORT.md)** — Historical engineering report; it may not describe current behaviour
- **[atlassian/forge-app/marketplace/LISTING_COPY.md](atlassian/forge-app/marketplace/LISTING_COPY.md)** — Listing copy matching the forge-app build
- **[atlassian/forge-app/docs/README.md](atlassian/forge-app/docs/README.md)** — Forge-app documentation index

> **Historical engineering records.** The phase, delivery, completion, verification and summary reports under `atlassian/forge-app/` (for example `PHASE_*`, `*_COMPLETE*`, `*_SUMMARY*`, `audit/`) may not describe current behaviour. They are not a source of truth for customers or reviewers. Privacy, terms, support and similar legal texts are under owner review and have not all been reconciled with the code.
- **[atlassian/forge-app/docs/operations/SUPPORT_POLICY.md](atlassian/forge-app/docs/operations/SUPPORT_POLICY.md)** — Support policy and escalation paths
- **[docs/support.md](docs/support.md)** — Customer support overview

---

## 📊 Versioning

- **[docs/versioning.md](docs/versioning.md)** — Version policy (Marketplace Version vs. internal deploy counter)
- **[FirstTry---Audit-Evidence-for-Jira/VERSIONING.md](FirstTry---Audit-Evidence-for-Jira/VERSIONING.md)** — Versioning audit evidence *(legacy copy — historical only)*
- **[CHANGELOG.md](CHANGELOG.md)** — Release history

---

## 🛠 Development

- **[CONTRIBUTING.md](CONTRIBUTING.md)** — How to contribute
- **[DEVELOPING.md](DEVELOPING.md)** — Local development setup
- **[LICENSE](LICENSE)** — License terms

---

## 📝 Documentation Principles

FirstTry documentation aims to follow these principles; the claims ledgers kept with the engineering records list where it has not yet done so:

1. **Explicit over Implicit** — We document what we do AND what we don't do
2. **Evidence-Backed Claims** — Every claim is anchored to code, tests, or Forge platform capabilities
3. **No False Promises** — We avoid overstated terms without proof
4. **Reviewer-Ready** — Docs are structured for marketplace, security, and compliance reviews
5. **Tenant Isolation First** — We explicitly call out Forge platform boundaries vs. FirstTry scope

---

## 📞 Contact

- **General**: contact@firsttry.run
- **Security**: security.contact@firsttry.run
- **Support**: See [atlassian/forge-app/docs/operations/SUPPORT_POLICY.md](atlassian/forge-app/docs/operations/SUPPORT_POLICY.md)

---

**Marketplace Version**: 2.0.0 (as recorded in earlier documentation; unverified) | **Status**: Not verified as Marketplace-ready. Mock-integration tests only; no live-Jira run or customer validation of the forge-app build is recorded. | **Maintained By**: FirstTry / Arnab Poddar
