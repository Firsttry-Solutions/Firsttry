# Data Processing Agreement

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-020  

**Effective date**: 2026-12-05

> **This DPA text should be reviewed by qualified legal counsel before reliance.**

This Data Processing Agreement ("DPA") is the data processing agreement for release 3.0.0 of the Atlassian Forge app "FirstTry: Audit Evidence for Jira" (app key `com.firsttry.audit-evidence-jira`, Atlassian Marketplace listing 3096130889). Release 3.0.0 is being prepared for the Atlassian Marketplace and is not yet available from it. Until Atlassian approves and publishes it, the release available from the Marketplace is 2.2.0, which requests no scopes and does not collect, store or export evidence.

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

Atlassian's own data processing addendum does not cover Marketplace apps. It governs the Customer's relationship with Atlassian, not with the Provider.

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
| Deletion-confirmation binding | SHA-256 hash of a random token combined with the administrator's account ID (pseudonymous; never the raw account ID) | Stored for up to 10 minutes, replaced when used |
| Governance evidence | Counts by account type, project keys and names, group names, role names, findings | Stored in the Customer's Forge storage for 90 days. These are not personal data unless the Customer has named a project, group or role after a person |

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

The Provider does not engage any sub-processor. Atlassian is the hosting platform (Forge runtime and Forge storage) and is engaged by the Customer under the Customer's own agreement with Atlassian, including Atlassian's data processing addendum and the Forge data processing terms.

If the Provider proposes to engage a sub-processor in future, it will give the Customer notice by updating the [Subprocessors](SUBPROCESSORS.md) page and through the Atlassian Marketplace listing before the engagement begins. The Customer may object by uninstalling the app. The Provider will bind any sub-processor to data protection obligations no less protective than this DPA.

---

## 10. Assistance with data subject requests

The Provider has no copy of End User Data, so it cannot respond to a data subject request directly. If the Provider receives a request from a data subject, it will direct the data subject to the Customer and will not respond on the Customer's behalf unless the Customer instructs it to. The Provider will give the Customer reasonable assistance, by providing information about how the app processes data, to help the Customer respond. A Jira administrator can delete stored evidence in the app. Requests can be sent to contact.us@opsiq.solutions.

---

## 11. Personal data breach

The Provider will notify the Customer of a personal data breach affecting End User Data without undue delay and within 48 hours of becoming aware of it. Notice will be sent to the Customer's Atlassian-visible contact for the site, or through Atlassian where no other contact is available. The notice will describe the nature of the breach, the data affected where known, and the measures taken or proposed. The Provider will give the Customer reasonable assistance with the Customer's own notification duties.

---

## 12. Deletion and return

- A Customer's Jira administrator can review and delete all stored evidence in the app at any time (typed DELETE confirmation; large histories are deleted in stages, oldest first).
- Stored evidence expires 90 days after it is written. The app refuses to read expired records, and Atlassian removes them asynchronously (documented up to 48 hours).
- Evidence packs that were already downloaded are held by the Customer and are not affected by deletion in the app. The Customer can use an evidence pack to retain a copy of its evidence. A pack contains no account IDs, names or e-mail addresses.
- On uninstall, Atlassian removes the app's storage. Soft-deleted copies and backups are kept under Atlassian's own retention policy, documented as 28 days after uninstall in Atlassian's Forge storage documentation. This is controlled by Atlassian, and the Provider cannot shorten it.
- The Provider holds no copy of End User Data to delete or return.

---

## 13. Audits and information

The Provider makes the information needed to demonstrate compliance with this DPA available in writing through this Trust Center. The Provider will answer reasonable written questions from the Customer sent to contact.us@opsiq.solutions. Because no Provider-operated system holds End User Data, an on-site audit would not give access to End User Data; the Provider and the Customer will agree on a suitable method if the Customer's regulator requires more.

---

## 14. International transfers

The Provider does not transfer End User Data out of Atlassian's platform: the app has no egress. End User Data stays in the Customer's Atlassian-hosted Forge storage, in the data-residency location of the host Jira site. Any transfer carried out by Atlassian is governed by the Customer's agreement with Atlassian.

---

## 15. CCPA service provider terms

For End User Data that is personal information under the CCPA, the Provider acts as a service provider. The Provider does not sell or share that personal information, does not retain, use or disclose it for any purpose other than providing the app to the Customer (including any commercial purpose of its own), does not retain, use or disclose it outside the direct business relationship with the Customer, and does not combine it with personal information from other sources. The Provider will inform the Customer if it can no longer meet its obligations under the CCPA.

---

## 16. Liability, precedence and changes

- Liability under this DPA is subject to the limits in the End User Terms.
- If this DPA conflicts with the End User Terms about the processing of End User Data, this DPA prevails. If it conflicts with Atlassian's terms that bind the Customer and Atlassian, those terms prevail as between the Customer and Atlassian.
- When this DPA changes, this page is updated with a new version number and effective date.

---

## Annex I. Details of processing

| Item | Detail |
|------|--------|
| Frequency | Only when a Jira administrator starts a collection, an export or a deletion |
| Data location | Customer's Atlassian-hosted Forge storage, in the data-residency location of the host Jira site |
| Retention | 90 days (not configurable) for snapshots, integrity chain entries and the history index; 10 minutes for the deletion-confirmation record |
| Sub-processors | None engaged by the Provider; Atlassian is the hosting platform (Annex III) |
| Contact | contact.us@opsiq.solutions |

---

## Annex II. Security measures

1. **Administrator authorisation.** Collection, export and deletion require the Jira global ADMINISTER permission, checked on the server with the invoking user's identity (`GET /rest/api/3/mypermissions`) on every call. Any error denies the action.
2. **Read-only Jira access.** Three scopes only: `read:jira-user`, `read:jira-work`, `storage:app`. No write access to Jira.
3. **No egress.** No remote endpoints, no third-party services, no analytics, no web triggers, no scheduled triggers. Evidence is collected only when a Jira administrator selects "Refresh now".
4. **Data minimisation.** Account IDs, names and e-mail addresses are read in memory only and are not stored, logged or exported.
5. **Storage.** Forge key-value storage in the Customer's installation, in the data-residency location of the host site. 90-day time-to-live that is not configurable; expired records are refused on read.
6. **Integrity.** Tamper-evident SHA-256 hash chain of snapshots. Evidence pack with manifest.json (SHA-256 of every file) and the verify.mjs offline verifier (Node 18 or later, no network). Verification proves integrity, not authorship; the pack is unsigned.
7. **Deletion safeguards.** Typed DELETE confirmation; staged, oldest-first deletion of large histories; the deletion-confirmation record is a one-way hash binding that is stored for 10 minutes, replaced when used, and never holds the raw account ID.
8. **Logging.** Hosted logs contain no account IDs, names or e-mail addresses. A deletion-confirmation record appears only as an 8-character hexadecimal prefix.
9. **Platform controls.** Runtime isolation, tenant isolation, encryption and infrastructure security are provided by Atlassian's Forge platform.

No certification is claimed. The app is NOT certified, NOT SOC 2 compliant and NOT cloud fortified.

---

## Annex III. Sub-processors

| Sub-processor | Engaged by Provider | Note |
|---------------|---------------------|------|
| None | Not applicable | Atlassian is the hosting platform engaged by the Customer under the Customer's own agreement with Atlassian |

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
