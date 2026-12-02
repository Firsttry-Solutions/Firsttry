# Export

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-11-30  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-016  

---

An administrator can export what the app holds. What is exported depends on the installed version.

- Some versions export a JSON trust snapshot together with a PDF summary. The JSON carries a SHA-256 value computed over its canonical text.
- Other versions export a ZIP of report files: a manifest, the stored snapshot record, report files, a PDF summary, a schema version file and a script for recomputing the digest. In that ZIP the manifest records one SHA-256 content digest, computed over the snapshot file only. The other files carry no digest.

A digest lets a recipient detect accidental change to the file it covers. It is not a signature: someone who can edit the file can also recompute the digest. Exported files are under the customer's control after download; the app does not send them anywhere.
