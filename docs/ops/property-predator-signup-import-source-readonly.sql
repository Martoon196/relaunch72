-- Property Predator production database (Neon), READ ONLY. For Codex, before the Growth HQ import dry run.
-- Run as a read-only login inside a read-only transaction. It changes nothing and returns no email, name, phone,
-- company or affiliate code: only account IDs, dates, flags and counts.
--
-- Baseline from the founder's admin-PDF reconciliation: 74 accounts, 1 already linked in Growth HQ (checked on the
-- Growth HQ side), 1 obvious test account, 72 import candidates, 9 affiliate-referred sign-ups (all candidates).
-- Report any difference from it.
--
-- If a statement fails because a table or column does not exist, record that: it is a finding, not something to fix
-- here.
BEGIN READ ONLY;

-- 1. One row per account. Use it to find the test account's ID (for --hold-back) and to confirm the nine referrals.
--    email_marketing: granted | unsubscribed | not_recorded. Growth HQ maps granted to "opted in" only once the export
--    carries it; not_recorded stays "unknown"; unsubscribed must arrive as an opt-out.
WITH google AS (
  SELECT DISTINCT identity.account_id
  FROM external_identities identity
  JOIN users source_user ON source_user.id = identity.account_id
   AND lower(trim(source_user.email)) = lower(trim(identity.email_at_link))
  WHERE identity.issuer = 'https://accounts.google.com' AND identity.email_verified = 1
), emails AS (
  SELECT lower(trim(email)) AS email, count(*) AS accounts FROM users GROUP BY 1
), accounts AS (
  SELECT u.id, u.created_at, lower(trim(u.email)) AS email,
    split_part(lower(trim(u.email)), '@', 2) AS domain,
    split_part(lower(trim(u.email)), '@', 1) AS local_part,
    coalesce(u.marketing_consent, 0) AS marketing_consent,
    coalesce(u.partner_consent, 0) AS partner_consent,
    coalesce(u.marketing_unsub, 0) AS marketing_unsub
  FROM users u
)
SELECT a.id AS account_id,
  a.created_at AS signed_up_at,
  CASE WHEN g.account_id IS NOT NULL THEN 'google' ELSE 'password' END AS signup_method,
  (r.id IS NOT NULL) AS affiliate_referred,
  r.affiliate_id AS referring_affiliate_id,
  r.created_at AS referral_attached_at,
  (ra.id IS NULL AND r.id IS NOT NULL) AS referral_affiliate_missing,
  (own.id IS NOT NULL) AS owns_affiliate_account,
  CASE WHEN a.marketing_unsub = 1 THEN 'unsubscribed'
       WHEN a.marketing_consent = 1 THEN 'granted' ELSE 'not_recorded' END AS email_marketing,
  CASE WHEN a.marketing_unsub = 1 THEN 'unsubscribed'
       WHEN a.partner_consent = 1 THEN 'granted' ELSE 'not_recorded' END AS partner_marketing,
  (cp.phone IS NOT NULL AND cp.phone <> '') AS has_phone,
  coalesce(cp.call_consent, 0) = 1 AS call_consent,
  coalesce(cp.text_consent, 0) = 1 AS text_consent,
  (e.accounts > 1) AS email_on_several_accounts,
  CASE
    WHEN a.domain ~ '(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$' THEN 'reserved test domain'
    WHEN a.domain = 'propertypredator.com' THEN 'internal domain'
    WHEN a.local_part ~ '(^|[._+-])test' THEN 'test address'
    ELSE ''
  END AS test_hint
FROM accounts a
LEFT JOIN google g ON g.account_id = a.id
LEFT JOIN affiliate_referrals r ON r.referred_account_id = a.id
LEFT JOIN affiliates ra ON ra.id = r.affiliate_id
LEFT JOIN affiliates own ON own.account_id = a.id
LEFT JOIN contact_preferences cp ON cp.account_id = a.id
LEFT JOIN emails e ON e.email = a.email
ORDER BY a.id;

-- 2. Totals to compare with the baseline and with the Growth HQ dry run.
WITH google AS (
  SELECT DISTINCT identity.account_id
  FROM external_identities identity
  JOIN users source_user ON source_user.id = identity.account_id
   AND lower(trim(source_user.email)) = lower(trim(identity.email_at_link))
  WHERE identity.issuer = 'https://accounts.google.com' AND identity.email_verified = 1
)
SELECT
  (SELECT count(*) FROM users) AS accounts,
  (SELECT count(*) FROM users u JOIN google g ON g.account_id = u.id) AS google_verified,
  (SELECT count(*) FROM affiliate_referrals r JOIN users u ON u.id = r.referred_account_id) AS affiliate_referred,
  (SELECT count(*) FROM affiliate_referrals r LEFT JOIN affiliates a ON a.id = r.affiliate_id
     WHERE a.id IS NULL) AS referrals_with_missing_affiliate,
  (SELECT count(*) FROM affiliates) AS affiliate_accounts,
  (SELECT count(*) FROM users WHERE coalesce(marketing_consent, 0) = 1 AND coalesce(marketing_unsub, 0) = 0) AS email_marketing_granted,
  (SELECT count(*) FROM users WHERE coalesce(marketing_unsub, 0) = 1) AS unsubscribed,
  (SELECT count(*) FROM users WHERE coalesce(partner_consent, 0) = 1 AND coalesce(marketing_unsub, 0) = 0) AS partner_marketing_granted,
  (SELECT count(*) FROM contact_preferences WHERE phone IS NOT NULL AND phone <> '') AS with_phone,
  (SELECT count(*) FROM contact_preferences WHERE call_consent = 1) AS call_consent,
  (SELECT count(*) FROM contact_preferences WHERE text_consent = 1) AS text_consent,
  (SELECT count(*) FROM (SELECT lower(trim(email)) FROM users GROUP BY 1 HAVING count(*) > 1) d) AS shared_emails,
  (SELECT max(created_at) FROM users) AS latest_signup;

-- 3. Sign-ups per day over the last 45 days: anything after the admin PDF is new live data to flag.
SELECT left(created_at, 10) AS day, count(*) AS signups
FROM users
WHERE created_at >= to_char((now() AT TIME ZONE 'UTC') - interval '45 days', 'YYYY-MM-DD')
GROUP BY 1 ORDER BY 1;

-- 4. Is anything queued for Growth HQ? On master nothing enqueues sign-up events, so 0 rows is the expected (gap)
--    answer. Any rows mean a sender branch was deployed: report the counts by type and state.
SELECT event_type, state, count(*) AS events, min(created_at) AS first_at, max(created_at) AS last_at
FROM conversion_event_outbox GROUP BY 1, 2 ORDER BY 1, 2;

-- 5. Has the account export ever been used? Rows here mean a snapshot was taken.
SELECT count(*) AS snapshots, max(created_at) AS latest_snapshot
FROM growth_hq_account_export_snapshots;

ROLLBACK;
