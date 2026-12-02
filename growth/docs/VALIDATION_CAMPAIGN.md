# 14-day zero-spend commercial validation plan (PREPARED, NOT STARTED)

Nothing here has been executed. No message has been sent. Targets are management targets, not promised results.

## Boundaries that apply (from the existing OpsIQ acquisition policy, read 2026-12-02)
- Cold first-touch email from `opsiq.solutions` (including contact.us@) is **paused by owner decision**; reopening needs an owner-linked session and an owner-approved mechanism not using the primary domain. Autonomous runs cannot reopen it.
- Permitted without new approval: replies to inbound messages, organic content on owned channels, editorial/earned distribution, referrals, **owner-operated outreach from the owner's own channel**, and read-only prospect research.
- Hard limits: zero incremental spend, no purchased or scraped lists, no fake reviews/installs/testimonials, no spam of Atlassian Community or feature-request threads, disclose affiliation where relevant, demo/internal installations never count as customer evidence.
- Marketplace customer e-mail is not available for free apps; this plan does not try to obtain it.

## Targets (14 days from owner start)
30 qualified prospects; 20 personalised approaches; 5 buyer conversations; 3 independent pilot organisations; 3 successful evidence exports; 2 explicit purchase-intent confirmations at a stated price; 1 paid customer when licensing and release requirements permit.

## Reality check from evidence
FirstTry has 0 Marketplace search appearances in 365 days and at most 2 possibly independent installs (MARKET_EVIDENCE.md). The pilot, export and purchase targets need the revised listing released first, which is outside current authorisation: **targets 3 to 7 cannot be reached before an approved release**. Targets 1 to 5 can start with owner-operated outreach to consultancies and practitioners.

## Sequence
| Days | Action | Owner / automation |
|---|---|---|
| 1 | Approve the release candidate and listing text (or decline); decide the outreach channel | Owner |
| 1-3 | Qualify 30 prospects from public pages: need a named public business contact route and evidence of relevant work (Jira administration, audit, SOC 2 / ISO 27001 access reviews). Partner directory and consultancy sites are not reachable from the automation environment; qualification is owner- or approved-network work. | Owner or approved research session |
| 2-6 | 20 personalised approaches (template below), sent by the owner from the owner's channel; record each in the OpsIQ acquisition ledger with a `ft_` UTM campaign | Owner |
| 3-14 | Publish the free assets on owned channels (permission explainer, workbook, offline verifier, 7 guides) with UTM tags; no Community thread posting | Owner approves, then publish |
| 5-14 | Conversations: ask about the real access-review process, not a pitch; offer a pilot on a test or small site | Owner |
| 7-14 | Pilots: 3 independent organisations run Access Check and export a pack; ask for feedback, never for reviews in exchange for anything | Owner |
| 14 | Review against the stop conditions below | Owner and session |

## Outreach template (personalised; owner sends; fields in braces are filled from the prospect's own public page)
Subject: Jira access reviews for {their clients}
"Hi {role/name from their public contact page}, I saw {specific public page} mentions {Jira administration / access reviews / SOC 2 support}. I build FirstTry Evidence (disclosure: I am its maker), a free Jira Cloud app that lists which groups can reach which projects, flags open or broad access and exports a PDF/CSV pack with checksums. It is early: I am looking for two or three practitioners to try it on a test site and tell me what is missing or wrong. Limits are stated up front (company-managed projects; team-managed indicative; integrity not authenticity). Free workbook and offline verifier: {link}. If this is not relevant, no reply is needed and I will not follow up. {postal address / opt-out line per policy}"

Rules: truthful sender, one touch plus at most one follow-up after a reply, honour opt-outs, never contact a private individual's personal profile.

## Stop conditions and diagnosis (do not respond to absent demand by adding features)
| Observation | Diagnosis | Next smallest action |
|---|---|---|
| No replies from 20 qualified approaches | Prospect selection or message | Re-qualify with a different segment (internal Jira admins in regulated companies) before changing the product |
| Replies but nobody tries the app | Trust or friction | Ask why; check install steps in a screen share |
| Installs, no first assessment | Activation | Fix first-run path using real failure logs |
| Assessments, no export | Product usefulness | Interview; check the findings vs their reality |
| Exports, no purchase intent at a stated price | Pricing or value | Test a stated price in conversations (not as demand evidence) |
| No search appearances after listing revision | Distribution | Content cluster and community answers, not product work |
