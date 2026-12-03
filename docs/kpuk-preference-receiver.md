# KPUK portal preferences into Growth HQ: the receiver

Status, 3 December 2026:
- **This branch:** `claude/kpuk-preference-receiver`, from the live release branch `codex/creative-studio-limits-20261109` (ebb73d8).
- **Off.** The route answers 404 until both `R72_KPUK_PREFERENCE_*` variables are set. Nothing is configured on Render, and migration 0161 has not been applied anywhere live.
- **Portal side:** kpuk-deal-portal PR #9 (`claude/kpuk-portal-preference-sync`), also off by default.

## What it receives

The signed KPUK contract the Investor Brief intake already uses, on its own path and with its own secret:

```
POST /api/integrations/kpuk/contact-preferences/v1
X-KPUK-Timestamp, X-KPUK-Signature: hex HMAC-SHA256(secret, "<ts>\nPOST\n<path>\n" + body), 300 s window

{ eventId, type: "kpuk.contact_preference.changed", occurredAt, sequence,
  preference: { investorId, email, channel: "email", purpose: "marketing",
                state: "unsubscribed" | "paused", previousState, source: "unsubscribe_link" | "admin" | "brevo_blocklist" } }

200 { eventId, status: "accepted", outcome: "applied" | "kept_unsubscribed" | "stale" }
401 bad signature or timestamp · 400 not this event · 409 eventId reused with another body · 413 over 4 KiB
503 not ready (0161 pending, integration user suspended, database down): the portal keeps the event and retries it
```

`outcome` is extra information. The portal only reads `eventId` and `status`.

## Contract review against the live CRM rules

Before building, I checked the contract and the portal's draft receiver rules against what Growth HQ enforces today (release branch at ebb73d8, migrations 0001–0160).

| # | Live rule | What it means for this receiver |
|---|---|---|
| 1 | `app_private.ghq_point_blocked` (0160) is the staff one-to-one send gate. It refuses a send when the point's `consent_status` is `opted_out`, when **any** purpose's latest email suppression is `suppressed`, or when **any** purpose's latest email consent is `denied` or `withdrawn`. | A marketing unsubscribe written as `consent_status`, as a suppression or as a withdrawn consent would **stop staff replying** to that investor. PR #9's draft wording ("`consent_status` for marketing email, plus a suppression for unknown addresses") would have done this. **Changed:** the receiver writes none of them. |
| 2 | `contact_points.consent_status` is a compatibility hint only (0014). Outbound eligibility (`consent-pg/eligibility.ts`) never reads it. | Not a place for a preference in any case. |
| 3 | `communication_suppression_events` and `communication_consent_events` need a `contact_point_id` (foreign key to the point). | An unknown address could not be recorded there without creating a contact and a point, which the rules forbid. |
| 4 | Eligibility only evaluates a **verified** point. Points made by the Investor Brief intake are unverified. | Even a correct consent-ledger write would not be seen by eligibility for most KPUK investors. |
| 5 | `app_private.email_address_blocks` (0153) is the email-wide ledger (hard bounces, spam complaints, provider unsubscribes) that every send guard for the Martin Howard Property and Property Predator workspaces reads. It is pinned to those two workspaces. | Wrong place: it is not Key Properties, and its blocks are email-wide, not marketing only. Untouched. |
| 6 | Ordering. The portal's `sequence` is global and increases in commit order per investor. | Compatible as it is. The receiver keeps one cursor per portal investor. Equal or lower is stale. |
| 7 | Idempotency. The portal re-sends the stored body byte for byte with the same `eventId`. | The receiver stores the body's SHA-256 per event. Same hash: replay. Different hash: 409. |
| 8 | The brief intake acts as an integration user with an active Key Properties membership. | The same pattern. It may be the same user as the brief intake, but with its own secret. Both are refused if they match the brief or inbox secret. |

**The contract needs no change on the portal side.** What changed is where Growth HQ keeps the state, and the PR #9 doc's activation and pilot steps (updated on that branch).

## What it stores (migration 0161)

All in `app_private`, behind the new function-only role `r72_kpuk_preference_definer`, scoped to the caller's current workspace:

- `kpuk_marketing_preferences`: one row per workspace and address. It holds the state (`unsubscribed` / `paused`), source, the latest portal investor id, and a matched email point if there was one (informational, no foreign key). It also keeps the first and last event and times. No delete grant. The address, first event and first time are never updated.
- `kpuk_preference_cursors`: the last sequence applied per portal investor.
- `kpuk_preference_events`: every event once, with the body hash, sequence, state, source, outcome, matched-point count, times and the receiving user. No address.

Two functions:
- `kpuk_preference_apply(...)`: `r72_crm_command` only. It needs an active member allowed to write in the current workspace. It applies these rules, in this order, under advisory locks (event, then investor, then address):
  1. replay or conflict;
  2. stale;
  3. a pause after an unsubscribe is kept as `kept_unsubscribed`;
  4. otherwise applied.
  Nothing is ever lowered or lifted.
