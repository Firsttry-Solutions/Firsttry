# Alerting (LMR-03, R77): in-product inbox by default, optional external delivery behind an owner decision

Status: source and tests only. Nothing here is deployed, hosted-verified or active in the shipped build. `forge lint` and every hosted check are run by the coordinator and are not claimed here.

## 1. What ships and what does not

| Capability | Shipped build | Notes |
|---|---|---|
| In-product alert inbox | Reachable by the resolver `ft_alertInbox_v1` (LIST, ACK, STATUS) and filled by the nightly pump step `N.deliverAlerts` | No egress. No gadget panel is built (owner decision: placement), so the inbox is not visible to a customer in the UI yet. |
| Briefing delivery | In-product only (unchanged) | The briefing module is reused; its latest administrator briefing is harvested into the inbox. |
| Continuous-drift alerting | Documented no-op (unchanged) | `src/continuous-drift/alerting.ts` still sends nothing. The new `alertFromDrift` mapper accepts drift events but is not called by the shipped build. |
| External webhook / Slack / Teams delivery | NOT shipped | Needs the variant manifest, a wired adapter and the flag `ENTERPRISE_ALERT_EGRESS=ON`; all three are absent in the shipped build. |
| Shipped `manifest.yml` | Declares no `permissions.external`, no remotes, no fetch | Proven by `tests/infra/enterprise/alertingEgressVariantLmr03.test.ts`. |

## 2. Design (reuse, no duplicate engine)

* `src/domain/enterprise/alerting/model.ts`: closed event vocabulary, limits, payload builder (counts and ids only), URL validator, the manifest address list.
* `src/domain/enterprise/alerting/engine.ts`: inbox, destination configuration, outbox, dispatch with retry and dead letter, status. Ports only (key-value store, secret store, delivery, clock, environment).
* `src/domain/enterprise/alerting/sources.ts`: maps the existing briefing output, the exception-ledger escalations and drift events to alert events. It does not recompute anything and never reads the drift entity.
* `src/infra/enterprise/alertingStep.ts` (pump step `N.deliverAlerts`), `src/infra/enterprise/alertSecrets.ts` (Forge secret storage port), `src/resolvers/enterprise/modules/alerting.ts` (three resolver keys).
* Egress sender (NOT in `src/`): `variants/alerting-egress/forgeWebhookPort.ts`. Example manifest: `variants/alerting-egress/manifest.alerting-egress.example.yml`.

## 3. Default-OFF layers (all must be satisfied before any request can be made)

1. The shipped manifest declares no egress, so the platform refuses any outbound request. (Owner decision 1.)
2. No file under `src/` imports `fetch` or the variants directory (tested).
3. `scheduled.ts` passes no delivery adapter: egress state is `NO_ADAPTER`.
4. The flag `ENTERPRISE_ALERT_EGRESS` must be exactly `ON`.
5. An administrator must save a destination (licensed capability) and it must be enabled.
6. The stored URL is re-validated on every use, not only when saved.

## 4. Secrets

* The webhook URL is stored only in Forge secret storage (`ft:gov:v1:alsec:1`), never in key-value storage and never in a payload, log line, audit event or error text.
* The UI and the status resolver see a masked value only (kind, host, a short fingerprint).
* Write is administrator-only (`ft_alertConfig_v1`, class ADMIN_LICENSED, capability CONFIGURE); the resolver wrapper is the gate and no payload field can widen it.
* Save order: secret first, then configuration. If the configuration write fails the secret is deleted and read back; the result reports `secretRolledBack` truthfully.
* Config changes are optimistic (`expectedSeq`); two administrators cannot overwrite each other silently.
* Audit: `ALERT_DESTINATION_CHANGED` and `ALERT_DESTINATION_CLEARED` are mandatory audit keys; neither carries the URL.

## 5. SSRF and URL rules

https only; no userinfo, port, query, fragment, IP literal (v4, v6, decimal, hex), punycode or encoded host; the string must equal its normalised form; the host must match the fixed allowlist: Slack `hooks.slack.com` with the `/services/T../B../token` path, Teams `*.webhook.office.com` with the `/webhookb2/...` path. The generic host allowlist is EMPTY (owner decision 5). The sender uses POST only, `redirect: 'manual'` (a 3xx is a permanent failure and is never followed), never reads the response body, and reports fixed error codes only.

