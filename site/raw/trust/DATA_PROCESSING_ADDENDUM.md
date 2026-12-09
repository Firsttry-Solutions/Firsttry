# Data Processing Agreement

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-09  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-020  

**Effective date**: 2026-12-05

> **This DPA text should be reviewed by qualified legal counsel before reliance.**

This Data Processing Agreement ("DPA") is the data processing agreement for release 3.0.0 of the Atlassian Forge app "FirstTry: Audit Evidence for Jira" (app key `com.firsttry.audit-evidence-jira`, Atlassian Marketplace listing 3096130889). Release 3.0.0 was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## 1. Parties and terms

- **Customer**: the Atlassian customer that orders, installs or enables the app on its Jira site.
- **Provider**: Arnab Poddar, an individual trading under the unregistered personal trading name FirstTry Solutions. FirstTry Solutions is not a company, partnership or other separate legal entity. It is the Atlassian Marketplace partner shown on the app's Marketplace listing (vendor ID 971245818). The address shown in the Marketplace partner profile is the business address of the publisher. Governing law and jurisdiction are those of the Atlassian standard End User Agreement that applies to the installed version of the app (its default provisions).
- **End User Terms**: the end user terms that apply to the installed version of the app. Customers are bound to the End User Terms when they order, install or enable the app (Atlassian Marketplace Terms of Use, section 3.1). These are either Atlassian's standard End User Agreement for Marketplace apps, customised by the Provider-Specific Terms selected for that app version on the Marketplace listing, or end user terms that the Provider links itself.
- **End User Data**: personal data that the app accesses in the Customer's Jira site on the Customer's behalf.
- **Data Protection Law**: Regulation (EU) 2016/679 (GDPR), the UK GDPR and the Data Protection Act 2018, the California Consumer Privacy Act as amended by the California Privacy Rights Act (CCPA), and other data protection law that applies to the processing.

---

## 2. When this DPA applies

Publishing this page does not by itself create an agreement. This DPA forms part of the agreement between the Customer and the Provider only when it is referenced by the End User Terms that apply to the installed version of the app. That reference can be made through the Provider-Specific Terms attached to the Atlassian standard End User Agreement for the app version, or through the Provider's own End User Terms.

- This DPA applies to a Customer once the End User Terms for the installed app version incorporate it.
- The Links tab of the Marketplace listing version shows which terms apply to that version, and customers see links to those terms at installation.
- If the version shown to you does not reference this DPA, contact contact.us@opsiq.solutions to have this DPA concluded with you.
- This page does not claim that this DPA applies to a Customer earlier than that.

Atlassian's own data processing addendum for Jira Cloud does not cover Marketplace apps. It governs the Customer's relationship with Atlassian, not with the Provider. The Provider's relationship with Atlassian for the Forge platform is described in section 9.

---

## 3. Subject matter, duration, nature and purpose

| Item | Description |
|------|-------------|
| Subject matter | Processing of End User Data by the app to produce access-governance evidence for the Customer's Jira administrators |
| Duration | For as long as the app is installed on the Customer's Jira site, plus the retention periods in section 12 |
| Nature | Reading Jira data through the Jira API in memory during an evidence collection; storing derived evidence in the Customer's Forge storage; producing evidence packs; deleting stored evidence |
| Purpose | Providing the app to the Customer as described in the End User Terms and the app's documentation |

---

## 4. Categories of data and data subjects

**Data subjects**: the Customer's Jira users (employees, contractors and other people who hold a Jira account on the Customer's site), and the Jira administrators who use the app.

| Category | Data | Handling |
|----------|------|----------|
| Jira user account data | Account ID, display name, e-mail address, account type | Read in memory only during an administrator-initiated evidence collection. Not stored, not logged, not exported |
| Deletion-confirmation binding | SHA-256 hash of a random token combined with the administrator's account ID (pseudonymous personal data; never the raw account ID) | Stored with a 10-minute expiry that the app enforces itself (an expired or used record is refused). It is replaced when used. Atlassian removes expired records asynchronously, documented up to 48 hours, so a record can remain physically present after it has expired |
| Governance evidence | Counts by account type, project keys and names, group names, role names, findings | Stored in the Customer's Forge storage for 90 days. These names are defined by the Customer, not read from Jira user profiles. They can contain personal information if the Customer has named a project, group or role after a person or included a person's name, and the app cannot detect that. Raw Jira user names, e-mail addresses and account IDs are not stored |

No special categories of personal data are intended to be processed.

---

## 5. Roles

The Customer is the controller of End User Data, or a processor acting on instructions of its own controller. The Provider is a processor, and for CCPA purposes a service provider, of the Customer for End User Data accessed through the app.

