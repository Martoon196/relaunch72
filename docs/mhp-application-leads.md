# One Lane Mentoring applications into MHP Leads

The public mentoring application form (`POST /api/mhp/apply`) saves each application in
`app_private.mhp_applications` (migration 0136), exactly as before. Once that save has committed, the application is
copied into the Martin Howard Property marketing workspace's CRM (Leads) by `src/mhp/application-leads-service.ts`.

## What one application becomes

| In Leads | Rule |
| --- | --- |
| Contact | Matched by the normalised (lower-case) email in the MHP marketing workspace. A contact is created only when no record holds that email, with source **MHP Mentoring Application**. An existing contact keeps its own name, owner, source and lifecycle. |
| Enquiry | Every application gets its own enquiry, "MHP Mentoring Application · name", in the default enquiries pipeline's **New enquiry** stage. Its `crm.lead.created` entry records "Source: MHP Mentoring Application". |
| Follow-up | Exactly one task per application: "Follow up MHP Mentoring Application". It is assigned to the MHP lead owner and due at 12:00 UTC on the first working day after the UK date the application was received. Its text is the application as given: email, phone as typed, town, door, experience, hours, objective, obstacle, support, whether they are happy to discuss it, and the marketing-email answer. It also holds the application ID and the link `/hq/applications#app-<id>`. |
| Timeline | An `mhp.application.received` entry on the contact, enquiry and task. Its metadata carries `applicationId`, `prospectId`, `receivedAt`, the form source, the privacy consent version and the permissions. This entry links the follow-up to the saved application, and any later run checks it to see that the application is already in Leads, whoever that run acts as. |
| Email permission | "Opted in" only when the applicant ticked the marketing box on this application. Otherwise it is "unknown", never "opted out", because an opt-out would block one-to-one replies about the application (`ghq_point_blocked`). On an existing contact, "unknown" becomes "opted in" only on a tick, and only if no suppression and no denied or withdrawn consent was ever recorded for that email. Any other state is kept, and an earlier opt-out always wins. |
| Phone | Added unverified ("Phone (unverified)") with permission "unknown", and only when no record in Leads already holds the number (07… and +447… are treated as one number). It is never verified, never "opted in", and never replaces a primary. The form asks nothing about texts or WhatsApp. |

`crm.createLead` runs with the idempotency key `mhp.application.<applicationId>`, and its command is built only from
the saved application. A retry, a second delivery or the owner's catch-up therefore replays the first result instead of
creating another. Every writer for a person takes the same per-person lock that book sign-ups use
(`mhp:book-contact:<email>`).

## Failures and recovery

- The applicant always gets the same 303 to `/webinar/application-received/`. The copy into Leads starts only after the
  save, is never awaited, and a throw is swallowed. A honeypot submission is never copied.
- A failed copy rolls back whole, so no half-made contact is left behind. It is retried in-process after 60 s and again
  after 5 min. Logs never contain personal data.
- The saved application is the durable source. Each owner visit to **HQ › Applications** brings in up to 25 waiting
  applications (oldest first, about 3 s budget). The page then shows an **In Leads** column with a link to the lead, or
  the reason it needs the owner: several records with the email, an archived, deleted or shared record, or a test
  address.
- With no lead owner configured, or one who cannot manage the workspace, the form still confirms. The owner's visit then
  copies the waiting applications as the workspace's one active owner.

## Switches (no migration)

- `MHP_APPLICATION_LEADS_SINCE`: an ISO time such as `2026-12-10T00:00:00Z`. When unset the handoff is **off** and
  nothing changes. Applications received before this time are never copied automatically; HQ shows them as "Received
  before Leads were connected".
- `MHP_APPLICATION_LEADS_SKIP`: comma-separated application IDs to hold back, such as test records. HQ shows them as
  "Held back".
- The lead owner is the existing `R72_GROUP_HQ_INBOX_SCOPES` `mhp` owner, the same one book sign-ups use. No new
  setting.

## Rollout (for Codex to review and run)

1. Review this PR, then merge it into the production release branch. Nothing changes on deploy until
   `MHP_APPLICATION_LEADS_SINCE` is set.
2. Run `docs/ops/mhp-application-review-readonly.sql` read-only against production. It returns application IDs,
   dates, sources, email domains and a classification (genuine, duplicate, review or test), with no names, emails,
   phones or answers.
3. Put the test IDs (and any duplicates you choose to hold back) into `MHP_APPLICATION_LEADS_SKIP`.
4. Forward only: set `MHP_APPLICATION_LEADS_SINCE` to the deploy time and redeploy. Check the start-up line
   `mhp.application-leads.readiness` shows `mode: automatic`. Submit one synthetic application, check its lead, then
   archive it and add its ID to the skip list.
5. Backfill (separate decision): move `MHP_APPLICATION_LEADS_SINCE` back to before the earliest genuine application and
   redeploy. The next owner visits to HQ › Applications bring them in, 25 per visit. Follow-ups for old applications are
   due one working day after each was received, so they show as overdue, which is accurate. Only the latest 200
   applications are visible to the catch-up (the limit of `mhp_list_applications`).
6. Rollback: unset `MHP_APPLICATION_LEADS_SINCE`. Leads already made stay, and the form is unaffected.

## Tests

- `orchestrator/test/mhp-application-leads.test.ts` (unit tests): the confirmation, honeypot, a throw or a hang in the
  handoff, the HQ column, deterministic command text and due dates, settings parsing, and logs without personal data.
- `orchestrator/test/db/mhp-application-crm.integration.test.ts` (disposable PostgreSQL at the production migrations,
  real logins, real route): new contact, existing contact, duplicate and concurrent delivery, failure at each step with
  recovery from HQ, refused or missing lead owner, and the start time, hold-back list, test address and archived record.
  CI: `.github/workflows/mhp-application-leads-proof.yml`.
