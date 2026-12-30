# R18 dependency assurance (generated 2026-12-02 from the lockfiles at this commit)

Source-lockfile audit results are NOT the same as what is packaged. Two lockfiles matter:

| Lockfile | What it feeds | Production packages | npm audit (all / prod) |
|---|---|---|---|
| `package-lock.json` | Forge backend functions (resolvers, triggers) | 154 | 0 / 0 |
| `src/gadget-ui/package-lock.json` | the packaged gadget bundle `dist/app.js` (vite) | 2 | 0 / 0 (after R18) |

The gadget bundle packages `@forge/bridge` **3.5.0** (its own lockfile), not the 7.4.0 of the root lockfile. The bridge 6+ response-shape helper (`invokeBody`) therefore applies to root TypeScript only; the UI bundle is internally consistent with bridge 3.5.0. Upgrading the UI bridge is a separate, tested change.

## Overrides (root `package.json`)

| Override | Resolved | Parent requirement | Assessment | Removal condition |
|---|---|---|---|---|
| glob 14.0.7 | 14.0.7 | `@forge/manifest` requires ^13.0.0 | OUTSIDE the parent range (major 14 vs 13). `@forge/manifest` is Forge validation tooling, not bundled into function code; not exercised in a runtime here | remove when `@forge/manifest` accepts glob >=14 or the patched 13.x exists |
| minimatch 11.0.25 | 11.0.25 | `glob` requires ^11.0.22 | within range | remove with the glob override |
| prosemirror-view 1.44.0 | 1.44.0 | `@atlaskit/editor-prosemirror` pins exactly 1.41.5 | OUTSIDE the parent exact pin; editor-only package (UI Kit), not exercised | remove when atlaskit ships a patched pin |
| ajv 8.18.0 | 8.18.0 | `@forge/manifest` ^8.18.0 | within range | keep (floor) |
| rollup 4.59.0 | none | none resolves | STALE: no package in the tree uses it | remove |
| @isaacs/brace-expansion 5.0.1 | none | none resolves | STALE | remove |

Actual runtime compatibility of the out-of-range overrides is NOT verified on a Forge environment.

## Production packages, root lockfile (154)

