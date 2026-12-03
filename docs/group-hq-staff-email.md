# One-to-one staff email (Key Properties UK first)

Staff email a lead from the Growth HQ desk. The email goes out from an approved
KPUK business address, through KPUK's own email connection ("Connect email").
The lead timeline shows which member of staff sent it.

This builds on named staff access (migration 0160, `docs/group-hq-staff-crm.md`)
and adds migration `0161_group_hq_staff_email`.

## Three people, kept apart

For every staff email, three things are recorded separately:

- **Who sent it:** the member of staff (`ghq_crm_messages.queued_by_user_id`
  and the activity's `actor_user_id`).
- **Who owns the lead now:** `contacts.owner_user_id`. Each reassignment shows
  from → to.
- **What the customer sees:** the business sender (`sender_id`).
  - The display name is the sender's label.
  - The From and Reply-To are the sender's address.

The staff member's name never appears in the email.

## How a send works

1. **Queueing.** The desk calls `staffSend`. 0160's `ghq_message_queue`
   checks:
   - the person's write access to the brand;
   - the sender;
   - the contact point (opt-outs, suppressions, withdrawn permission);
   - for a reply, the sender the customer wrote to.

   The message is stored as `queued`.
2. **Handing it over.** If the sender is bound to the brand's connection
   (transport `postmark_connection`), `StaffEmailTransport` hands it over at
   once.
   - **Claim.** `ghq_email_dispatch_claim` takes a lease on the message under
     a row lock and re-checks:
     - the workspace is active;
     - the sender is active and still bound, and was bound before the message
       was queued;
     - the staff member can still write in the brand;
     - the contact point is not opted out, suppressed, withdrawn, removed or
       archived;
     - the message is under 72 hours old and has had fewer than 5 attempts.

     A failed check fails the message with that reason.
   - **Connection.** The brand's connection must be one the sender-protection
     rules would send through right now: verified, on the founder's
     allow-list, test or live, approved for live, not paused, not at its cap.
     - The sender's address must be on the connection's domain.
     - In test mode, only the connection's test addresses receive email.
     - Otherwise the message is **held**: it stays queued with the reason and
       is tried again every 15 minutes.
   - **Reservation.** One reservation is made against the brand's caps, with
     key `ghq:<message>:<attempt>`.
   - **Handover (0162).** `ghq_email_dispatch_handover` records, in its own
     committed transaction, that this attempt is about to reach the provider.
     If the lease was lost first, the reservation is released and nothing is
     sent.
   - **Provider.** The message goes to Postmark on the connection's own
     server token and the transactional `outbound` stream, carrying metadata
     `ghq_message_id`.
3. **Settling.** The answer is settled under the lease:
   - accepted → `provider_accepted`;
   - refused → `failed`;
   - busy → retried after 1, 5, 15, 60 and 240 minutes;
   - no answer → `unconfirmed` (see below).
4. **A worker that stops.** If the lease runs out:
   - before the handover, nothing can have reached the provider, so the next
     claim re-checks everything and sends (attempt + 1);
   - after the handover, the message becomes `unconfirmed`.
5. **Delivery.** A sweeper (every minute, when on) checks accepted messages
   for delivery for 7 days:
   - delivered → `delivered`;
   - bounced → `failed` with the bounce reason.

Only the lease holder can settle an attempt, so two workers, a double click or
a retried request never send twice.

### Ambiguous outcomes (`unconfirmed`, 0162)

Postmark may have accepted a message whose answer was lost, and its message
search can lag behind. So an empty search is **not** proof that nothing was
sent, and an `unconfirmed` message is **never sent again automatically**.

- Its only claim is `confirm`: a search by `ghq_message_id` that never sends.
- Found → the reservation is settled as sent and the message becomes
  `provider_accepted` (`reconciled`).
- Not found → it stays `unconfirmed` (hold reason `confirming`) and is looked
  up again after 2, 5, 15, 30 and 60 minutes, then every 3 hours.
- After 24 hours unconfirmed, the hold reason becomes `needs_review` (one
  `review_needed` event). It is still looked up every 6 hours until 7 days,
  then no longer. Staff see "Needs review: check with the contact before
  sending again". The owner can close the review (0163, below).
- Provider or connection unavailable → it stays unconfirmed and is looked up
  later.
- Lookups do not count as attempts; repeated `not_found` lookups are recorded
  once, not on every check.

### Owner review of `needs_review` (0163)

The owner of the brand sees every held email whose hold reason is
`needs_review` and that has not been reviewed (`staffEmailReviews`). Each one
shows:

- who sent it and the business sender;
- the contact, address and subject;
- when it was queued and when it was handed to Postmark (attempted);
- what Postmark has confirmed: `none` (with the lookups so far, the last and
  next lookup), `accepted`, `delivered`, `bounced`, `complained` or `failed`,
  with the time and code. `delivered` is reported only for a message whose
  state is `delivered` and that has a delivery time.

The owner can close a review with `staffEmailReviewClose {messageId,
outcome: "unconfirmed", reason, commandKey}`. `unconfirmed` is the only
outcome: the owner cannot mark an email delivered or failed.

`ghq_email_review_close` (owned by the 0160 definer role):

- requires an owner or admin of the workspace (`ghq:forbidden` otherwise; a
  member of staff gets 403 `owner_only` on the bridge first);
- accepts only an outbound email of this workspace that is still unconfirmed
  with hold reason `needs_review` (`review_not_open` otherwise, for example
  once a late lookup found it);
- writes one review row (outcome, reason, owner, owner's name, the message
  state and lookups at that moment, when it was attempted), one lead activity
  `crm.message.review_closed` and one `review_closed` event;
- **never changes the message.** It is not sent again. 0162's lookups continue
  on their schedule, so a late lookup, delivery or bounce still settles it,
  and the owner's screen and the lead timeline then show that evidence beside
  the review.

Duplicates: the same command key and payload is answered `replayed` with the
first result; the same key with another payload is `request_conflict`; a
second close of the same email with a new key is `review_closed`. Two
concurrent closes produce one review.

On the lead timeline, the review appears as "Email review closed: unconfirmed"
with the owner, the time and the reason, linked to the email and its current
delivery state.

Release order: apply 0163 first (a 0162 build stays ready on it), then deploy
this build.

### Customer replies (0164)

Every staff email is sent with its own `Message-ID` header,
`<ghq-{message id}@{sender's domain}>`. Postmark documents setting a custom
`Message-ID` through the send API's `Headers`. The message id is a random UUID
that only the recipient's copy carries. A reply names it in `In-Reply-To` or
`References`.

**Where replies arrive.** Postmark's inbound webhook posts each reply to the
brand's existing connection address:
`POST /api/provider-webhooks/postmark/conn-<workspace hex>`. It uses the same
Basic user and secret as the bounce webhooks. The workspace is always the
authenticated source's, never anything the email says. Only a workspace of a
Group HQ staff CRM brand records replies. Inbound bodies are read up to 10 MB
(attachments arrive inline); a larger one is refused, and Postmark retries it
and then shows it as an inbound error.

**When a reply is attached to a lead** (`ghq_email_inbound_record`, the
webhook's worker context only). All of these must hold in that workspace:

- a reference names one of this workspace's own staff emails that was handed
  to the provider, on that email's sender's domain;
- every such reference names the same contact (otherwise `ambiguous`);
- the reply was addressed to that email's business sender (To, Cc or the
  original recipient);
- it came from the very address that email went to;
- that contact detail and contact still exist and are not archived.

It then becomes an inbound message from the same business sender and contact
detail (so a staff reply leaves from the sender the customer wrote to), and a
`crm.message.received` activity on the lead, by "Customer (inbound)". The lead
timeline shows the reply text (Postmark's stripped reply, without the quoted
email) and which staff email it answers, with its subject and who sent it.

**Unmatched replies.** Anything else is kept unattached with its reason, and
nothing is attached by a guess (not by the sender's address alone, nor by the
subject). The reasons are:

- `no_reference`: it names none of our staff emails;
- `unknown_reference`: it names an id that is not this workspace's, was never
  handed over, or is on another domain;
- `ambiguous`;
- `recipient_mismatch`;
- `sender_mismatch`: for example, a forwarded email;
- `contact_unavailable`.

The owner sees unmatched and matched replies with `staffEmailInbound
{outcome}`, and Group HQ shows the unmatched ones in its Inbox.

**Retries.** Each provider inbound message is recorded once per workspace, by
its provider id and by its own `Message-ID` header. A retried or re-processed
delivery is answered `replayed` and writes nothing. Two concurrent deliveries
record one.

**Another brand.** A reply that reaches another brand's webhook is recorded
there, unattached; it can never reach this brand's leads or this brand's list.

Nothing here sends anything. Release order: apply 0164 first (a 0163 build
stays ready on it and answers inbound payloads as before), then deploy this
build.

### Bounces and complaints (0162)

A staff email's bounce reaches the existing Postmark webhook:
`POST /api/provider-webhooks/postmark/conn-<workspace hex>`, Basic auth with
the connection's source key and webhook secret.

**Provisioning.** "Connect email" (and Continue) now makes two webhooks at
that address, with the same Basic user and sealed secret:

- the Broadcast one, exactly as before (Bounce, SpamComplaint,
  SubscriptionChange; its id is the one saved on the connection);
- an `outbound` stream one with Bounce and SpamComplaint only.

The outbound one is found before it is made:

- one of ours with the right user, secret and both triggers is kept;
- any other webhook at our address on that stream (a duplicate, an old secret,
  other triggers) is deleted;
- it is created only when none fits;
- it is then verified at Postmark (one verify call if Postmark does not show it
  verified).

If Postmark cannot reach us, Connect stops at the webhook step and Continue
finishes it. "Repair bounce reporting" does the same for the outbound webhook
once the Broadcast one is confirmed, so pressing it again never adds a second
webhook. Disconnect deletes both of ours. Webhooks at any other address, and
the Broadcast webhook, are never touched by the outbound step.

- Only an authenticated connection source is used, and only its own Postmark
  server (another ServerID is answered 200 `ignored`).
- An `outbound` stream event without `ghq_message_id` metadata is ignored.
- `ghq_email_bounce_record` (worker context, the source's own workspace)
  accepts it only if the message is in that workspace, was handed over, and
  its provider MessageID and recipient match. Otherwise it answers
  `not_found` or `mismatch` and writes nothing, so another brand's webhook
  can never suppress a contact here.
- A hard bounce, spam complaint or unsubscribe writes a workspace email
  suppression (source `ghq.postmark.bounce`) for every live email point in
  the workspace with that address. A replayed event answers `replayed`.
- A hard or soft bounce fails the message; a complaint keeps its state and
  adds a `complained` event.
- The next send to that address is refused when queued (`email_bounced`, or
  `opted_out` for a complaint), and a message already queued fails at its
  claim.
- The event also counts towards the connection's bounce and complaint rates
  in sender protection.

These suppressions are in the CRM only; the 0153 block ledger covers only MHP
and PP.

## On the lead timeline

Each sent email shows:

- the member of staff who sent it;
- the business sender;
- its state: `queued` (with a hold reason if held), `dispatching`,
  `unconfirmed` (with `confirming` or `needs_review` and the next lookup),
  `provider_accepted`, `delivered` or `failed` (with the failure code);
- attempts, the next try, and a history of what happened (retry scheduled, no
  answer, looked up, needs review, accepted, delivered, bounced, complaint,
  failed).

A customer's reply (0164) shows as "Email reply received at <sender>", by
"Customer (inbound)", with the reply text and the staff email it answers (its
subject and who sent it). Staff answer it from the same business sender.

## Configuration

| Setting | Default | Meaning |
| --- | --- | --- |
| `GHQ_STAFF_EMAIL` | `off` | `off`: nothing is handed over and messages stay queued. `stub`: an in-memory provider that reaches nobody. `live`: Postmark. |
| `GHQ_STAFF_EMAIL_BRANDS` | `kp` | The brands whose staff email may be handed over. |

The brand's connection is also gated by the existing switches:

- `EMAIL_CONNECT=enabled`;
- bounce handling on (the staff bounce path is only wired when it is);
- `EMAIL_CONNECTION_KEY` (needed to open the server token).

Owner actions on the bridge:

- `senderBind {senderId, transport}`: send this email sender through the
  brand's connection, or back to `test`.
- `staffEmailStatus`: whether the brand's connection would send now, its
  domain, and which senders are on it.
- `staffEmailReviews`: open and closed reviews of `needs_review` emails (0163).
- `staffEmailReviewClose {messageId, outcome: "unconfirmed", reason,
  commandKey}`: close one review (0163).
- `staffEmailInbound {outcome: "unmatched" | "matched"}`: the brand's customer
  replies (0164).

Inbound replies (live mailbox setup, per brand, in Postmark):

- the server's inbound stream webhook set to the connection address above,
  with the connection's Basic user and secret in the URL. Postmark's inbound
  webhook documentation does not describe Basic auth; confirm it on the first
  live test;
- replies routed to the server's inbound stream: either forward the brand's
  business mailbox (for example `hello@`) to the server's inbound address, or
  point an inbound domain's MX at `inbound.postmarkapp.com` and use it as the
  business sender. The `To` header must still show the business sender;
- a first live check that Postmark keeps our `Message-ID` header on the sent
  email and that the reply's `In-Reply-To` names it.

## What KPUK needs before live sending

No KPUK email sender or connection exists in the code. The production database
could not be checked from this change. In order:

1. **Founder:** add the KPUK workspace to the email allow-list (founder page).
2. **KPUK owner:** in "Connect email":
   - connect the KPUK domain (for example `keypropertiesuk.co.uk`) with its
     from-address;
   - verify DKIM and the return path;
   - set the business name and postal address, and a test address;
   - send the test.
3. **Founder:** request go-live and approve it.
4. **Growth HQ:**
   - add the KPUK business sender (for example `hello@<kpuk domain>`) on
     `/team/senders`;
   - bind it to "KPUK email connection";
   - check that `staffEmailStatus` shows it on the connection's domain.
5. **Postmark `outbound` webhook.** Connecting KPUK makes it (see
   "Provisioning" above). Confirm that the connection log shows
   `email.connections.outbound_webhook` with `confirmed: true`. A business
   connected before this change gets it only through "Repair bounce
   reporting", and that button appears only after Go live could not confirm
   the Broadcast webhook.
6. **Deployment:**
   - apply 0162 first (a 0161 build stays ready on it), then deploy the build
     that contains 0162;
   - apply 0163 first (a 0162 build stays ready on it), then deploy the build
     that contains 0163;
   - apply 0164 first (a 0163 build stays ready on it), then deploy the build
     that contains 0164;
   - set `GHQ_STAFF_EMAIL=stub` and send to a test address first;
   - then set `GHQ_STAFF_EMAIL=live`.
