# Named staff on the Group HQ CRM bridge (0160)

Staff sell and contact leads for the founder's brands from Group HQ. Every
CRM read and write over the signed bridge
(`POST /api/group-hq/inbox/crm`) runs as the signed-in person's own RL72 user.
It never runs as the configured brand owner.

## Identity on every call

1. Group HQ signs the request and sends the person's `actorEmail`. When it
   knows the person's RL72 user ID, it also sends `actorUserId`.
2. RL72 calls `app_private.ghq_staff_actor(email, workspace)`. This finds the
   RL72 user and requires an active workspace membership.
3. If Group HQ sent an `actorUserId` that does not match the resolved user,
   RL72 refuses with 409 `actor_mismatch`.
4. Every staff transaction checks `can_write_workspace` again before it does
   any work. A revocation therefore takes effect on the next request. Revoked
   members get 403 `forbidden_scope`.
5. Founder aliases in `R72_GROUP_HQ_INBOX_SCOPES` (`actorEmails`) have their
   own path:
   - They act as themselves when they hold a managing membership.
   - Otherwise they fall back to the owner identity, exactly as before 0160.
   - Owner-path actions (`create`, `link`, `activity`, WhatsApp) stay limited
     to them. Staff get 403 `owner_only`.

## Three separate fields

| Field | Where it lives |
| --- | --- |
| Who acted | `app.activities.actor_user_id`, and `ghq_crm_messages.queued_by_user_id` for sends |
| Current lead owner | `app.contacts.owner_user_id`. Reassignment writes `crm.contact.assigned` with from/to |
| Sender the customer sees | `ghq_crm_messages.sender_id`, which points to an owner-managed `ghq_crm_senders` row |

The actor references a membership with `ON DELETE RESTRICT`. Revocation keeps
the membership row and only sets its status to `revoked`, so past activity
keeps its name.

Every message activity also stores `actorName` in its metadata as a fallback
label.

Replies are tied to the inbound message's sender and contact point. Naming
another sender gives 409 `sender_mismatch`.

## Contact permission

`ghq_point_blocked` runs inside the queue function, under the same lock as the
send. It refuses with 409 for any of these:

- The point's `consent_status` is `opted_out`.
- The latest suppression event for that channel is a suppression.
- A consent was withdrawn or denied.
- The contact is archived.
- The point is removed or belongs to another channel.

## Actions

**Staff and managers:**

- `staffWhoAmI`
- `staffQueue`: view `all`, `mine` or `unassigned`. Each lead carries its
  `nextTask` (soonest open task: title, due date, assignee).
- `staffLead`: the contact, points with their per-channel block reason,
  opportunities, stages, open tasks (with `rowVersion`, `createdBy`) and
  `nextTask`, the named timeline (task items carry the task with who created
  and who completed it), messages, assignees and senders
- `staffNote`, `staffCall`, `staffAssign`, `staffMoveStage`,
  `staffAppointment`, `staffUpdateContact`, `staffSend`
- `staffCreateTask`: title, due date (with a timezone) and assignee (default:
  the person creating it), through the CRM's own task command. An assignee
  who cannot write in the brand is `assignee_unavailable`. The task table has
  no creator column; the `crm.task.created` activity records who created it.
- `staffCompleteTask`: contact, task and `expectedRowVersion`, through the
  CRM's own command. A task that is not this lead's in this brand is
  `task_not_found`; one already completed by someone else is `task_closed`;
  an older version of an open task is `stale_record`.
- `staffActivity`: totals (including `tasksCreated` and `tasksCompleted`)
  and items per person over a date range of up to 400 days. Staff see only their own.
- `staffSenders`

**Managers only (owner/admin):**

- `staffTeam`
- `staffGrant` and `staffRevoke`: sales memberships only. A manager cannot
  change their own membership.
- `senderSave` and `senderSetStatus`

All writes take a `commandKey` and are idempotent through
`app.command_receipts`.

## Adding a brand

Each brand is one entry in `R72_GROUP_HQ_INBOX_SCOPES`, with its own workspace,
pipeline and owner. Prop Invest UK is `piuk` and KPUK is `kp`. Adding
`hnh`, `ordris` and the other brands uses the same entry; it needs no code.
Staff access is per workspace. A grant on one brand gives nothing on another.

## Transport

0160 allows only `transport = 'test'` senders:

- With `GHQ_STAFF_TEST_TRANSPORT=enabled`, an in-memory recorder delivers
  each message and marks it `test_delivered`.
- Without it, a message stays visibly `queued` and nothing leaves the system.

Live email, SMS and WhatsApp rails for PIUK and KPUK need a later migration
that adds the transport kinds and wires each one.

## Release

1. Apply 0160. The previous build stays ready after it, and the 0160 build is
   ready while 0160 is pending (see `runtime-readiness.ts`).
2. Deploy, then grant a test sales member on one brand from Group HQ. Prove:
   - the person's name appears on the timeline;
   - a second brand is refused with 403;
   - revocation refuses new work and keeps the history.
3. Invite real staff only after that proof.

Evidence: `test/db/group-hq-staff-crm.integration.test.ts` and
`test/group-hq-staff-crm.test.ts`. Both run in the
`ghq-inbox-crm-proof` workflow.