- `kpuk_marketing_blocked(email, purpose)`: `r72_web` and `r72_crm_command`. For `marketing` it answers from the register. For `one_to_one` and `transactional` it always answers `{ blocked: false }`.

No contact, contact point, opportunity, task, activity, consent, suppression, `consent_status` or email block is created or changed. The SQL contract test checks this against the migration text.

### Who must ask it

Today Growth HQ sends no Key Properties marketing email; deal drops go out from the portal through Brevo. So nothing reads the register yet. **Any future Key Properties marketing send must call `app_private.kpuk_marketing_blocked(email, 'marketing')`.** Staff one-to-one email keeps using `ghq_point_blocked`, and transactional mail keeps its own gates. Neither reads the register.

## Tests

`orchestrator/test/db/kpuk-preference-intake.integration.test.ts`, on a disposable database with synthetic `.test` addresses:

1. **Receiver rules**, over real HTTP and the real roles:
   - It is off unless both variables are set. The config checks refuse a secret shared with the brief or inbox, and refuse the owner as actor. An unconfigured route answers 404.
   - It refuses a bad signature, the brief secret, a stale timestamp, malformed JSON, a wrong purpose, channel, state, source, address, investor or sequence, and a body over the size limit.
   - Two concurrent identical deliveries are accepted once. A replay is a no-op, and a changed body is 409.
   - A known investor (created by a real Investor Brief) is unsubscribed for marketing. After that:
     - `kpuk_marketing_blocked` blocks marketing and allows `one_to_one` and `transactional`;
     - every shared count is unchanged (contacts, points, opportunities, tasks, activities, suppressions, consents, email blocks, non-`unknown` `consent_status`);
     - eligibility answers exactly as before for `transactional`, `marketing` and `account_notice` on a verified point;
     - `ghq_point_blocked` is still NULL;
     - a member of staff queues a message, and queues a reply to an inbound message.
   - A pause after the unsubscribe answers `kept_unsubscribed`. A delayed older event answers `stale`. Neither changes the unsubscribe.
   - Pause (20), unsubscribe (22), then the delayed pause (21): `applied`, `applied`, `stale`, ending unsubscribed.
   - An unknown address is recorded for marketing, with no change to any shared count and no contact point.
   - The other brand's workspace has no rows. A suspended integration user gets 503.
2. **Rehearsal with the actual portal sender.** It imports kpuk-deal-portal's own `src/r72-preference-sync.js` and `src/db.js` and runs them on a second disposable database (the portal schema). The portal's fetch is pointed at this receiver on 127.0.0.1.
   - `restrictInvestor` queues events, and the first delivery is made to fail. `processR72PreferenceOutbox` holds that investor's later pause behind the failed unsubscribe and lets the other investor through. It then re-sends the same event.
   - Growth HQ ends with both addresses unsubscribed: one matched to the lead, one unknown with no lead. The outcomes are applied, kept_unsubscribed, applied, applied.
   - Setting the investor Active in the portal sends nothing and clears nothing. A later portal pause is delivered and kept as unsubscribed. A delayed copy of the first event is stale.
   - It runs when `KPUK_PORTAL_DIR` and `KPUK_PORTAL_TEST_DATABASE_URL` are set, and is skipped otherwise (as in CI, which has no portal checkout).

Also: the 0161 SQL contract test, the migration discovery and checksum test, and readiness tests for both deployment orders. For a pending 0161, this build answers 503 on the route. A 160-file build containing the successor bridge stays ready after 0161.

## Deploying (owner only; nothing done)

1. **Numbering.** The unreleased staff email drafts (claude/kpuk-staff-email, RL72 PR #139) also start at 0161. Whichever merges second renames its migrations to follow the other, re-pins the checksum (`src/db/kpuk-preference-schema.ts`) and re-runs the readiness and contract tests.
2. Release this build to Growth HQ first, then apply 0161. The released 2a615ab build has no bridge for 0161. Apply 0161 only once this build is on every service.
3. Choose the integration user: an active Key Properties member who can write, not the owner. The brief intake's user (`R72_KPUK_BRIEF_INTAKE_ACTOR_USER_ID`) qualifies.
4. Render, Growth HQ (a live setting, for the owner):
   - `R72_KPUK_PREFERENCE_ACTOR_USER_ID` = that user;
   - `R72_KPUK_PREFERENCE_SECRET` = a new random 32–256 character value, also set as the portal's `R72_PREFERENCE_SYNC_SECRET`. It must differ from the brief and inbox secrets.
5. Then follow the portal's pilot (kpuk-deal-portal `docs/kpuk-preference-sync.md`).

**Rollback:** unset either variable and redeploy. The route answers 404, and the portal keeps its events and retries them. The register stays; nothing reads it except a future marketing send.

## Still open

- **Re-subscribe.** Nothing lifts a row: setting a portal investor Active does not clear a Growth HQ restriction. Lifting needs agreed consent evidence and a new event type.
- **Showing it.** The register is not shown on the lead in Group HQ yet.
- **Backfill** of existing portal opt-outs and pauses (PR #8's dry run plans it).
