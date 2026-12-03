-- Relaunch72 / Growth HQ production database, READ ONLY. For Codex, before the Property Predator import dry run.
-- Run as the owner or a read-only login inside a read-only transaction, with the Property Predator CRM workspace:
--
--   psql "$READ_ONLY_URL" -v ws=<PROPERTY_PREDATOR_EXTERNAL_EVENTS_WORKSPACE_ID> \
--     -f docs/ops/property-predator-signup-import-growth-readonly.sql
--
-- It returns IDs, dates and counts only: no email, name or phone. It changes nothing.
BEGIN READ ONLY;

-- 1. The workspace the receiver and the import must both use.
SELECT w.id AS workspace_id, w.slug, w.created_at FROM app.workspaces w WHERE w.id = :'ws'::uuid;

-- 2. Has any Property Predator event ever arrived? Zero rows means new sign-ups are not reaching Growth HQ by events.
SELECT event_type, disposition, count(*) AS events, min(received_at) AS first_at, max(received_at) AS last_at
FROM app_private.external_event_shadow_receipts
WHERE source = 'property_predator' AND workspace_id = :'ws'::uuid
GROUP BY 1, 2 ORDER BY 1, 2;

-- 3. Projected events (shadow receipts the Growth projector turned into CRM evidence).
SELECT event_type, count(*) AS projected, max(projected_at) AS last_at
FROM app_private.external_event_projection_receipts
WHERE source = 'property_predator' AND workspace_id = :'ws'::uuid
GROUP BY 1 ORDER BY 1;

-- 4. Accounts already linked by source ID through the live event path. The baseline expects exactly one.
SELECT identity.source_subject_id AS property_predator_account_id, identity.contact_id, identity.observed_at,
  CASE WHEN contact.deleted_at IS NOT NULL THEN 'deleted'
       WHEN contact.lifecycle_status = 'archived' THEN 'archived' ELSE 'active' END AS contact_state
FROM app.contact_source_identities identity
JOIN app.contacts contact ON contact.workspace_id = identity.workspace_id AND contact.id = identity.contact_id
WHERE identity.workspace_id = :'ws'::uuid AND identity.source_system = 'property_predator'
ORDER BY identity.observed_at;

-- 5. Earlier imports or staged snapshots for Property Predator in this workspace (expected: none).
SELECT source_system, status, row_count, imported_count, matched_count, quarantined_count, created_at, committed_at
FROM app_private.legacy_lead_import_batches
WHERE workspace_id = :'ws'::uuid AND source_system IN ('property-predator.accounts/v2', 'property-predator-v1')
ORDER BY created_at;
SELECT count(*) AS import_receipts
FROM app_private.legacy_lead_import_receipts
WHERE workspace_id = :'ws'::uuid AND source_system IN ('property-predator.accounts/v2', 'property-predator-v1');
SELECT snapshot_id, record_count, generated_at, staged_at
FROM app_private.property_predator_snapshot_manifests
WHERE workspace_id = :'ws'::uuid ORDER BY staged_at;

-- 6. What the workspace already holds, by contact source and lifecycle (for the existing-match denominator).
SELECT source, lifecycle_status, (deleted_at IS NOT NULL) AS deleted, count(*) AS contacts
FROM app.contacts WHERE workspace_id = :'ws'::uuid
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
SELECT dedupe_state, is_verified, consent_status, count(*) AS email_points
FROM app.contact_points WHERE workspace_id = :'ws'::uuid AND kind = 'email' AND deleted_at IS NULL
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

-- 7. A manager who can run the dry run (the CLI's --user). Returns user IDs and roles only.
SELECT m.user_id, m.role, m.status FROM app.workspace_memberships m
WHERE m.workspace_id = :'ws'::uuid AND m.status = 'active' AND m.role IN ('owner', 'admin')
ORDER BY m.role, m.user_id;

ROLLBACK;
