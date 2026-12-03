# Property Predator sign-ups into Growth HQ: import plan and sign-up flow

This round is preparation and a dry run only. It adds a zero-write **import plan** for Property Predator accounts
in the Property Predator CRM workspace, read-only checks for both production databases, and an account of why new
sign-ups do not yet reach Growth HQ. Nothing here writes to a CRM, changes an environment, or touches Property
Predator's affiliate data.

## What already exists (reviewed)

| Path | Where | State |
| --- | --- | --- |
| Account export (snapshot v2) | Property Predator `backend/services/growth_hq_export.py`, `POST /api/internal/growth-hq/account-snapshots` | On master. Immutable, hashed, signed pages: account ID, email, sign-up time, name and company when set, Google-verified identity, the account's own affiliate, and its original referral. It carries **no consent or contact preferences** and no phone. Auth: `GROWTH_HQ_EXPORT_CLIENT_ID=growth-hq` and `GROWTH_HQ_EXPORT_READ_TOKEN`, which `render.yaml` does not declare. |
| Snapshot verifier + preview | relaunch72 `orchestrator/src/legacy-import/property-predator-snapshot-*.ts` | Verifies every page and hash. v2 is **authorised for zero-write preview only**: `LegacyLeadImportService.stage()` refuses it. |
| Legacy importer | relaunch72 `legacy-import/service.ts` (migrations 0019, 0020, 0030) | Dry run, then stage, then commit, with receipts keyed by source record ID. It matches only on verified identities, so every password sign-up would be quarantined as `no_verified_identity`. It never reads the live-event account links. |
| Live sign-up events | relaunch72 receiver `POST /api/external-events/v1/property-predator` and the Growth projector (0016–0018) | Composed in `server/index.ts`, **dark** until `PROPERTY_PREDATOR_EXTERNAL_EVENTS_ENABLED=true` with its key, secret, workspace and the two dedicated database URLs. `identity.account.created` links the account by source ID in `app.contact_source_identities`. Otherwise it matches **any** email point in the workspace, verified or not, or creates a lead with email permission "unknown". |
| Group HQ | `app/services/operator_tools.py` `crm_sync_property_predator` | Pulls Property Predator leads from the relaunch72 workspace. It never talks to Property Predator directly. |

## The import plan (this PR)

`orchestrator/src/legacy-import/property-predator-import-plan.ts`, run with `npm --prefix orchestrator run
snapshot:import-plan`. It verifies the complete snapshot, then reads, in two **READ ONLY** transactions:

- through `r72_import_command`, earlier import receipts and the email points in the workspace;
- through `r72_web`, the live-event account links. Migration 0016 gives `r72_import_command` no read of
  `app.contact_source_identities` (the integration test proves the refusal), so those links are read as a member.

It then classifies every account. The order is:

1. **Test**, if the operator held it back (`--hold-back <id>`), it uses a reserved test domain, its address is a
   "test" address, or it is on an internal domain (`--internal-domain`). A test is never imported, even if already
   linked.
2. **Source ID**: a live-event link or an import receipt. One active contact means an **existing match**. Several
   contacts, an archived or deleted contact, or an email that belongs to a different contact means **needs review**.
3. **Verified email**: only a Google-verified account email can match an existing contact. A password account's
   email is unverified, so if a contact already holds it, the account goes to **needs review**. Such an email never
   merges silently. This is stricter than the live projector, which matches any email.
4. Otherwise it is a **new lead**: the original account ID as the source record, the sign-up time as the original
   created time, the email, name and company when set, and the referral.

**Needs review** also covers:
- the same email on several Property Predator accounts;
- an email that is shared or quarantined in Growth HQ;
- one email on several contacts;
- a duplicate account ID;
- a referral whose affiliate is missing or whose code does not match (`referral_attribution_unresolved`).

