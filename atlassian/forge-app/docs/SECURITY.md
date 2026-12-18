# Security Policy

> **Status (2026-12-02): design intent, not a commitment.** FirstTry publishes one provisional shared contact (see `docs/CONTACTS.md`). Any other contact address in this document is not verified or monitored. No response-time, availability, support-hours, uptime or service-level commitment is made. The app's own code schedules no retention-based deletion; snapshot and run records are written with a 90-day TTL argument that the storage API version in use ignores (per its type signature), so stored records do not currently expire and no automatic expiry is provided. No compliance certification or attestation is claimed. Where this document says otherwise, this note governs.

**Effective Date**: January 2026  
**Version**: 1.0

---

## 1. Security Contact

For reporting security vulnerabilities or concerns:

- **Email**: *general contact channel being set up*
- **Response time**: Best effort, no guaranteed response time (see [SUPPORT.md](SUPPORT.md))
- **Do NOT** post security issues publicly or file GitHub issues for vulnerabilities

---

## 2. Vulnerability Disclosure Process

### How to Report

1. Email security contact (see section 1)
2. Include:
   - **Description**: What is the vulnerability?
   - **Severity**: How serious is it? (Critical/High/Medium/Low)
   - **Steps to reproduce**: How can we verify it?
   - **Impact**: What could an attacker do?
   - **Suggested fix**: Do you have a remediation idea?

### Our Response

1. **Acknowledgement**: We aim to acknowledge receipt on a best-effort basis; no acknowledgement time is guaranteed
2. **Investigation**: We will verify and assess the issue; no investigation time is guaranteed
3. **Fix**: We will develop and test a patch; no fix time is guaranteed
4. **Release**: We will release the fix and credit the reporter (if requested)
5. **Disclosure timeline**: agreed with the reporter case by case; no fixed timeline is guaranteed

Separately, FirstTry has internal calendar-hour obligations toward Atlassian for security incidents (notice within 24 hours, updates every 6 hours); see [SUPPORT.md](SUPPORT.md) Part B. Those are not promises to reporters or customers.

### Responsible Disclosure

We ask that you:
- **Do NOT** disclose the vulnerability publicly until we've released a fix
- **Do NOT** exploit the vulnerability beyond demonstrating it exists
- **Do NOT** access data beyond what's necessary to verify the issue
- **Allow time** for us to fix the issue before disclosure (90 days maximum)

---

## 3. Supported Versions

| Version | Status | Security Support |
|---------|--------|------------------|
| 1.x+ | Active | ✅ Yes |
| < 1.0 | Deprecated | ❌ No |

**Recommendation**: Always keep this app updated to the latest version.

---

## 4. Security Best Practices

### For Users

- **Keep Jira updated**: Security patches are released regularly
- **Use strong passwords**: Your Jira password protects your account
- **Enable 2FA**: If your workspace supports it, enable two-factor authentication
- **Review permissions**: Ensure only authorized users have access to the app
- **Report suspicious activity**: If you see unusual behavior, contact support

### For Administrators

- **Audit app permissions**: This app requests minimal permissions (read-only access)
- **Monitor usage**: Check who is accessing the dashboard and when
- **Update regularly**: Deploy new versions as they become available
- **Backup snapshots**: Export and archive important snapshot records

---

## 5. Known Security Considerations

### Read-Only Access
- This app is read-only and cannot modify Jira data
- No authentication credentials are stored by this app
- All actions are logged by Jira (audit trail available)

### Data In Transit
- All communication is encrypted (TLS 1.2+)
- Requests are authenticated via Forge's OAuth bridge
- No unencrypted data is transmitted

### Data At Rest
- Session data is not persisted (cleared when tab closes)
- No sensitive data is stored in browser local storage
- Jira handles all persistent data storage

---

## 6. Incident Response Summary

If a security issue affects this app:

1. **We will investigate** the root cause and impact
2. **We will notify users** via:
   - In-app notifications (if possible)
   - Email to workspace admins
   - Security advisory (for critical issues)
3. **We will release a fix** as quickly as possible
4. **We will document lessons learned** in post-incident reviews

---

## 7. Compliance

This app complies with:
- **Atlassian App Marketplace security requirements**
- **GDPR** (General Data Protection Regulation)
- **SOC 2** principles (in development; contact support for audit reports)

---

## 8. Questions?

For security questions (non-vulnerability):
- Email: *general contact channel being set up*
- See also: Privacy Policy (docs/PRIVACY_POLICY.md)

---

**Last Updated**: January 2026  
**Report vulnerabilities to**: *general contact channel being set up*
