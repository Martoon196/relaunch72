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
   - **Provider.** The message goes to Postmark on the connection's own
     server token and the transactional `outbound` stream, carrying metadata
     `ghq_message_id`.
3. **Settling.** The answer is settled under the lease:
   - accepted → `provider_accepted`;
   - refused → `failed`;
   - busy → retried after 1, 5, 15, 60 and 240 minutes;
   - no answer → kept as `dispatching` until the lease runs out.
4. **After a lost answer.** The next claim must **look the message up at the
   provider** by its `ghq_message_id` before sending again.
   - If the provider has it, it is recorded as accepted.
   - If a re-check now refuses the send, it is looked up but never sent.
5. **Delivery.** A sweeper (every minute, when on) checks accepted messages
   for delivery for 7 days:
   - delivered → `delivered`;
   - bounced → `failed` with the bounce reason.

Only the lease holder can settle an attempt, so two workers, a double click or
a retried request never send twice.

## On the lead timeline

Each sent email shows:

- the member of staff who sent it;
- the business sender;
- its state: `queued` (with a hold reason if held), `dispatching`,
  `provider_accepted`, `delivered` or `failed` (with the failure code);
- attempts, the next try, and a history of what happened (retry scheduled, no
  answer, looked up, accepted, delivered, bounced, failed).

## Configuration

| Setting | Default | Meaning |
| --- | --- | --- |
| `GHQ_STAFF_EMAIL` | `off` | `off`: nothing is handed over and messages stay queued. `stub`: an in-memory provider that reaches nobody. `live`: Postmark. |
| `GHQ_STAFF_EMAIL_BRANDS` | `kp` | The brands whose staff email may be handed over. |

The brand's connection is also gated by the existing switches:

- `EMAIL_CONNECT=enabled`;
- bounce handling on;
- `EMAIL_CONNECTION_KEY` (needed to open the server token).

Owner actions on the bridge:

- `senderBind {senderId, transport}`: send this email sender through the
  brand's connection, or back to `test`.
- `staffEmailStatus`: whether the brand's connection would send now, its
  domain, and which senders are on it.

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
5. **Deployment:**
   - set `GHQ_STAFF_EMAIL=stub` and send to a test address first;
   - then set `GHQ_STAFF_EMAIL=live`.
