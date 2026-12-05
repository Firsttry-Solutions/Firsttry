# Logging and Monitoring

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-OPS-010  

This document describes release 3.0.0, which is being prepared for the Atlassian Marketplace and is not yet available from it. Until Atlassian approves and publishes it, the release available from the Marketplace is 2.2.0, which requests no scopes and does not collect, store or export evidence.

---

## 1. Application logging

The app writes logs on the Atlassian Forge platform. The hosted logs contain no account IDs, display names or e-mail addresses. A deletion-confirmation record is referenced in logs only by an 8-character hexadecimal prefix.

---

## 2. Evidence integrity record

Each snapshot is registered in a tamper-evident SHA-256 hash chain in the customer's Forge storage. The chain is described in the [Ledger Crypto Spec](../trust/LEDGER_CRYPTO_SPEC.md). Chain entries, snapshots and the history index carry a 90-day time-to-live.

---

## 3. Visibility for customers

Jira administrators see the evidence summary in the app. The evidence pack and its offline verifier allow a customer to check the integrity of exported evidence.

---

## 4. Errors

The app fails closed. If an authorisation check fails or returns an error, the action is denied. If a collection or export cannot complete, the app reports the failure.

---

## 5. Retention of logs

Platform logs are retained by Atlassian under Atlassian's policies. FirstTry Solutions does not export logs to any other system, because the app has no egress.

---

## 6. Monitoring by FirstTry Solutions

FirstTry Solutions does not receive customer data or telemetry from the app, because the app has no egress and no analytics. Issues are learned about through support e-mail and through Atlassian.

---

## References

- [Incident Response Plan](INCIDENT_RESPONSE_PLAN.md)
- [Ledger Crypto Spec](../trust/LEDGER_CRYPTO_SPEC.md)
- [Privacy Policy](../trust/PRIVACY_POLICY.md)
