# Architecture

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-11-30  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-011  

---

- Jira Cloud dashboard gadget (the user interface), served inside Jira.
- Backend functions running on Atlassian Forge.
- Records stored in the app's Forge hosted storage.
- Reads from Jira through Jira's REST API; no Jira write scope is declared.
- No external network access is declared and there is no remote or web-trigger module.
- The app depends on Atlassian for hosting, storage and availability.

No diagram, availability design or recovery design is published.
