# Export

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-12-10  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-016  

---

An administrator can export what the app holds. What is exported depends on the installed version.

- Some versions export a JSON trust snapshot together with a PDF summary. The JSON carries a SHA-256 value computed over its canonical text.
- Other versions export a ZIP of report files: a manifest, the stored snapshot record, report files, a PDF summary, a schema version file and a script for recomputing the digest. In that ZIP the manifest records one SHA-256 content digest, computed over the snapshot file only. The other files carry no digest.
- Version 3.0.0 exports an evidence pack: a ZIP with a report, CSV files, a manifest that records a SHA-256 digest of every file, and an offline checking script. The pack carries no signature. The check shows that the files are unchanged and consistent with each other. It does not show who produced the pack: anyone able to rebuild every file, including the manifest, can produce a pack that passes. The app also keeps a SHA-256 chain of snapshot digests in the same Forge storage as the data it describes, with no external anchor; it records order and consistency, and it does not protect against someone with write access to that storage.
- Development builds can attach an Ed25519 signature to a pack and the offline script can check it against a key fingerprint obtained separately. That feature is switched off, no production key has been generated or published, and no released version of the app issues a signature. An unsigned pack, or a signature not checked against a separately obtained fingerprint, proves integrity and internal consistency only.

A digest lets a recipient detect accidental change to the file it covers. It is not a signature: someone who can edit the file can also recompute the digest. Exported files are under the customer's control after download; the app does not send them anywhere.