Referral attribution keeps the affiliate ID, the referral ID and the time the referral was attached. The affiliate
code stays inside the snapshot and the import batch. Affiliate accounts, tracking links, commissions and payouts
stay in Property Predator. Owning an affiliate account is a flag on the lead, nothing more.

The report has:
- counts of new leads, existing matches (by source ID or verified email), tests and needs review;
- review and test reasons;
- affiliate-referred counts by outcome;
- a comparison with the admin-PDF baseline (74 accounts, 1 already linked, 1 test, 72 candidates, 9 referred, all
  of them candidates), listing each difference;
- `planSha256`, which is the same on every run over unchanged data, so a repeat run shows whether anything moved.

The report contains no email, name, company or affiliate code.

## Contact preferences: the export must carry them before any commit

Property Predator records preferences that snapshot v2 does not carry:
- `users.marketing_consent`, `partner_consent` and `marketing_unsub`;
- `contact_preferences`: phone, call consent and text consent;
- the `contact_consent_log` history.

The plan therefore marks every email's marketing permission as **unknown**. That is correct for an account that never
ticked the box. It is **wrong for an account that unsubscribed**: importing it as "unknown" would lose an opt-out.

Before any commit, Property Predator's export needs a per-account `contactPreferences` block, and Growth HQ's verifier
needs to accept it. The block:
- `emailMarketing`: `granted` | `withdrawn` | `not_recorded`, plus `recordedAt`, source and policy version from the
  consent log;
- `partnerMarketing`, in the same form;
- `phone` (as stored), `call` and `text`, with their recorded times.

This changes the export contract, so it is Property Predator lane work with independent review. Until then:
`not_recorded` imports as "unknown"; `withdrawn` must import as an opt-out or the account must be held back; a phone
is added only with its recorded consent.

## New sign-ups: where the flow stops

1. **Property Predator does not emit sign-up events.**
   - Master has the outbox schema (`conversion_event_outbox`) and the event contract, but nothing enqueues
     `identity.account.created` at registration or Google sign-up. There is no dispatcher and no delivery switch.
   - The producer, dispatcher worker, preflight and a reconcile command for existing accounts exist only on the
     unmerged branch `claude/property-predator-growth-event-activation` (30 Aug 2026). That branch no longer shares
     history with master: it differs by 371 files and about 64,000 deleted lines. It has to be re-ported onto
     current master, not merged.
   - Even that branch produces only `identity.account.created`. `privacy.consent.updated` and
     `affiliate.referral.attributed` are in both contracts but nothing produces them.
2. **The Growth HQ receiver is dark.**
   - It needs `PROPERTY_PREDATOR_EXTERNAL_EVENTS_ENABLED=true`, `..._KEY_ID`, `..._HMAC_SECRET_BASE64URL`,
     `..._WORKSPACE_ID` (the Property Predator CRM workspace) and `..._TRUSTED_PROXY_ADDRESSES`.
   - It also needs `DATABASE_EXTERNAL_EVENT_COMMAND_URL` and `DATABASE_WEBHOOK_URL`, and the journey runtime must be
     ready for that workspace.
   - `GET /health` reports `property_predator_external_events` with enabled, ready and blockers.
3. **Group HQ** only reads what lands in the relaunch72 workspace. It needs no change once leads arrive there.

What needs wiring, in order:

1. Re-port the sender to Property Predator master. That means:
   - enqueue `identity.account.created` in the same transaction as account creation, for both password and Google
     sign-ups;
   - enqueue `privacy.consent.updated` on registration, on preference changes and on unsubscribe;
   - enqueue `affiliate.referral.attributed` when a referral is attached;
   - add the dispatcher worker, with delivery off by default.
2. Configure the shared key and secret on both sides, and the receiver's workspace and database identities.
3. Turn on delivery, then the receiver. Then send one synthetic sign-up and check the shadow receipt, the projection
   and the lead.
4. The backfill (this import) covers accounts created before step 3. Accounts created after it arrive by event and
   link by source ID, so a later import run shows them as existing matches, not new leads.