- @atlaskit/adf-schema@56.7.3
- @atlaskit/adf-schema-generator@4.0.4
- @atlaskit/atlassian-context@1.2.0
- @atlaskit/atlassian-context@2.0.0
- @atlaskit/browser-apis@1.2.0
- @atlaskit/ds-lib@2.7.0
- @atlaskit/editor-prosemirror@8.0.3
- @atlaskit/editor-prosemirror@9.0.1
- @atlaskit/feature-gate-js-client@6.0.2
- @atlaskit/feature-gate-js-client@8.0.2
- @atlaskit/flag-client@1.2.2
- @atlaskit/interaction-context@4.2.0
- @atlaskit/platform-feature-flags@0.3.0
- @atlaskit/platform-feature-flags@2.2.2
- @atlaskit/react-compiler-gating@0.2.7
- @atlaskit/react-ufo@7.13.0
- @atlaskit/tmp-editor-statsig@147.1.0
- @atlaskit/tokens@1.61.0
- @babel/code-frame@7.28.6
- @babel/generator@7.28.6
- @babel/helper-globals@7.28.0
- @babel/helper-string-parser@7.27.1
- @babel/helper-validator-identifier@7.28.5
- @babel/parser@7.28.6
- @babel/runtime@7.28.6
- @babel/template@7.28.6
- @babel/traverse@7.28.6
- @babel/types@7.28.6
- @forge/api@8.5.1
- @forge/auth@1.0.0
- @forge/bridge@7.4.0
- @forge/egress@3.0.1
- @forge/i18n@1.0.2
- @forge/manifest@13.9.1
- @forge/resolver@2.0.2
- @forge/util@4.1.0
- @isaacs/nonrecursive-glob-match@1.1.0
- @jridgewell/gen-mapping@0.3.13
- @jridgewell/resolve-uri@3.1.2
- @jridgewell/sourcemap-codec@1.5.5
- @jridgewell/trace-mapping@0.3.31
- @opentelemetry/api@1.10.0
- @sentry-internal/tracing@7.106.0
- @sentry/core@7.106.0
- @sentry/node@7.106.0
- @sentry/types@7.106.0
- @sentry/utils@7.106.0
- @statsig/client-core@3.30.2
- @statsig/js-client@3.30.2
- @swc/helpers@0.5.18
- @types/history@4.7.11
- @types/iframe-resizer@3.5.13
- @types/linkify-it@5.0.0
- @types/markdown-it@14.2.0
- @types/mdurl@2.0.0
- @types/prop-types@15.7.15
- @types/react@18.3.27
- ajv@8.18.0
- ajv-formats@2.1.1
- argparse@2.0.1
- balanced-match@4.0.4
- base64-js@0.0.8
- base64-js@1.5.1
- bind-event-listener@3.0.0
- boolbase@1.0.0
- bowser-ultralight@1.0.6
- brace-expansion@5.1.2
- brotli@1.3.3
- cheerio@1.2.0
- cheerio-select@2.1.0
- clone@2.1.2
- crypto-js@4.2.0
- css-color-names@0.0.4
- css-select@5.2.2
- css-what@6.2.2
- csstype@3.2.3
- debug@4.4.3
- dfa@1.2.0
- dom-serializer@2.0.0
- domelementtype@2.3.0
- domhandler@5.0.3
- domutils@3.2.2
- encoding-sniffer@0.2.1
- entities@4.5.0
- entities@6.0.1
- entities@7.0.1
- eventemitter3@4.0.7
- fast-deep-equal@3.1.3
- fast-uri@3.1.9
- fontkit@2.0.4
- glob@14.0.7
- hash-wasm@4.13.0
- headers-utils@3.0.2
- htmlparser2@10.1.0
- iconv-lite@0.6.3
- iframe-resizer@4.4.5
- jpeg-exif@1.1.4
- js-tokens@4.0.0
- jsesc@3.1.0
- json-schema-traverse@1.0.0
- linebreak@1.1.0
- linkify-it@5.0.2
- lodash@4.18.1
- loose-envify@1.4.0
- lru-cache@11.5.4
- markdown-it@14.3.3
- mdurl@2.1.0
- memoize-one@6.0.0
- mime-db@1.52.0
- mime-types@2.1.35
- minimatch@11.0.10
- minipass@7.1.3
- ms@2.1.3
- nth-check@2.1.1
- orderedmap@2.1.1
- pako@0.2.9
- parse5@7.3.0
- parse5-htmlparser2-tree-adapter@7.1.0
- parse5-parser-stream@7.1.2
- path-scurry@3.0.3
- pdfkit@0.17.2
- picocolors@1.1.1
- png-js@1.0.0
- prosemirror-commands@1.7.1
- prosemirror-dropcursor@1.8.2
- prosemirror-history@1.5.0
- prosemirror-keymap@1.2.3
- prosemirror-markdown@1.13.2
- prosemirror-model@1.25.13
- prosemirror-model@1.25.4
- prosemirror-state@1.4.4
- prosemirror-transform@1.10.5
- prosemirror-utils@1.2.2
- prosemirror-view@1.44.0
- punycode.js@2.3.1
- react@18.3.1
- react-uid@2.4.0
- require-from-string@2.0.2
- restructure@3.0.2
- rope-sequence@1.3.4
- safer-buffer@2.1.2
- scheduler@0.23.2
- tiny-inflate@1.0.3
- tslib@2.8.1
- typescript@5.9.3
- uc.micro@2.1.0
- undici@7.30.2
- unicode-properties@1.4.1
- unicode-trie@2.0.0
- uuid@11.1.1
- w3c-keyname@2.2.8
- whatwg-encoding@3.1.1
- whatwg-mimetype@4.0.0
- yaml@2.9.1

## Production packages, gadget-ui lockfile (2)

- @forge/bridge@3.5.0
- @types/history@4.7.11

## Override compatibility evidence (added in the final closure)
Executed in `tests/ci/override_compat.test.ts` (12 tests with `dockerfile_scope.test.ts`):
- glob 14.0.7 (parent `@forge/manifest` declares ^13): the parent's only use is the async `glob(pattern)` named export in `validators/package-validator.js`. Tests run that exact API on a temp tree and run the parent's real `PackageValidator` for present and missing `extraFiles` globs. PASS.
- prosemirror-view 1.44.0 (parent `@atlaskit/editor-prosemirror` declares exactly 1.41.5): a real `EditorView` is mounted under jsdom through the atlaskit wrapper, a transaction is applied, DOM updated, view destroyed. PASS.
- Shipping scope: backend handlers import only `@forge/api`, `@forge/resolver` and `pdfkit` (plus Node built-ins); `@forge/api` mentions `@forge/manifest` only in `.d.ts` files, so glob is not loaded by the deployed functions; the packaged gadget UI lockfile contains neither package; prosemirror-view is reached only through `@forge/bridge` 7.4.0 in the root install, which the backend does not import.
Limits: only the used API surface is exercised; no Forge deploy; atlaskit editor features beyond mount/transaction are untested; the root lockfile still carries the out-of-range versions, so a future parent upgrade should drop the overrides.

