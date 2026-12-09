# Subprocessors

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual (Interim updates when Atlassian publishes a material subprocessor change that affects Forge)
**Doc ID**: FT-TRUST-005  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## FirstTry Solutions sub-processors

FirstTry Solutions engages one sub-processor, Atlassian, for the Atlassian Forge platform on which the app runs. FirstTry Solutions does not engage any other sub-processor, has not selected any other external service to process customer data, and the app calls no third-party service. The app has no egress; that does not mean that Atlassian or its own sub-processors are not involved in processing.

| Party | Role | Engaged by | Processing |
|-------|------|------------|------------|
| Atlassian Pty Ltd (ABN 53 102 443 916) | Sub-processor: Forge runtime and Forge storage | FirstTry Solutions, under the Atlassian Forge Data Processing Addendum (section 1.2(a): Atlassian acts as processor or sub-processor of the Forge developer) | Hosting and running the app in the customer's installation, in the data-residency location of the host Jira site |
| Atlassian's own sub-processors | Sub-processors of Atlassian | Atlassian, under section 1.9 of the Forge Data Processing Addendum | As described in Atlassian's list |

Customers use Atlassian Jira Cloud under their own agreements with Atlassian. Those agreements are separate from the Forge Data Processing Addendum, which is between FirstTry Solutions and Atlassian ([Forge DPA](https://developer.atlassian.com/platform/forge/resources/Forge-Data-Processing-Addendum.pdf)).

---

## Cloudflare

Cloudflare is not a FirstTry Solutions sub-processor of customer data. In release 3.0.0 (source 4628a279) and in the unreleased candidate 8c (02274e04) the app manifest declares no external (egress) permissions, and the app source contains no Cloudflare, R2 or S3 endpoint. The public documentation site is served from GitHub Pages, not from Cloudflare, and holds no customer data. Atlassian's own sub-processors are listed by Atlassian only; FirstTry Solutions does not state which providers appear on that list.

Separately, the repository contains an optional benchmark-archive uploader for the author's own performance benchmark files that can target an S3-compatible bucket, including Cloudflare R2. It is not part of the Forge app and receives no data from the app or from customers.

---

## Atlassian's own sub-processors

Atlassian publishes its list of sub-processors at [https://www.atlassian.com/legal/sub-processors](https://www.atlassian.com/legal/sub-processors). FirstTry Solutions does not control that list and does not keep a separate copy. Under section 1.9 of the Forge Data Processing Addendum, Atlassian must bind each sub-processor by written agreement and remains liable to FirstTry Solutions if a sub-processor fails to meet its data protection obligations.

---

## International transfers

Atlassian and its sub-processors may process personal data in countries other than the customer's. Locations are described in [Atlassian's Data Transfer Impact Assessment](https://www.atlassian.com/legal/data-transfer-impact-assessment). Section 1.6 of the Forge Data Processing Addendum applies the standard contractual clauses to Restricted Transfers where required, and Atlassian states that it participates in the EU-U.S. Data Privacy Framework. See section 14 of the [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md).

---

## Authorisation, changes and objection

Customers give general written authorisation to the use of Atlassian and Atlassian's sub-processors when the Data Processing Agreement applies to them (section 9 of that agreement). FirstTry Solutions will subscribe to Atlassian's notifications of new sub-processors and will update this page and give notice through the Atlassian Marketplace listing as soon as reasonably practicable after it receives Atlassian's notice. A customer may object in writing on reasonable grounds relating to data protection; FirstTry Solutions will consider it in good faith and, where the grounds are reasonable, raise it with Atlassian within Atlassian's notice period. FirstTry Solutions cannot promise the outcome, and a customer that does not accept a change may uninstall the app.

If FirstTry Solutions proposes to engage any other sub-processor, it will update this page and the Data Processing Agreement and give notice through the Marketplace listing before the engagement begins.

---

## Contact

Questions about sub-processors: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

---

## References

- [Forge Platform Dependency](FORGE_PLATFORM_DEPENDENCY.md)
- [Privacy Policy](PRIVACY_POLICY.md)
- [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md)
- [Atlassian sub-processor list](https://www.atlassian.com/legal/sub-processors) (external link)
- [Atlassian Forge Data Processing Addendum](https://developer.atlassian.com/platform/forge/resources/Forge-Data-Processing-Addendum.pdf) (external link)
