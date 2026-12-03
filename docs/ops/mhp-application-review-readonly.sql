-- Read-only review of saved One Lane Mentoring applications before the MHP Leads backfill.
-- Run as a read-only login inside a read-only transaction. It changes nothing and returns no names, emails, phones or
-- answers: only the application ID, when and from where it came, its status, the email's domain and a classification.
--
--   test       a synthetic or internal address: a reserved test domain (example.*, *.test, *.invalid, *.example,
--              *.localhost), a "test" address or name, or an MHP programme admin's own address
--   duplicate  another application from the same person (same prospect) was received earlier; the earliest is kept
--   review     not obviously a test, but shares a phone number with an application from a different person
--   genuine    everything else
--
-- Hold back the test rows with MHP_APPLICATION_LEADS_SKIP. Duplicates still get their own follow-up if backfilled (one
-- per application, on the same contact); hold them back too if one follow-up per person is preferred.
BEGIN READ ONLY;
WITH apps AS (
  SELECT a.id, a.prospect_id, a.created_at, a.source, a.status, lower(p.email::text) AS email, lower(a.name) AS name,
    nullif(regexp_replace(coalesce(a.phone,''), '[^0-9]', '', 'g'), '') AS digits
  FROM app_private.mhp_applications a JOIN app_private.mhp_prospects p ON p.id = a.prospect_id
), admins AS (
  SELECT lower(u.email::text) AS email FROM app_private.investor_programme_admins x JOIN app.users u ON u.id = x.user_id
), classified AS (
  SELECT apps.*,
    split_part(email, '@', 2) AS domain,
    row_number() OVER (PARTITION BY prospect_id ORDER BY created_at, id) AS nth,
    EXISTS (SELECT 1 FROM apps other WHERE other.digits IS NOT NULL AND length(other.digits) >= 9
      AND right(other.digits, 9) = right(apps.digits, 9) AND other.prospect_id <> apps.prospect_id) AS shared_phone
  FROM apps
)
SELECT id AS application_id, created_at, source, status, domain,
  CASE
    WHEN domain ~ '(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$' OR email ~ '(^|[._+-])test' OR name ~ '\mtest\M'
      OR email IN (SELECT email FROM admins) THEN 'test'
    WHEN nth > 1 THEN 'duplicate'
    WHEN shared_phone THEN 'review'
    ELSE 'genuine'
  END AS classification,
  CASE
    WHEN domain ~ '(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$' THEN 'reserved test domain'
    WHEN email IN (SELECT email FROM admins) THEN 'programme admin address'
    WHEN email ~ '(^|[._+-])test' OR name ~ '\mtest\M' THEN 'test address or name'
    WHEN nth > 1 THEN 'repeat application #' || nth || ' from the same person'
    WHEN shared_phone THEN 'phone also on another person''s application'
    ELSE ''
  END AS reason
FROM classified
ORDER BY created_at, id;
-- Totals by classification.
SELECT classification, count(*) FROM (
  SELECT CASE
    WHEN split_part(lower(p.email::text),'@',2) ~ '(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$'
      OR lower(p.email::text) ~ '(^|[._+-])test' OR lower(a.name) ~ '\mtest\M'
      OR lower(p.email::text) IN (SELECT lower(u.email::text) FROM app_private.investor_programme_admins x JOIN app.users u ON u.id=x.user_id) THEN 'test'
    WHEN row_number() OVER (PARTITION BY a.prospect_id ORDER BY a.created_at, a.id) > 1 THEN 'duplicate'
    ELSE 'genuine or review' END AS classification
  FROM app_private.mhp_applications a JOIN app_private.mhp_prospects p ON p.id = a.prospect_id) t
GROUP BY classification ORDER BY classification;
ROLLBACK;
