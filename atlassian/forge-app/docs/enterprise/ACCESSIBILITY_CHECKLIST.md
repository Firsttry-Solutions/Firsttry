# FirstTry Evidence: accessibility self-review checklist (WCAG 2.2 AA, living, internal)

Status of this document: a CHECKLIST prepared for an internal self-review. No review has been performed. It is not a conformance report, not a VPAT and not an accessibility statement, and it supports no claim that the product is accessible or conformant.

Source of the criteria: the WCAG 2.2 success criteria at levels A and AA (criterion 4.1.1 was removed in 2.2). Re-read the current W3C text before relying on any wording here: the titles below are short paraphrases.

<!-- claims-not-made:start -->
## Claims this document does not make

- No accessibility conformance, no VPAT and no certification of any kind is claimed.
- No assistive-technology testing has been performed and no independent audit has been bought.
- The enterprise screens (campaigns, review, approval, exceptions) are not built in this branch: nothing here describes a delivered feature of them, and a mock or a specification is never presented as a delivered feature.
<!-- claims-not-made:end -->

## Surfaces in scope

| ID | Surface | State in this branch |
|---|---|---|
| S1 | Governance dashboard gadget (Custom UI) | Shipped; not reviewed |
| S2 | Administrator page (Custom UI) | Shipped; not reviewed |
| S3 | Evidence pack documents (PDF report, CSV files, README) | Shipped; not reviewed |
| S4 | Enterprise screens (campaigns, review, approval, exceptions, audit history) | Not built; review when built |
| S5 | Entitlement and consumption banners (server-provided text) | Not built; text comes from server decisions, review when built |

## How to review

1. For each surface, test with keyboard only, with a screen reader (record the product and version), at 200% zoom and 320 px width, and with forced colours.
2. Record the result per criterion and surface: PASS, FAIL, NOT_APPLICABLE or NOT_REVIEWED. A PASS needs a dated review record below naming the reviewer and the environment.
3. A FAIL needs a finding with the surface, the steps and a proposed fix. Do not edit a status without a record.
4. The host (Jira) frame, its navigation and its authentication are Atlassian-owned: record them as out of scope, never as passed.

## Criteria

| SC | Title | What to check | S1 | S2 | S3 |
|---|---|---|---|---|---|
| 1.1.1 | Non-text content | Images, icons and status glyphs have text alternatives; charts carry a data table or text summary. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.3.1 | Info and relationships | Headings, lists, tables and form labels are real structure, not visual styling. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.3.2 | Meaningful sequence | Reading order in the DOM matches the visual order. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.3.3 | Sensory characteristics | Instructions do not rely on shape, colour, size or position alone. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.3.4 | Orientation | Nothing locks the view to one orientation. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.3.5 | Identify input purpose | Inputs that collect user data carry the right autocomplete purpose (expected: none collected). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.1 | Use of colour | Severity and status are not conveyed by colour alone (text or icon as well). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.2 | Audio control | No audio plays automatically (expected: no audio). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.3 | Contrast (minimum) | Text contrast at least 4.5:1 (3:1 for large text) in every theme the host provides. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.4 | Resize text | Content works at 200% text size without loss. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.5 | Images of text | No images of text are used for content. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.10 | Reflow | No two-dimensional scrolling at 320 CSS px width. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.11 | Non-text contrast | Controls and meaningful graphics have at least 3:1 contrast. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.12 | Text spacing | Content survives user text-spacing overrides. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 1.4.13 | Content on hover or focus | Tooltips and popovers are dismissible, hoverable and persistent. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.1.1 | Keyboard | Every function works from the keyboard. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.1.2 | No keyboard trap | Focus can always leave a component. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.1.4 | Character key shortcuts | Single-key shortcuts can be turned off or remapped (expected: none). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.2.1 | Timing adjustable | Time limits (for example a confirmation token expiry) can be extended or are announced. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.2.2 | Pause, stop, hide | Auto-updating content (progress, polling) can be paused. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.3.1 | Three flashes or below threshold | Nothing flashes. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.4.1 | Bypass blocks | A way to skip repeated blocks (the host frame is Atlassian-owned: record what the app controls). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.4.2 | Page titled | Pages and gadget frames have descriptive titles. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.4.3 | Focus order | Focus order is logical, including after dialogs and async result updates. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.4.4 | Link purpose (in context) | Link and button names make sense in context. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.4.5 | Multiple ways | More than one way to reach a page where the host allows it. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.4.6 | Headings and labels | Headings and labels describe their purpose. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.4.7 | Focus visible | Keyboard focus is always visible. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.4.11 | Focus not obscured (minimum) | A focused control is not entirely hidden by sticky content (WCAG 2.2). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.5.1 | Pointer gestures | No function needs a multipoint or path-based gesture. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.5.2 | Pointer cancellation | Actions fire on release and can be aborted. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.5.3 | Label in name | Visible label text is part of the accessible name. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.5.4 | Motion actuation | No function needs device motion. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.5.7 | Dragging movements | Any drag operation has a single-pointer alternative (WCAG 2.2; expected: none). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 2.5.8 | Target size (minimum) | Pointer targets are at least 24 by 24 CSS px or spaced (WCAG 2.2). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.1.1 | Language of page | The language of the page is set. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.1.2 | Language of parts | Passages in another language are marked. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.2.1 | On focus | Focus alone never changes context. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.2.2 | On input | Changing a setting never changes context without warning. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.2.3 | Consistent navigation | Repeated navigation appears in the same order. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.2.4 | Consistent identification | Same function, same name. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.2.6 | Consistent help | Help or contact mechanisms appear in the same place (WCAG 2.2). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.3.1 | Error identification | Errors are identified in text. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.3.2 | Labels or instructions | Inputs have labels and instructions. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.3.3 | Error suggestion | Error text says how to fix it (including administrator-required and rate-limit messages). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.3.4 | Error prevention (legal, financial, data) | Destructive actions (delete all stored evidence) are reversible, checked or confirmed: the typed DELETE confirmation must be accessible. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.3.7 | Redundant entry | Information entered once is not demanded again in the same process (WCAG 2.2). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 3.3.8 | Accessible authentication (minimum) | No cognitive-function test is needed to authenticate (authentication is the Atlassian host: record that). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 4.1.2 | Name, role, value | Custom controls expose name, role and state. | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |
| 4.1.3 | Status messages | Status and result messages are announced without taking focus (collection progress, refusals, banners). | NOT_REVIEWED | NOT_REVIEWED | NOT_REVIEWED |

## Review record

| Date | Reviewer | Surfaces | Environment and assistive technology | Findings reference |
|---|---|---|---|---|
| none | none | none | none | none |
