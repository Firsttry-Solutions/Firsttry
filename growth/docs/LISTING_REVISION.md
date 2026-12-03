# Marketplace listing revision (DRAFT, not published)

Not for publication until the owner approves and the claims below are verified in Forge. Limits from Atlassian's listing principles: name 60 characters, tagline 130, summary 250, exactly 3 highlights (title 50, summary 220, 580x330 image), screenshots 1840x900 with captions up to 220 characters, optional video under 30 seconds.

**Name (proposed, 54 characters):** FirstTry Evidence — Access & Permission Audit for Jira
Risk: Atlassian's page says not to repeat product names and gives "Time Tracker for Jira" as an acceptable form; this name ends in "for Jira" but adds descriptive words that the page does not explicitly address. Fallback without a product name: "FirstTry Evidence — Access & Permission Audit". Changing the name of an existing listing needs Marketplace approval.

**Tagline (115):** Find where Jira groups have project access, investigate broad Browse grants and verify changes between assessments.

**Summary (250):** Run an access check as a Jira administrator: see which groups reach which projects, find projects open to anonymous or all signed-in users, export a PDF and CSV evidence pack, and confirm after changes what was resolved. Read-only; limits are stated.

**Highlights**
1. *Understand access and its source* (32): See which groups, roles and grants give people access to each project, and which permission scheme they come from. Company-managed projects; team-managed rows are indicative.
2. *Find risky or broad permissions* (31): Flags projects open to anonymous users, projects any signed-in user can browse, direct user grants and groups that administer projects. Each finding says where, why and what to check.
3. *Export evidence you can verify* (30): PDF report, CSV tables and a per-file SHA-256 manifest. A free offline verifier checks the pack in your browser. Packs prove integrity, not who produced them.

**Description (outline):** outcome first (the three questions Jira cannot answer: which projects does this group reach; which projects are open or broad; what changed since the last review); how it works (install, open FirstTry in Jira settings > Apps, run the access check, review findings, export, recheck); what you get (screens, pack contents, CSV columns); **limits** (list from FLAGSHIP_CONTRACT.md); privacy (no account names, e-mails or identifiers are stored or exported by the current collector; group names, role names and project keys are; individual user grants are counted not listed); free educational tools (permission explainer, review workbook, offline verifier).

**Do not include:** cryptographic or "attested/sealed/enterprise governance" language; scores; "SOC 2 compliant"; guaranteed scan time; testimonials; any reference to development-only features; availability of anything not verified in Forge.

**Assets prepared:** real-UI screenshots with synthetic data (growth/screens), a synthetic sample pack (growth/demo), a working synthetic demo (growth/demo/index.html). Screenshots at the required 1840x900 and highlight crops still need the owner's approval of the final build.

**Marketplace Advisor / Rovo discovery:** Atlassian's ranking page lists keyword relevance in name/tagline/summary, semantic match on name/key/vendor/tagline, and engagement (reviews, installs, support details). No Advisor-specific requirement was found in the pages read. No ranking manipulation is proposed.

## Required disclosures in the description (owner-specified flagship proposition)
The listing and in-product text must say, plainly: coverage is **company-managed projects**; **team-managed projects are indicative or unsupported** (Atlassian does not document permission-scheme data for them); **administrator identification is by group name and approximate**; **issue-level security and dynamic permission holders (assignee, reporter, project lead, custom fields) are not resolved**; nested groups are not expanded; **complete individual effective-user permissions are not provided**; an assessment can be **partial or not evaluated** (for example when the invoking user lacks permission or the time budget is reached) and then says so. No new scope is added to widen these claims.
