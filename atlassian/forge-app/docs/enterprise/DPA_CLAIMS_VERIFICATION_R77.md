# DPA statements: evidence status and proposed wording (R77)

Status: UNRESOLVED for publication. The Data Processing Agreement text carried over from main (docs/trust/DATA_PROCESSING_ADDENDUM.md) is an unpublished draft. No Pages destination is approved for it. Nothing here is legal advice; each row needs owner and legal approval before any publication.

Evidence classes: RELEASED_APP (behaviour of released app versions), DEV_ONLY (development or default-off functionality), PLATFORM (Atlassian platform behaviour, to be confirmed against Atlassian's current official documentation, which was not re-fetched in this record), CONTRACT (an obligation the provider chooses to accept; not a statement of fact), UNSUPPORTED.

| Draft statement | Class | Finding | Proposed handling |
|---|---|---|---|
| Stored evidence expires 90 days after it is written; "90 days (not configurable)" | DEV_ONLY / contradicted | src/infra/retention.ts uses a 90-day default, but the enforced window is the customer setting (retentionMs/retentionTtl, R77, default-off enterprise functionality). Other stored record types are not shown to carry a TTL. "Not configurable" is wrong for the line. | Do not publish. Proposed: "Snapshot records are written with a time-to-live (default 90 days). Other stored data is kept until deleted or the app is uninstalled; see Uninstall and Data Handling." Needs per-record-type verification. |
| Atlassian removes expired records asynchronously, documented up to 48 hours | PLATFORM | Stated in src/infra/retention.ts comments as documented Atlassian behaviour. Not re-verified against the current official page in this record. | Publish only with a link to the Atlassian page after confirmation. |
| Backups/soft-deleted copies kept 28 days after uninstall | PLATFORM | Attributed to Atlassian Forge storage documentation. Not re-verified. | Same as above. |
| Provider notifies the Customer of a personal data breach within 48 hours | CONTRACT | No app behaviour supports or measures it; no incident-response process or monitored security channel evidence beyond one shared mailbox. | Owner and legal decision whether to accept the obligation. Do not state as fact. |
| 14 days Atlassian notice before a new sub-processor | PLATFORM / CONTRACT | An Atlassian commitment; not verified. | Refer to Atlassian's own terms instead of restating. |
| Provider is processor / CCPA service provider; GDPR Articles 28, 32 to 36 assistance | CONTRACT | Role allocation and legal obligations; legal review required. | Legal approval. |
| Governing law and jurisdiction follow the Atlassian standard End User Agreement | CONTRACT | Legal question. | Legal approval. |
| SHA-256 integrity hash chain is an internal consistency check, not tamper-proof | RELEASED_APP | Matches the line's verified wording. | Keep (already in the line's trust documents). |
| No certification claimed; not SOC 2, not Cloud Fortified | RELEASED_APP (negation) | Accurate negation. | Keep as negation in documents that already pass the gate. |
| Subprocessors and data flows | RELEASED_APP | The line's SUBPROCESSORS.md, DATA_FLOW.md and the generated egress facts are the authoritative factual record (egress scanner: no unverified destinations). The DPA draft's lists must be reconciled to them before any use. | Reconcile. |

Gate position: tools/claims_denylist.json is unchanged from the line. No exception is added. Any sentence that needs an exception must be approved row by row after the evidence above is established.
