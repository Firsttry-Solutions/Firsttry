# Uninstall and Data Cleanup

This document describes the effect of uninstalling the app and the customer-facing cleanup steps.

Uninstall behavior
- The app contains no uninstall or deletion code. Whether the Forge platform removes the app's storage on uninstall is a platform behaviour that this repository has not verified; earlier text stated that storage persists after uninstall, and the repository's other documents disagree. Confirm with Atlassian.

Customer deletion steps (recommended)
1. Before uninstall: a Jira administrator can export the stored scan record from the gadget (ZIP) — see `EXPORT_FORMAT.md`.
2. If the customer requires Forge Storage deletion after uninstall, contact Atlassian support with the tenant cloudId and request Forge Storage deletion. Use the support contact described in `SUPPORT.md`.
3. Provide the Atlassian support request with the app id and evidence that you own the tenant.

Template support request (copy-paste)
```
Subject: Request to delete Forge Storage for FirstTry app

Body:
Please delete Forge Storage for app id ari:cloud:ecosystem::app/59d86182-c1c6-49ea-b2fb-6ee5be52b7fc for tenant the site identifier (cloudId). The customer has uninstalled the app and requests permanent deletion of app storage. Contact: *general contact channel being set up*
```

Notes
- The app has no feature that deletes its stored records. Whether the vendor can delete tenant Forge Storage on a customer's behalf is a platform matter not verified here (see `DATA_RETENTION.md`).