## Dockerfile classification
The root `Dockerfile` is referenced by no workflow, no npm script and not by the Forge deploy path (`tests/ci/dockerfile_scope.test.ts` pins this). Its only mentions are its own usage comment, two static audit greps and a manual checklist command. Its pinned digest is not 64 hex characters (the registry answers 400). Classification: separate technical debt outside the release path; not an owner blocker. No digest is invented; if it is ever wired into CI, the digest must first be taken from a real registry lookup.

## Override register and maintenance plan (DOMUTILS remediation, 2026-12-23; supersedes the override table and package lists above)
Advisories closed: GHSA-wp8c-jm64-5g84 (parse5 < 8.1.1) and the six domutils <= 4.0.2 advisories (GHSA-42h4-gpjh-8xhf, -67qx-9g9r-35qr, -qx47-vpjg-465w, -f3vc-4w2g-4762, -5pwf-qwq7-cwxj, -pvqx-4ghw-x6gp). Remedy (supported upstream first): `@forge/api` 8.6.1, `@forge/bridge` 7.5.1, `@forge/events` 3.0.13 resolve `@forge/manifest` 13.11.0, which drops Cheerio (and with it cheerio-select, css-select, css-what, parse5 7.x and the parser adapter/stream) and uses htmlparser2 12 / domutils 4.1.2 / domhandler 6 / dom-serializer 3 (all ESM-only, Node >= 20.19; consumed by `@forge/manifest` through CommonJS `require()`, which needs Node >= 22.12; the repository engines are >= 22.23.4). Both ESM-only consumers are Forge validation tooling, not bundled into any backend handler.

| Override | Status | Why / evidence | Removal condition |
|---|---|---|---|
| css-what 8.1.0, parse5-htmlparser2-tree-adapter 8.0.2, parse5-parser-stream 8.1.1, glob 14.0.7 | REMOVED | Their only consumers (Cheerio chain; the older `@forge/manifest` glob range) left the tree; `@forge/manifest` now resolves glob ^15 naturally | n/a |
| parse5 8.1.1 | KEPT (guard) | Only jsdom (dev) resolves parse5 now (declares ^8.1.1); the pin prevents a vulnerable 8.x re-resolving. tests/security/parse5AdvisoryGhsaWp8c.test.ts | Remove when jsdom's own floor is >= 8.1.1 and the test still passes without it |
| prosemirror-view 1.44.0 | KEPT (needed) | `@atlaskit/editor-prosemirror` pins 1.41.5, which carries GHSA-c8x8-7fp4-3x9w; removing the override re-resolves 1.41.5 and the audit fails (checked 2026-12-23). tests/ci/override_compat.test.ts | `@atlaskit/editor-prosemirror` / `@forge/bridge` release on prosemirror-view >= 1.44.0 |
| minimatch 11.0.10 | KEPT | Floor for the ^11 consumers (eslint toolchain, typescript-estree); natural resolution is 11.0.22 | Remove at the next toolchain lockfile refresh if the audit stays clean |
| ajv 8.18.0, eslint>ajv 6.15.0 | KEPT | Advisory floors from earlier remediation; not touched here | Review at the next toolchain refresh |
| @isaacs/brace-expansion 5.0.1, rollup 4.59.0 | REMOVAL CANDIDATES | No instance resolves in the root lockfile (gadget-ui has its own lockfile); not changed here to keep this commit to the advisory chain | Remove in a housekeeping change after owner approval |

Maintenance (existing infrastructure only): (1) advisory monitoring = `security-lite.yml` (daily `npm audit --audit-level=high`), `security-history.yml` (weekly Monday), RULE P1 in the cold-install gate on every candidate push; (2) upstream Forge monitoring = review `npm view @forge/api @forge/bridge @forge/events @forge/manifest version` and the manifest of any new release against this table at each release preparation; (3) on any new advisory, re-evaluate this table first (supported upgrade, then released dependency, then narrow override, then coordinated family override), and delete overrides whose consumer left the tree; (4) every candidate is validated by `tools/prove_clean_install.sh` plus a fresh registry audit immediately before publication (an audit is a point-in-time observation, not a standing claim); (5) every remaining override must keep a behavioural compatibility test (override_compat, parse5 and domutils advisory tests). Hosted-runtime Node patch version for `require()` of ESM-only packages remains UNVERIFIED until a deployment is approved; `forge lint` is run by the coordinator.
