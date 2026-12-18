# FirstTry Evidence - brand and UI consistency audit (R77)

Status: local evidence only. Nothing in this document was verified in a hosted Jira, a deployed Forge environment or the Atlassian Marketplace. All rendering evidence is LOCAL-BROWSER SYNTHETIC (preinstalled Chromium, synthetic input, a local harness page).

Scope audited: production 3.0.0 tree (commit `4628a27964d657f3c7ce93b8353c1ee453f6b36e`, read with `git show`) and this lineage (`dev/r77-lineage-int` head `d6711e5e`, branch `dev/r77-brand-ui`).

## Owner directive

One consistent FirstTry visual identity across the application, Marketplace, documentation and evidence-export surfaces. Brand reference palette (identity only, not a replacement for Atlassian semantic tokens on functional states): Navy `#102B50`, Gold `#FFC107`, Slate `#445B78`, Light background `#F4F6FA`, White `#FFFFFF`, Border `#DFE4EC`.

## Findings

| # | Finding | Evidence | Action in this slice |
|---|---|---|---|
| F1 | Production and lineage stylesheets are byte-identical (6 CSS files, same line counts). The lineage added UI panels, not styles. | `git diff 4628a27..HEAD` over the gadget-ui styles and public directories is empty | none needed |
| F2 | Seven separate stylesheet sources with no shared token set: `styles/main.css`, `styles/enterpriseDashboard.css`, `styles/phase4.css`, `public/ft_styles.css`, `styles.css`, `snapshot_ui/snapshot_ui.css`, `components/*.css` (3). Two different `:root` variable vocabularies (`--color-*` in two flavours, `--space-*`), 300+ variable references plus about 400 hard-coded hex values. | grep counts | one token layer `styles/brand.css` added; legacy `--color-*` names are aliased to it |
| F3 | About 800 inline `style` strings are built in TypeScript panels (`el(tag, { style: ... })`). The CSP regression test `tests/CSP_NoInlineStyleAttributes.test.ts` only matches literal `style="..."`, `.style.` and `setAttribute('style'`, so this attribute-map pattern is not covered. Whether the hosted Forge CSP blocks these is UNVERIFIED (the test's own header says the platform policy is `style-src 'self'`). | source + test | the shared helpers (`governance/common.ts`, `governance/adminCommon.ts`) now turn the shared button and table style strings into classes; ReviewPanel, FirstRunPanel and the unavailable panel use classes. The remaining inline styles are NOT migrated (see Not done) |
| F4 | No dark-mode support: all colours were hex literals; the only `prefers-color-scheme` rule was in `snapshot_ui.css`. `@forge/bridge` `view.theme.enable()` (present in the bundled bridge 3.5.0) was not used. | grep | `brand/theme.ts` calls `view.theme.enable()` once and falls back to the browser colour scheme; tokens use `var(--ds-*, fallback)` |
| F5 | Colours used as status carriers: pills in `l0_snapshot_mapper` and `snapshot_ui/statusModel.ts` are white text on saturated backgrounds (`#2e7d32`, `#f44336`...). Panels built in the R77 CX lane already pair every state with a word and a symbol. | source | state vocabulary unified (F7); `statusModel.ts` / `designTokens.ts` colours not migrated |
| F6 | Several text colours fail AA on white: `#999`, `#888` (about 2.8:1 and 3.5:1), `#8590a2`. | computed | mapped to the muted token in the TypeScript panels |
| F7 | State words were inconsistent: Observed / Check / Unknown / Not available / Partial / Not permitted (evidence rows), LOADING / EMPTY / ERROR / PARTIAL / STALE / UNAUTHORISED / UNAVAILABLE (governance views), Done / Next / In progress / Blocked (onboarding steps). | `stateExplain.ts`, `governance/common.ts`, `FirstRunPanel.ts` | one vocabulary of exactly ten words in `brand/evidenceStates.ts`; the evidence-row table now uses it and a mapping covers the governance view states. Governance view lead words ("Loading:", "Error:", "Out of date:") and onboarding step words are operational progress words and were deliberately left as they are |
| F8 | Naming: the static shell (`index.html` title and h1), `styles.css` header and the gadget-ui `package.json` description spelled the product `Firsttry:`; the listing title is `FirstTry: Audit Evidence for Jira`, the admin page title is `FirstTry Evidence`; export summary text uses the listing title. About 38 `FirstTry` versus 65 lowercase `firsttry` (identifiers, keys, file names: correct as they are) in source. | grep | standardised to `FirstTry Evidence` in the shell, CSS comment, package description; a test forbids `Firsttry ` / `Firsttry:` in the gadget-ui source. The Marketplace listing title stays as the manifest has it |
| F9 | No FirstTry logo asset exists in this repository: no `.svg`, `.png` or `.ico` with a logo, in the tracked tree or in any ref's history (`git log --all --diff-filter=A` over `*.svg`, `*logo*`, `*favicon*`). The only images are three Marketplace screenshots, `32_dashboard.png` and a read-only badge SVG. Marketplace readiness checklists list "logo uploaded" as an unticked item. | git | NOT recreated, as instructed. The header shows the text wordmark `FirstTry Evidence` and has no image slot filled. The authoritative asset has to be supplied by the owner |
| F10 | Dashboard gadget thumbnail is `https://www.atlassian.com/favicon.ico` (an Atlassian icon, in production 3.0.0 and in this manifest). The Forge schema (`@forge/manifest` 13.9.1) types `thumbnail` as a string of 1 to 255 characters; the Forge reference describes it as "the absolute URL of the icon" with an absolute `https://` SVG example and states nothing about relative paths, resource keys or data URIs. A bundled static resource cannot therefore be assumed to work, and a 255-character data URI is not documented as supported. | schema + Forge docs page | manifest NOT changed. See "Thumbnail" below |
| F11 | The gadget and the admin page share one UI resource and one entry point; the layout does not branch on the module. | `manifest.yml`, `main.ts` | one compact layout that wraps; checked at 320, 480, 640 (200% zoom) and 1280 px |
| F12 | Static shell used emoji as icons (`📋 🔧 🔬 ✓ ⓘ`). | `index.html` | removed |
| F13 | Focus: no consistent `:focus-visible` treatment. | CSS | one rule (2 px outline, navy on light, gold on dark) |

## Thumbnail

A FirstTry-owned thumbnail needs an absolute HTTPS URL on a host the owner controls and an approved logo asset (F9). Neither exists in this repository. Pointing the field at a FirstTry URL changes `manifest.yml`, which changes the manifest fingerprint and the frozen candidate artifacts, so it is recorded here and NOT done on this branch. A thumbnail field is fetched by Jira, not by the app, so it is not an egress or permission change; that statement is also UNVERIFIED until a Forge lint/deploy shows it. No scope or permission was touched.

## Design layer (this slice)

- `src/gadget-ui/src/styles/brand.css`: tokens (brand palette; Atlassian-token-first semantic colours with light and dark fallbacks), header, navigation, card, button, form, table, status indicator, empty state, focus, narrow-width and forced-colors rules.
- `src/gadget-ui/src/brand/`: `palette.ts` (palette, contrast function, product name), `evidenceStates.ts` (vocabulary, mapping, badge), `theme.ts`, `ui.ts` (header, empty state, legacy-style-to-class mapping).
- Colour literals inside TypeScript panels (37 files) and neutral/status colours in the nine CSS files were pointed at the tokens by a mechanical, property-aware substitution (text colours, neutral backgrounds, borders only; saturated backgrounds that carry white text were left alone).
- Vocabulary: Available, Not collected, Partial, Not permitted, Not comparable, Unverified, Conditional on licence, Conditional on permissions, Unavailable, Verified. Every state has a distinct glyph and the text; colour is secondary.

## Surfaces on this lineage

Exist and receive the shared layer (through the shell, the tokenised colours and the shared helpers): administration page and dashboard gadget (one resource), first-run onboarding (`FirstRunPanel`), evidence overview (L0 dashboard, `l0_snapshot_mapper`, `snapshot_ui`), snapshot collection (`CollectionPreflightPanel`, `CollectionGuidancePanel`), access intelligence (`accessIntelligence.ts`, `ReviewPanel`), changes/findings (`changesPanel.ts`, `GovernanceExceptionsPanel`), configuration inventory and comparison (`inventoryPanel`, `configComparisonPanel`), review campaigns (`campaignsView`, `campaignDetailPanel`), attestation (`attestationPanel`), governed write / restore (`writeRestore.ts`; this is the "backup and recovery" surface present), migration readiness (`migrationReadiness.ts`), licence review (`licenceReview.ts`).

Do not exist on this lineage: a dedicated snapshot history screen separate from the overview/changes panels, a financial optimisation surface (no source mentions it), a separate backup surface other than the governed restore workflow. Nothing for them is advertised.

"Receives the shared layer" means colours, buttons and tables follow the tokens and dark mode. It does not mean each panel was restructured onto the new component classes.

## Local evidence

- jsdom tests: `tests/brand/brand_design_layer.test.ts` (palette mirrors CSS, computed WCAG contrast of brand pairs and fallback semantic colours in both modes, gold-on-white shown to fail so gold is never text or boundary on light, ten-word vocabulary and mapping, fail-closed mapping, glyph plus text, theme handling, naming scan, no inline style in the new layer).
- Browser rendering: `tests/visual/harness.ts` (real shared components, synthetic input) built with the gadget-ui Vite, rendered by `tests/visual/render_screens.cjs` in light and dark, 320, 480, 640 (200% zoom) and 1280 px, states loading, empty, partial, success, failed, licence-expired, permission-refused, plus vocabulary, controls and onboarding. 80 screenshots at device scale factor 2, each labelled "LOCAL-BROWSER SYNTHETIC - not hosted". No horizontal overflow was measured in any of them. Keyboard Tab order and a visible focus outline were checked on the page in both modes.
- Regression baseline: a DOM-structure snapshot (`tests/visual/baseline/dom_all.json`) only. There is no pixel baseline because pixels depend on host fonts.
- Not the built production bundle: the bundle needs the Forge bridge to boot, so it was not rendered. The build gates (`npm run build:gadget`: invoke allowlist, aria-live, no timers, identity labels) were run separately.

## Not done / open

1. About 800 inline style strings remain in panels (F3); only shared constants and three panels were converted. A CSP ratchet that also matches `style:` attribute maps is recommended.
2. `snapshot_ui/statusModel.ts` and `designTokens.ts` still carry hex colours (white text on saturated backgrounds); about 20 one-off hex values remain in TypeScript.
3. CSS files were tokenised for neutral and status colours only; saturated backgrounds with white text in the legacy stylesheets keep their light-mode values in dark mode.
4. Logo (F9) and thumbnail (F10) need the owner's asset and hosting decision.
5. Marketplace listing text, `docs/` and evidence-export visuals were audited only as far as naming; no export layout was changed.
6. Everything above is local. Hosted Jira light and dark rendering, the Forge CSP behaviour and `view.theme.enable()` in a real iframe are UNVERIFIED.
