# Enterprise governance view components (NOT WIRED)

**SYNTHETIC-FIXTURE-DRIVEN. NOT WIRED. This is not a delivered product feature.**

Exception (R76d): `GovernanceDashboard.ts` is wired by `src/gadget-ui/src/governanceSections.ts` with the server-built view model; the hosted accessibility review is still outstanding.

These files render the governance dashboard view model and the export status view model as semantic HTML. They exist so the accessibility and "render only"
properties can be tested before any decision to wire them. They are not imported by `main.ts`, they are not part of the shipped gadget bundle, nothing in the
app or the listing uses them, and no customer can see them. Do not describe them, in any document or listing, as a feature of the product.

## What they are

- `GovernanceDashboard.ts` renders a `DashboardViewModel` (`src/domain/enterprise/reporting/viewModels.ts`).
- `ExportStatus.ts` renders an `ExportViewModel` (`src/domain/enterprise/reporting/exportStatus.ts`).
- `dom.ts` is a tiny element helper. Text is always set as text; no markup is built from data.

## What they are not

- They contain no business logic, no permission logic and no state-transition logic. Every label, count, state and symbol arrives in the view model; the only
  interaction (requesting the next page of a list) is passed to an injected handler. Authorisation is decided on the server and arrives as an input.
- They show no combined rating. Each tile shows counts and states with the evidence they come from and their limitations.
- They have not been used on a hosted site, with assistive technology, or at other zoom levels. Tests run against synthetic data in a simulated DOM.

## Tests

`tests/domain/enterprise/reporting/ui.dom.test.ts` (jsdom, already used by this repository) renders the components from synthetic fixtures and checks roles, labels,
heading order, table structure, native controls, focus order, live regions and that the files stay inert (no import from `main.ts`, type-only imports from the domain,
no injection, no I/O). `claimsGuard.test.ts` scans the rendered text and this folder for claims the product may not make.

## Wiring

Wiring is a separate, reviewed change owned by the integration owner. It needs the resolver that returns the view models (with the server-side authorisation
decision), the Forge manifest and bundle review, a hosted accessibility review, and an update of the documents that describe what the product does.
