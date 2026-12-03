# Codex: Property Predator sign-up import, read-only checks

Base: `codex/creative-studio-limits-20261109` @ `7c26e04d`. Draft PR: Martoon196/relaunch72#149
(branch `claude/pp-signup-import`). Background: `docs/property-predator-signup-import.md`.

Everything below is read-only. Do not:
- stage or commit an import;
- change any environment, Render setting or DNS;
- enable the event receiver or the sender;
- copy any email, name or phone into a PR, ticket or log.

## 1. Property Predator production database (Neon)

```bash
psql "$PP_READONLY_URL" -f docs/ops/property-predator-signup-import-source-readonly.sql
```

Record:
- the totals (statement 2);
- the account ID of the test account (`test_hint`, or the one you know);
- the nine referred account IDs;
- any account on several emails or with a missing affiliate;
- any sign-up dated after the admin PDF (statement 3);
- the outbox rows (statement 4). Zero rows confirms that sign-ups are not being sent.

## 2. Growth HQ production database (relaunch72)

```bash
psql "$RL72_READONLY_URL" -v ws=<PROPERTY_PREDATOR_EXTERNAL_EVENTS_WORKSPACE_ID or the PP CRM workspace id> -f docs/ops/property-predator-signup-import-growth-readonly.sql
```

Record:
- shadow and projection receipts (expected: none, or one sign-up);
- live links (expected: exactly the one already-linked account);
- earlier imports (expected: none);
- one owner or admin user ID, for `--user` below.

## 3. Environment presence only (no values)

- Property Predator service `propertypredator-eu`: `GROWTH_HQ_EXPORT_CLIENT_ID`, `GROWTH_HQ_EXPORT_READ_TOKEN`
  (needed for step 4), and any `PROPERTY_PREDATOR_GROWTH_HQ_EVENT_*` (expected absent).
- relaunch72 web service:
  - `PROPERTY_PREDATOR_EXTERNAL_EVENTS_ENABLED`, `_KEY_ID`, `_WORKSPACE_ID`, `_HMAC_SECRET_BASE64URL`;
  - `DATABASE_EXTERNAL_EVENT_COMMAND_URL`, `DATABASE_WEBHOOK_URL`, `DATABASE_IMPORT_COMMAND_URL`, `DATABASE_WEB_URL`;
  - the `property_predator_external_events` block of `GET /health`.

If the export credentials are absent, stop after step 3 and report it. Setting them needs the founder's approval.

## 4. Dry run (zero writes)

Take the snapshot into a private temporary directory outside any repository, then run the plan within 15 minutes.
The commands are in `docs/property-predator-signup-import.md` under "Runbook". Use
`--hold-back <test account id> --internal-domain propertypredator.com`. Delete the snapshot file afterwards.

## 5. Hand back

- `counts`, `existingMatchesBy`, `affiliateReferred`, `reviewReasons`, `testReasons`, `baseline.differences` and
  `planSha256`;
- the needs-review rows (account ID and reason);
- the totals from steps 1 and 2;
- the environment presence from step 3.

Expected, from the admin PDF: 72 new leads, 1 existing match (`source_id_live_event`), 1 test, 0 needs review,
9 referred, all among the new leads. Any difference is a finding to report, not something to fix.