---

## 6. Documented instructions

The Provider processes End User Data only on the Customer's documented instructions, which are: this DPA, the End User Terms, and the actions that the Customer's Jira administrators take in the app (selecting "Refresh now", exporting an evidence pack, deleting stored evidence). The app has no scheduled or remote triggers, so it performs no processing that an administrator did not start.

If the Provider becomes aware that an instruction infringes Data Protection Law, it will inform the Customer.

---

## 7. Confidentiality

The Provider ensures that persons authorised to process End User Data are bound by confidentiality obligations. The Provider has no copy of End User Data and no access path to it outside the Customer's own installation.

---

## 8. Security measures

The Provider implements the technical and organisational measures in Annex II.

---

## 9. Sub-processors

**Atlassian as the Provider's sub-processor.** The Provider engages Atlassian Pty Ltd (ABN 53 102 443 916) to host and run the app on the Atlassian Forge platform (Forge runtime and Forge storage). Where Atlassian processes End User Data on the Provider's behalf in doing so, Atlassian acts as a processor or sub-processor of the Provider under section 1.2(a) of the [Atlassian Forge Data Processing Addendum](https://developer.atlassian.com/platform/forge/resources/Forge-Data-Processing-Addendum.pdf) (the "Forge DPA"). As the Customer's processor, the Provider therefore treats Atlassian as its sub-processor for that processing. The Forge DPA is an agreement between the Provider, as a Forge developer, and Atlassian; the Customer is not a party to it. The Customer's own agreements with Atlassian for Jira Cloud are separate and are not affected.

**Atlassian's own sub-processors.** Under section 1.9 of the Forge DPA, the Provider consents to Atlassian engaging sub-processors, provided that Atlassian keeps an up-to-date list at [https://www.atlassian.com/legal/sub-processors](https://www.atlassian.com/legal/sub-processors) with a mechanism to subscribe to notice of new sub-processors, enters into a written agreement with each sub-processor that requires it to protect End User Personal Data to the standard of the Forge DPA, and remains liable to the Provider if a sub-processor fails to meet its data protection obligations. The Provider does not control that list and does not keep a copy of it.

**Authorisation.** The Customer gives the Provider general written authorisation to use Atlassian as a sub-processor on these terms, including Atlassian's engagement of its own sub-processors under section 1.9 of the Forge DPA. Nothing in this section limits the Provider's responsibility to the Customer under Article 28(4) GDPR.

**No other sub-processor.** The Provider does not engage any other sub-processor and has not selected any other external service to process End User Data. The app has no egress and calls no third-party service. The absence of egress does not mean that no sub-processor or international transfer is involved: processing by Atlassian and its sub-processors takes place on Atlassian's platform and is described in Atlassian's documents.

**Changes and objection.** The Provider will subscribe to Atlassian's notifications of new sub-processors and will inform the Customer of a change that it learns of by updating the [Subprocessors](SUBPROCESSORS.md) page and through the Atlassian Marketplace listing as soon as reasonably practicable after it receives Atlassian's notice. Atlassian's notice to the Provider is given at least 14 days before a new sub-processor may process End User Personal Data. The Customer may object in writing to contact.us@opsiq.solutions on reasonable grounds relating to data protection. The Provider will consider the objection in good faith and, where the grounds are reasonable, will raise it with Atlassian within Atlassian's notice period. The Provider cannot promise the outcome: under section 1.9 of the Forge DPA the objection right belongs to the Provider and, if the matter is not resolved, Atlassian's contractual remedy is termination of the Forge terms. If the Customer does not accept a change, it may stop the processing by uninstalling the app.

---

## 10.---

## 10. Assistance with data subject requests, security, impact assessments and consultations

The Provider has no copy of End User Data, so it cannot respond to a data subject request directly. If the Provider receives a request from a data subject, it will direct the data subject to the Customer and will not respond on the Customer's behalf unless the Customer instructs it to. The Provider will give the Customer reasonable assistance, by providing information about how the app processes data, to help the Customer respond. A Jira administrator can delete stored evidence in the app. Requests can be sent to contact.us@opsiq.solutions.

Taking into account the nature of the processing and the information available to the Provider, the Provider will assist the Customer in ensuring compliance with its obligations under Articles 32 to 36 GDPR (and the equivalent provisions of the other Data Protection Law). In particular, the Provider will (a) describe the security measures in Annex II and keep that description accurate (Article 32); (b) assist with personal data breaches as set out in section 11 (Articles 33 and 34); and (c) provide, on written request, the information about the app's processing that the Customer reasonably needs for a data protection impact assessment and for any prior consultation with a supervisory authority (Articles 35 and 36). The Provider has no access to the Customer's installation data, so its assistance consists of information about how the app processes data; the Customer remains responsible for carrying out the assessment and any consultation.

---

## 11. Personal data breach

The Provider will notify the Customer of a personal data breach affecting End User Data without undue delay and within 48 hours of becoming aware of it. Notice will be sent to the Customer's Atlassian-visible contact for the site, or through Atlassian where no other contact is available. The notice will describe the nature of the breach, the data affected where known, and the measures taken or proposed. The Provider will give the Customer assistance with the Customer's own notification duties to the supervisory authority and to data subjects (Articles 33 and 34 GDPR), within the information available to the Provider.

---

## 12. Deletion and return

- In release 3.0.0 a Customer's Jira administrator can use the in-app delete tool at any time to remove the stored evidence snapshots and integrity chain records (typed DELETE confirmation; large histories are deleted in stages, oldest first). In release 3.0.0 the delete tool does not remove every record the app stores: some operational and derived records (for example status snapshots, trust snapshot records, the installation identifier and first-snapshot metadata) can remain even though the tool reports success. A correction is in preparation; it is not released and is not yet verified on a live site. The tool does not issue a signed deletion receipt, and its on-screen result is not proof that no record remains. Release 2.2.0 does not collect audit evidence and does not include the delete tool.
- Stored evidence expires 90 days after it is written. The app refuses to read expired records, and Atlassian removes them asynchronously (documented up to 48 hours).
- Evidence packs that were already downloaded are held by the Customer and are not affected by deletion in the app. The Customer can use an evidence pack to retain a copy of its evidence. A pack contains no account IDs, names or e-mail addresses.
- On uninstall, Atlassian removes the app's storage. Soft-deleted copies and backups are kept under Atlassian's own retention policy, documented as 28 days after uninstall in Atlassian's Forge storage documentation. This is controlled by Atlassian, and the Provider cannot shorten it.
- **Customer's choice at termination.** When the provision of the app ends, the Customer chooses whether stored evidence is deleted or returned, and the Provider will act on that choice within the limits of what the app can do. To have it returned, the Customer's Jira administrator exports an evidence pack before uninstalling; the pack contains the derived evidence only, because the app does not store raw Jira user data. To have it deleted, the administrator uses the in-app delete tool (within the limits stated above) and, or, uninstalls the app. On request, the Provider will confirm in writing that it holds no copy of End User Data. The Provider does not retain End User Data after termination unless applicable law requires it to; the platform retention described above is controlled by Atlassian.
- The Provider holds no copy of End User Data to delete or return, and has no means of exporting or deleting data in the Customer's installation itself.

---

## 13. Audits and information

The Provider makes available to the Customer all information necessary to demonstrate compliance with this DPA and with Article 28 GDPR, and allows for and contributes to audits, including inspections, conducted by the Customer or by an auditor mandated by the Customer. Audits are subject to reasonable written notice, confidentiality obligations and the protection of other customers' information. The Provider makes this information available in writing through this Trust Center and will answer written questions sent to contact.us@opsiq.solutions. Because no Provider-operated system holds End User Data, an inspection of the Provider's premises would not give access to End User Data; the Provider and the Customer will agree on a suitable method of audit and inspection, and this paragraph does not limit any audit or inspection right of the Customer, its auditor or a supervisory authority under Data Protection Law. The Provider will inform the Customer if it considers that an audit instruction infringes Data Protection Law.

---

## 14. International transfers

The Provider does not itself transfer End User Data and does not receive a copy of it, and the app has no egress. This does not mean that no international transfer takes place. End User Data is stored in the Customer's Atlassian-hosted Forge storage, in the data-residency location of the host Jira site, and is processed on Atlassian's platform. Atlassian and its sub-processors may process personal data in other countries; the locations are described in [Atlassian's Data Transfer Impact Assessment](https://www.atlassian.com/legal/data-transfer-impact-assessment) and in Atlassian's sub-processor list (https://www.atlassian.com/legal/sub-processors).

For transfers between the Provider and Atlassian that are Restricted Transfers, section 1.6 of the Forge DPA applies the standard contractual clauses (including the UK Addendum and the Swiss modifications) where the applicable data protection law requires appropriate safeguards. Atlassian also states that it participates in and certifies compliance with the EU-U.S. Data Privacy Framework. These are Atlassian's arrangements, and the Provider does not control them. Any transfer in connection with the Customer's own Jira Cloud agreements with Atlassian is governed by those agreements.

---

## 15. CCPA service provider terms

For End User Data that is personal information under the CCPA, the Provider acts as a service provider. The Provider does not sell or share that personal information, does not retain, use or disclose it for any purpose other than providing the app to the Customer (including any commercial purpose of its own), does not retain, use or disclose it outside the direct business relationship with the Customer, and does not combine it with personal information from other sources. The Provider will inform the Customer if it can no longer meet its obligations under the CCPA.

---

## 16. Liability, precedence and changes

- Liability under this DPA is subject to the limits in the End User Terms, except to the extent that Data Protection Law does not allow liability to be limited or a data subject's rights to be restricted.
- If this DPA conflicts with the End User Terms about the processing of End User Data, this DPA prevails. If it conflicts with Atlassian's terms that bind the Customer and Atlassian, those terms prevail as between the Customer and Atlassian.
- Nothing in this DPA or in the End User Terms reduces an obligation that Data Protection Law imposes on the Provider as a processor, or the rights of data subjects. Where Data Protection Law requires a stricter obligation than this DPA states, the stricter obligation applies.
- When this DPA changes, this page is updated with a new version number and effective date.

---

## Annex I. Details of processing

| Item | Detail |
|------|--------|
| Frequency | Only when a Jira administrator starts a collection, an export or a deletion |
| Data location | Customer's Atlassian-hosted Forge storage, in the data-residency location of the host Jira site |
| Retention | 90 days (not configurable) for snapshots, integrity chain entries and the history index; 10 minutes (logical expiry, enforced by the app) for the deletion-confirmation record, which Atlassian removes physically and asynchronously, documented up to 48 hours |
| Sub-processors | Atlassian (Forge platform) under the Forge DPA, and Atlassian's own sub-processors under section 1.9 of the Forge DPA; no other sub-processor (Annex III) |
| Contact | contact.us@opsiq.solutions |

---

## Annex II. Security measures

1. **Administrator authorisation.** Collection, export and deletion require the Jira global ADMINISTER permission, checked on the server with the invoking user's identity (`GET /rest/api/3/mypermissions`) on every call. Any error denies the action.
2. **Read-only Jira access.** Three scopes only: `read:jira-user`, `read:jira-work`, `storage:app`. No write access to Jira.
3. **No egress.** No remote endpoints, no third-party services, no analytics, no web triggers, no scheduled triggers. Evidence is collected only when a Jira administrator selects "Refresh now".
4. **Data minimisation.** Account IDs, names and e-mail addresses of Jira users are read in memory only and are not stored, logged or exported. The one stored value derived from an account ID is the pseudonymous deletion-confirmation binding (item 7).
5. **Storage.** Forge key-value storage in the Customer's installation, in the data-residency location of the host site. 90-day time-to-live that is not configurable; expired records are refused on read.
6. **Integrity.** SHA-256 hash chain of snapshots (content digests stored by the app; not a signature). Evidence pack with manifest.json (SHA-256 of every file) and the verify.mjs offline verifier (Node 18 or later, no network). Verification proves integrity, not authorship; the pack is unsigned.
7. **Deletion safeguards.** Typed DELETE confirmation; staged, oldest-first deletion of large histories; the deletion-confirmation record is a one-way hash binding of a random token and the administrator's account ID. It expires after 10 minutes (the app enforces this itself), is replaced when used, and never holds the raw account ID or the token. Atlassian removes expired records asynchronously (documented up to 48 hours).
8. **Logging.** Hosted logs contain no account IDs, names or e-mail addresses. A deletion-confirmation record appears only as an 8-character hexadecimal prefix.
9. **Platform controls.** Runtime isolation, tenant isolation, encryption and infrastructure security are provided by Atlassian's Forge platform.

No certification is claimed. The app is NOT certified, NOT SOC 2 compliant and NOT cloud fortified.

---

## Annex III. Sub-processors

| Sub-processor | Engaged by | Processing | Terms |
|---------------|------------|------------|-------|
| Atlassian Pty Ltd (ABN 53 102 443 916) | The Provider | Hosting and running the app: Forge runtime and Forge storage in the Customer's installation, in the data-residency location of the host Jira site | Forge DPA, section 1.2(a) (Atlassian as processor or sub-processor of the Provider) |
| Atlassian's own sub-processors | Atlassian | As described in Atlassian's list (https://www.atlassian.com/legal/sub-processors) | Forge DPA, section 1.9; the Provider does not control the list |

No other sub-processor is engaged by the Provider.

---

## Contact

[contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

---

## References

- [Privacy Policy](PRIVACY_POLICY.md)
- [Subprocessors](SUBPROCESSORS.md)
- [Security](SECURITY_OVERVIEW.md)
- [Terms of Service](TERMS_OF_SERVICE.md)
- [Uninstall and Deletion](UNINSTALL_DELETION.md)