Live events and the import must use the same workspace. Run the plan again after events are switched on: any
account that arrived by event shows up as `source_id_live_event`.

## Runbook for Codex (read-only)

1. Run `docs/ops/property-predator-signup-import-source-readonly.sql` against Property Predator production.
   - Record the totals and the per-account flags.
   - Note the test account's ID.
   - Record any sign-ups after the admin PDF.
   - Confirm the outbox is empty.
2. Run `docs/ops/property-predator-signup-import-growth-readonly.sql` with `-v ws=<Property Predator CRM workspace>`.
   - Confirm the one live-event link and that no earlier import exists.
   - Pick a workspace owner or admin user ID for `--user`.
3. Check that the export credentials are set on the Property Predator service, presence only:
   `GROWTH_HQ_EXPORT_CLIENT_ID` and `GROWTH_HQ_EXPORT_READ_TOKEN`. If they are not set, stop. Setting them is an
   environment change that needs the founder's approval.
4. Take a snapshot into a private temporary directory outside any repository. It holds personal data, so delete it
   after step 5. With 74 accounts one page is enough; if `nextCursor` is set, fetch
   `GET .../{snapshotId}/pages?cursor=...` and save all pages as a JSON array.

   ```bash
   curl -sS -X POST "https://propertypredator.com/api/internal/growth-hq/account-snapshots?pageSize=500" -H "Authorization: Bearer $GROWTH_HQ_EXPORT_READ_TOKEN" -H "X-Growth-HQ-Client: growth-hq" -H "Idempotency-Key: pp-import-plan-$(date +%Y%m%d%H%M)" -H "Content-Length: 0" -o "$TMPDIR/pp-snapshot.json"
   ```

5. Within 15 minutes of the snapshot (the verifier's freshness window), with `DATABASE_IMPORT_COMMAND_URL` and
   `DATABASE_WEB_URL` for production:

   ```bash
   npm --prefix orchestrator run snapshot:import-plan -- --fixture "$TMPDIR/pp-snapshot.json" --workspace <ws> --user <manager> --confirm zero-write-preview --hold-back <test account id> --internal-domain propertypredator.com
   ```

6. Report back:
   - `counts`, `existingMatchesBy`, `affiliateReferred`, `reviewReasons`, `testReasons`, `baseline.differences` and
     `planSha256`;
   - for each needs-review row, its account ID and reason.

   Delete the snapshot file.

## Before a commit (next round, not this one)

1. The `contactPreferences` export block described above, and Growth HQ's verifier for it.
2. A reviewed change to allow v2 (or v3) staging for this source. The commit must also:
   - create password sign-ups with an unverified email instead of quarantining them, using this plan's rules;
   - re-check live-event links inside the commit transaction. That needs a migration granting `r72_import_command`
     select on `app.contact_source_identities` under the workspace-manager policy. The migration number must be
     agreed with the open branches (0161–0164 are taken).
3. The live projector links a later event for an imported account by email, not by import receipt. An account whose
   email changed between the import and its first event would get a second contact. Either the projector also
   consults import receipts, or the import happens only after the sender's reconcile.

## Tests

- `orchestrator/test/property-predator-import-plan.test.ts`:
  - the admin-PDF shape (74, 1, 1, 72 and 9) matches the baseline, and drift is reported field by field;
  - source ID first, then verified email, and an unverified email never merges;
  - every ambiguous case goes to review;
  - test-account rules;
  - no email, name, company or code in the report, and a repeatable digest;
  - verification before any read;
  - the command line.
- `orchestrator/test/db/property-predator-import-plan.integration.test.ts`, on disposable PostgreSQL at the release
  migrations with the real roles:
  - a live-event link made by the real projector, a verified-email match, a password collision, new leads and a
    referral;
  - the import role is refused on the link table;
  - zero writes;
  - workspace isolation, and a non-member reads nothing.
- CI: `.github/workflows/property-predator-import-plan-proof.yml`.