## 6. Payload minimisation

Slack and Teams carry one fixed-format text line; the generic kind carries counts and ids. Fields: kind, severity, count, alert id, UTC time. Never an account id, e-mail, name, project key, issue text or entity. Event refs must have a safe shape; a 24-hex account id is refused. A payload over 2048 bytes is refused before any send.

## 7. Retention, rate limits, retry, dead letter

Inbox: 500 records at most, oldest trimmed, plus the 90-day storage TTL. Outbox 7 days, dead letters 30 days. At most 30 sends per hour; an unreadable counter fails closed (no send). Five attempts with 1, 2, 4 and 8 hour back-off (a 429 honours a bounded Retry-After); an item older than 24 hours is expired to the dead letter; permanent errors go straight to the dead letter. Every failure is counted: the step returns a structured outcome (dispatch, inbox, queue, rejected, store and statistics failures) and throws a compact `ALERTING_FAILURES` summary so the pump status shows it; success is never reported over a failure.

## 8. Licence gating

The inbox is a free-floor evidence read (`EVIDENCE_ACCESS`, ADMIN). Saving a destination is paid new work (`NEW_PAID_WORK`, ADMIN_LICENSED). Clearing a destination is always allowed (`EVIDENCE_DELETION`). The pump step is `NEW_PAID_WORK`, like briefings. Tables: `licenceLapsePolicy.ts`, `docs/enterprise/ENTITLEMENT_DECISION_TABLE_R77.md` (regenerated).

## 9. Delete coverage

The family `ALERTING` (`ft:gov:v1:alr:`) and the registry row `SECRET:alert-webhook` are in the deletion coverage, the retention classes (working state), the family inventories and the run-key planner, so delete-all removes the inbox, outbox, dead letters, configuration, statistics and rate windows, and the secret. `ft_alertConfigClear_v1` removes the secret (read back to confirm), the configuration, the outbox and the dead letters on its own and reports PARTIAL with named failures. Uninstall: Forge removes app storage and secrets on uninstall; this is platform behaviour, there is no uninstall hook here, and it is NOT verified on a hosted installation.

## 10. Tests

`tests/domain/enterprise/alerting/alertingLmr03.test.ts` (engine, URL, payload, hostile cases: secret injection into every field, SSRF targets, personal-data injection, oversize payloads, storage failures, replay, cross-tenant isolation with separate worlds), `tests/runtime/alertingResolverLmr03.test.ts` (non-administrator refusal, licence gating, masking, closed payload keys), `tests/infra/enterprise/alertingStepLmr03.test.ts` (pump step, failure accounting), `tests/infra/enterprise/alertingEgressVariantLmr03.test.ts` (manifest proof, adapter against a fake fetch). The fake fetch lives in `tests/support/alerting/alertingFakes.mts`.

## 11. Activation (only after the owner decisions)

1. Replace the `permissions` block of `manifest.yml` with the one in `variants/alerting-egress/manifest.alerting-egress.example.yml` (UNVERIFIED until `forge lint`; a major version bump and administrator consent apply).
2. Move the adapter from `variants/alerting-egress/forgeWebhookPort.ts` into `src/` and pass it as `alertDelivery` (a new test must replace the no-import assertion).
3. Set `ENTERPRISE_ALERT_EGRESS=ON`; an administrator saves a destination.

## 12. OWNER DECISION LIST

1. Activate `permissions.external` (fetch.backend: `hooks.slack.com`, `*.webhook.office.com`). Consequences: major version, administrator consent screen, the Marketplace "Runs on Atlassian" eligibility must be reassessed.
2. Privacy review of the DE-26 data element (inbox, destination configuration, payload contents) before any external delivery.
3. DPA and sub-processor disclosure change: Slack and Microsoft Teams would become recipients of counts-and-ids notifications.
4. Whether to build a gadget panel for the inbox and a settings workflow for the destination (none exists; the three keys are classified in `tools/resolver_caller_classification_r76.json`).
5. Whether to allow any generic (non Slack/Teams) host; the allowlist is empty.
6. Whether continuous-drift alerting should ever feed the inbox (it stays a no-op).

## 13. Not proven

Hosted behaviour of Forge secret storage, `forge lint` acceptance of the example manifest, uninstall deletion, real Slack or Teams delivery, and any customer-visible UI. All of these are unverified.
