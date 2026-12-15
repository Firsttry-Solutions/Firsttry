# Subprocessors

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-11-30  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-005  

---

## Summary

The app runs on Atlassian Forge and declares no external network access, so the app does not send app data to a service operated by us or by a third party other than Atlassian's platform.

| Provider | Role | Data |
|---|---|---|
| Atlassian (Forge and Jira Cloud) | Hosts the app runtime and the app's storage; supplies the Jira data the app reads | Everything the app reads or stores |

We do not control or audit Atlassian's own service providers. Questions about them go to Atlassian.

## Documentation website

This documentation is published as a static website on GitHub Pages. It receives no data from the app.

Contact: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)
