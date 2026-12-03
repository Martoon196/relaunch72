import { SEO_LIMITS_CHECKSUM } from '../../src/db/seo-limits-schema.js';
import { WEBINARS_CHECKSUM, WEBINARS_MIGRATION } from '../../src/db/webinar-schema.js';
import { GROUP_HQ_SSO_CHECKSUM, GROUP_HQ_SSO_MIGRATION } from '../../src/db/group-hq-sso-schema.js';
import { OPERATOR_OAUTH_CHECKSUM, OPERATOR_OAUTH_MIGRATION } from '../../src/db/operator-oauth-schema.js';
import { PP_FOLLOWUP_CHECKSUM, PP_FOLLOWUP_MIGRATION } from '../../src/db/pp-followup-schema.js';
import { EMAIL_BLOCK_CHECKSUM, EMAIL_BLOCK_MIGRATION } from '../../src/db/email-block-schema.js';
import { SEO_BLOG_ATTACH_CHECKSUM, SEO_BLOG_ATTACH_MIGRATION } from '../../src/db/seo-blog-attach-schema.js';
import { EMAIL_CONNECTION_CHECKSUM, EMAIL_CONNECTION_MIGRATION } from '../../src/db/email-connection-schema.js';
import { EMAIL_PROTECTION_CHECKSUM, EMAIL_PROTECTION_MIGRATION } from '../../src/db/email-protection-schema.js';
import { EMAIL_ALLOWLIST_CHECKSUM, EMAIL_ALLOWLIST_MIGRATION } from '../../src/db/email-allowlist-schema.js';
import { AFFILIATE_CHECKSUM, AFFILIATE_MIGRATION } from '../../src/db/affiliate-schema.js';
import { MHP_BOOK_CRM_CHECKSUM, MHP_BOOK_CRM_MIGRATION } from '../../src/db/mhp-book-crm-schema.js';
import { GROUP_HQ_STAFF_CHECKSUM, GROUP_HQ_STAFF_MIGRATION } from '../../src/db/group-hq-staff-schema.js';
import { GROUP_HQ_STAFF_EMAIL_CHECKSUM, GROUP_HQ_STAFF_EMAIL_MIGRATION, GROUP_HQ_STAFF_EMAIL_CONFIRM_CHECKSUM,
  GROUP_HQ_STAFF_EMAIL_CONFIRM_MIGRATION, GROUP_HQ_STAFF_EMAIL_REVIEW_CHECKSUM,
  GROUP_HQ_STAFF_EMAIL_REVIEW_MIGRATION, GROUP_HQ_STAFF_EMAIL_REPLIES_CHECKSUM,
  GROUP_HQ_STAFF_EMAIL_REPLIES_MIGRATION } from '../../src/db/group-hq-staff-email-schema.js';
import assert from 'node:assert/strict';
import { CREATIVE_STUDIO_CHECKSUM } from '../../src/db/creative-studio-schema.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { discoverMigrations } from '../../src/db/migrate.js';

const migration1Url = new URL('../../src/db/migrations/0001_extensions_roles.sql', import.meta.url);
const migration2Url = new URL('../../src/db/migrations/0002_identity_workspaces.sql', import.meta.url);
const migration3Url = new URL('../../src/db/migrations/0003_crm_first_loop.sql', import.meta.url);
const migration4Url = new URL('../../src/db/migrations/0004_portal_sessions.sql', import.meta.url);
const migration5Url = new URL('../../src/db/migrations/0005_canonical_portal_identity.sql', import.meta.url);
const migration6Url = new URL('../../src/db/migrations/0006_customer_provisioning.sql', import.meta.url);
const migration7Url = new URL('../../src/db/migrations/0007_public_schema_hardening.sql', import.meta.url);
const migration8Url = new URL('../../src/db/migrations/0008_setup_delivery_recovery.sql', import.meta.url);
const migration9Url = new URL('../../src/db/migrations/0009_neon_integration_repairs.sql', import.meta.url);
const migration10Url = new URL('../../src/db/migrations/0010_delivery_lease_portability.sql', import.meta.url);
const migration11Url = new URL('../../src/db/migrations/0011_stable_chronology_defaults.sql', import.meta.url);
const migration12Url = new URL('../../src/db/migrations/0012_paid_checkout_provenance.sql', import.meta.url);
const migration13Url = new URL('../../src/db/migrations/0013_setup_delivery_provider_settlement.sql', import.meta.url);
const migration14Url = new URL('../../src/db/migrations/0014_conversion_journeys.sql', import.meta.url);
const migration15Url = new URL('../../src/db/migrations/0015_external_event_shadow_bridge.sql', import.meta.url);
const migration16Url = new URL('../../src/db/migrations/0016_property_predator_growth_evidence.sql', import.meta.url);
const migration17Url = new URL('../../src/db/migrations/0017_property_predator_growth_projector.sql', import.meta.url);
const migration18Url = new URL('../../src/db/migrations/0018_property_predator_journey_runtime.sql', import.meta.url);
const migration19Url = new URL('../../src/db/migrations/0019_legacy_lead_import_foundation.sql', import.meta.url);
const migration20Url = new URL('../../src/db/migrations/0020_legacy_lead_journey_board_materialization.sql', import.meta.url);
const migration21Url = new URL('../../src/db/migrations/0021_company_content_versions_and_approvals.sql', import.meta.url);
const migration22Url = new URL('../../src/db/migrations/0022_provider_operations_and_inbox_core.sql', import.meta.url);
const migration23Url = new URL('../../src/db/migrations/0023_provider_operation_dispatch.sql', import.meta.url);
const migration24Url = new URL('../../src/db/migrations/0024_mailgun_webhook_evidence.sql', import.meta.url);
const migration25Url = new URL('../../src/db/migrations/0025_property_predator_email_pilot_boundary.sql', import.meta.url);
const migration26Url = new URL('../../src/db/migrations/0026_database_installation_identity.sql', import.meta.url);
const migration27Url = new URL('../../src/db/migrations/0027_property_predator_founder_bootstrap.sql', import.meta.url);
const migration28Url = new URL('../../src/db/migrations/0028_operator_action_control_foundation.sql', import.meta.url);
const migration29Url = new URL('../../src/db/migrations/0029_property_predator_sso_identity.sql', import.meta.url);
const migration30Url = new URL('../../src/db/migrations/0030_property_predator_complete_snapshot_staging.sql', import.meta.url);
const migration31Url = new URL('../../src/db/migrations/0031_property_predator_brand_brain_foundation.sql', import.meta.url);
const migration32Url = new URL('../../src/db/migrations/0032_property_predator_affiliate_compliance_foundation.sql', import.meta.url);
const migration33Url = new URL('../../src/db/migrations/0033_property_predator_company_asset_foundation.sql', import.meta.url);
const migration34Url = new URL('../../src/db/migrations/0034_property_predator_email_pilot_clock_fence.sql', import.meta.url);
const migration35Url = new URL('../../src/db/migrations/0035_company_asset_portal_session_capability.sql', import.meta.url);
const migration36Url = new URL('../../src/db/migrations/0036_portal_abuse_limits.sql', import.meta.url);
const migration37Url = new URL('../../src/db/migrations/0037_crm_bounded_page_indexes.sql', import.meta.url);
const migration38Url = new URL('../../src/db/migrations/0038_test_inbox_webhook_inbound.sql', import.meta.url);
const migration39Url = new URL('../../src/db/migrations/0039_public_social_campaign_scheduler.sql', import.meta.url);
const migration40Url = new URL('../../src/db/migrations/0040_public_social_operational_planner.sql', import.meta.url);
const migration41Url = new URL('../../src/db/migrations/0041_public_social_worker_runtime_readiness.sql', import.meta.url);
const migration42Url = new URL('../../src/db/migrations/0042_content_adapter_runtime_installation_readiness.sql', import.meta.url);
const migration43Url = new URL('../../src/db/migrations/0043_property_predator_mailgun_worker_jobs.sql', import.meta.url);
const migration44Url = new URL('../../src/db/migrations/0044_company_content_sync_command_consumption.sql', import.meta.url);
const migration45Url = new URL('../../src/db/migrations/0045_property_predator_email_pilot_signed_recovery_guard.sql', import.meta.url);
const migration46Url = new URL('../../src/db/migrations/0046_neon_mailgun_worker_creator_membership.sql', import.meta.url);
const migration47Url = new URL('../../src/db/migrations/0047_property_predator_owned_seed_campaign_loop.sql', import.meta.url);
const migration48Url = new URL('../../src/db/migrations/0048_property_predator_owned_seed_live_message.sql', import.meta.url);
const migration49Url = new URL('../../src/db/migrations/0049_property_predator_owned_seed_attestation_window.sql', import.meta.url);
const migration50Url = new URL('../../src/db/migrations/0050_property_predator_mailgun_inbound_reply.sql', import.meta.url);
const migration51Url = new URL('../../src/db/migrations/0051_property_predator_campaign_machine.sql', import.meta.url);
const migration52Url = new URL('../../src/db/migrations/0052_property_predator_owned_public_social_live_foundation.sql', import.meta.url);
const migration53Url = new URL('../../src/db/migrations/0053_property_predator_meta_whatsapp_live_foundation.sql', import.meta.url);
const migration54Url = new URL('../../src/db/migrations/0054_property_predator_customer_email_live_foundation.sql', import.meta.url);
const migration55Url = new URL('../../src/db/migrations/0055_property_predator_operational_conversion_inbox.sql', import.meta.url);
const migration56Url = new URL('../../src/db/migrations/0056_property_predator_twilio_sms_live_foundation.sql', import.meta.url);
const migration57Url = new URL('../../src/db/migrations/0057_property_predator_live_channel_emergency_pause.sql', import.meta.url);
const migration58Url = new URL('../../src/db/migrations/0058_property_predator_whatsapp_activation_readiness.sql', import.meta.url);
const migration59Url = new URL('../../src/db/migrations/0059_property_predator_owned_social_activation_readiness.sql', import.meta.url);
const migration60Url = new URL('../../src/db/migrations/0060_owned_social_function_acl_repair.sql', import.meta.url);
const migration61Url = new URL('../../src/db/migrations/0061_property_predator_twilio_sms_founder_binding.sql', import.meta.url);
const migration62Url = new URL('../../src/db/migrations/0062_operational_inbox_live_evidence_read_boundary.sql', import.meta.url);
const migration63Url = new URL('../../src/db/migrations/0063_contact_permission_founder_decisions.sql', import.meta.url);
const migration64Url = new URL('../../src/db/migrations/0064_founder_email_pilot_endpoint_and_readiness.sql', import.meta.url);
const migration65Url = new URL('../../src/db/migrations/0065_founder_pilot_preparation_and_evidence.sql', import.meta.url);
const migration66Url = new URL('../../src/db/migrations/0066_founder_email_endpoint_select_repair.sql', import.meta.url);
const migration67Url = new URL('../../src/db/migrations/0067_founder_pilot_preparation_source_approval_repair.sql', import.meta.url);
const migration68Url = new URL('../../src/db/migrations/0068_founder_pilot_preparation_approval_state_repair.sql', import.meta.url);
const migration69Url = new URL('../../src/db/migrations/0069_founder_pilot_preparation_trigger_capture_repair.sql', import.meta.url);
const migration70Url = new URL('../../src/db/migrations/0070_founder_pilot_evidence_runtime_contract_repair.sql', import.meta.url);
const migration71Url = new URL('../../src/db/migrations/0071_founder_pilot_evidence_startup_identity_repair.sql', import.meta.url);
const migration72Url = new URL('../../src/db/migrations/0072_founder_mailgun_inbound_sender_binding_repair.sql', import.meta.url);
const migration73Url = new URL('../../src/db/migrations/0073_founder_mailgun_inbound_live_job_correlation_repair.sql', import.meta.url);
const migration74Url = new URL('../../src/db/migrations/0074_property_predator_zernio_social_connections.sql', import.meta.url);
const migration75Url = new URL('../../src/db/migrations/0075_zernio_social_read_session_acl_repair.sql', import.meta.url);
const migration76Url = new URL('../../src/db/migrations/0076_zernio_social_expired_intent_delete_acl_repair.sql', import.meta.url);
const migration77Url = new URL('../../src/db/migrations/0077_company_content_sync_session_acl_repair.sql', import.meta.url);
const migration78Url = new URL('../../src/db/migrations/0078_company_content_adapter_catalog_acl_repair.sql', import.meta.url);
const migration79Url = new URL('../../src/db/migrations/0079_property_predator_zernio_reply_lifecycle.sql', import.meta.url);
const migration80Url = new URL('../../src/db/migrations/0080_instagram_linkedin_calendar_live_rail.sql', import.meta.url);
const migration81Url = new URL('../../src/db/migrations/0081_founder_mailgun_inbound_dual_job_correlation.sql', import.meta.url);
const migration82Url = new URL('../../src/db/migrations/0082_founder_email_pilot_readiness_membership_rls_repair.sql', import.meta.url);
const migration83Url = new URL('../../src/db/migrations/0083_founder_email_pilot_readiness_membership_rls_tightening.sql', import.meta.url);
const migration84Url = new URL('../../src/db/migrations/0084_founder_email_pilot_readiness_app_rls_repair.sql', import.meta.url);
const migration85Url = new URL('../../src/db/migrations/0085_property_predator_zernio_calendar_publishing.sql', import.meta.url);
const migration86Url = new URL('../../src/db/migrations/0086_property_predator_zernio_linkedin_comment_replies.sql', import.meta.url);
const migration87Url = new URL('../../src/db/migrations/0087_property_predator_zernio_live_channel_truth.sql', import.meta.url);
const migration88Url = new URL('../../src/db/migrations/0088_property_predator_zernio_calendar_command.sql', import.meta.url);
const migration89Url = new URL('../../src/db/migrations/0089_property_predator_zernio_social_dm_truth.sql', import.meta.url);
const migration90Url = new URL('../../src/db/migrations/0090_property_predator_daily_social_outreach_foundation.sql', import.meta.url);
const migration91Url = new URL('../../src/db/migrations/0091_property_predator_creator_watch_and_message_families.sql', import.meta.url);
const migration92Url = new URL('../../src/db/migrations/0092_property_predator_zernio_inbound_data_plane.sql', import.meta.url);
const migration93Url = new URL('../../src/db/migrations/0093_property_predator_zernio_facebook_engagement.sql', import.meta.url);
const migration94Url = new URL('../../src/db/migrations/0094_property_predator_zernio_direct_calendar.sql', import.meta.url);
const migration95Url = new URL('../../src/db/migrations/0095_property_predator_calendar_reconciliation_and_media.sql', import.meta.url);
const migration96Url = new URL('../../src/db/migrations/0096_zernio_direct_calendar_lock_repair.sql', import.meta.url);
const migration97Url = new URL('../../src/db/migrations/0097_property_predator_zernio_calendar_safe_cutover.sql', import.meta.url);
const migration98Url = new URL('../../src/db/migrations/0098_zernio_messaging_provider_account_binding.sql', import.meta.url);
const migration99Url = new URL('../../src/db/migrations/0099_generated_draft_adapter_session_lock.sql', import.meta.url);
const migration100Url = new URL('../../src/db/migrations/0100_social_publication_copy_delivery.sql', import.meta.url);
const migration101Url = new URL('../../src/db/migrations/0101_generated_social_planning_compatibility.sql', import.meta.url);
const migration102Url = new URL('../../src/db/migrations/0102_combined_social_post_image.sql', import.meta.url);
const migration103Url = new URL('../../src/db/migrations/0103_content_source_refresh_receipts.sql', import.meta.url);
const migration104Url = new URL('../../src/db/migrations/0104_combined_social_planning_validation.sql', import.meta.url);
const migration105Url = new URL('../../src/db/migrations/0105_public_social_planner_session_lock.sql', import.meta.url);
const migration106Url = new URL('../../src/db/migrations/0106_finance_planning_drafts.sql', import.meta.url);
const migration107Url = new URL('../../src/db/migrations/0107_investor_programme.sql', import.meta.url);
const migration108Url = new URL('../../src/db/migrations/0108_investor_sites.sql', import.meta.url);
const migration109Url = new URL('../../src/db/migrations/0109_investor_mail_connections.sql', import.meta.url);
const migration110Url = new URL('../../src/db/migrations/0110_investor_email_workflow.sql', import.meta.url);
const migration111Url = new URL('../../src/db/migrations/0111_investor_email_dispatch.sql', import.meta.url);
const migration112Url = new URL('../../src/db/migrations/0112_investor_email_replies.sql', import.meta.url);
const migration113Url = new URL('../../src/db/migrations/0113_mhp_brand.sql', import.meta.url);
const migration114Url = new URL('../../src/db/migrations/0114_mhp_commerce.sql', import.meta.url);
const migration115Url = new URL('../../src/db/migrations/0115_mhp_auth.sql', import.meta.url);
const migration116Url = new URL('../../src/db/migrations/0116_mhp_members.sql', import.meta.url);
const migration117Url = new URL('../../src/db/migrations/0117_mhp_manual_grants.sql', import.meta.url);
const migration118Url = new URL('../../src/db/migrations/0118_mhp_catalogue_v3.sql', import.meta.url);
const migration119Url = new URL('../../src/db/migrations/0119_mhp_deal_desk.sql', import.meta.url);
const migration120Url = new URL('../../src/db/migrations/0120_mhp_deal_desk_credit.sql', import.meta.url);
const migration121Url = new URL('../../src/db/migrations/0121_mhp_prospects_learning.sql', import.meta.url);
const migration122Url = new URL('../../src/db/migrations/0122_property_predator_sms_phone_verification.sql', import.meta.url);
const migration123Url = new URL('../../src/db/migrations/0123_sms_phone_receipt_trigger_acl.sql', import.meta.url);
const migration124Url = new URL('../../src/db/migrations/0124_mhp_brand_marketing_workspace.sql', import.meta.url);
const migration125Url = new URL('../../src/db/migrations/0125_mhp_webinar_lead_candidates.sql', import.meta.url);
const migration126Url = new URL('../../src/db/migrations/0126_mhp_owner_email_editor.sql', import.meta.url);
const migration127Url = new URL('../../src/db/migrations/0127_mhp_followup_sequences.sql', import.meta.url);
const migration128Url = new URL('../../src/db/migrations/0128_mhp_sequence_capture_entry.sql', import.meta.url);
const migration129Url = new URL('../../src/db/migrations/0129_mhp_local_channel_drafts.sql', import.meta.url);
const migration130Url = new URL('../../src/db/migrations/0130_mhp_owned_sms_pilot.sql', import.meta.url);
const migration131Url = new URL('../../src/db/migrations/0131_seo_blog_engine.sql', import.meta.url);
const migration132Url = new URL('../../src/db/migrations/0132_seo_blog_social_promotion.sql', import.meta.url);
const migration133Url = new URL('../../src/db/migrations/0133_seo_blog_social_dispatch_reservations.sql', import.meta.url);
const migration134Url = new URL('../../src/db/migrations/0134_mhp_event_phone_programme.sql', import.meta.url);
const migration135Url = new URL('../../src/db/migrations/0135_mhp_event_phone_signup_handoff.sql', import.meta.url);
const migration136Url = new URL('../../src/db/migrations/0136_mhp_webinar_applications.sql', import.meta.url);
const migration137Url = new URL('../../src/db/migrations/0137_seo_blog_media_storage.sql', import.meta.url);
const migration138Url = new URL('../../src/db/migrations/0138_seo_blog_method_packs.sql', import.meta.url);
const migration139Url = new URL('../../src/db/migrations/0139_method_evidence_campaign_creators.sql', import.meta.url);
const migration140Url = new URL('../../src/db/migrations/0140_private_method_automatic_defaults.sql', import.meta.url);
const migration141Url = new URL('../../src/db/migrations/0141_mhp_event_whatsapp_programme.sql', import.meta.url);
const migration142Url = new URL('../../src/db/migrations/0142_mhp_payments_live.sql', import.meta.url);
const migration143Url = new URL('../../src/db/migrations/0143_mhp_whatsapp_direct_inbox.sql', import.meta.url);
const migration144Url = new URL('../../src/db/migrations/0144_creative_studio_library.sql', import.meta.url);
const migration145Url = new URL('../../src/db/migrations/0145_seo_owner_limits.sql', import.meta.url);
const migration146Url = new URL('../../src/db/migrations/0146_native_webinars.sql', import.meta.url);
const migration147Url = new URL('../../src/db/migrations/0147_group_hq_delegated_session.sql', import.meta.url);
const migration148Url = new URL('../../src/db/migrations/0148_operator_oauth_tokens.sql', import.meta.url);
const migration149Url = new URL('../../src/db/migrations/0149_mhp_kits.sql', import.meta.url);
const migration150Url = new URL('../../src/db/migrations/0150_mhp_kit_course_credit.sql', import.meta.url);
const migration151Url = new URL('../../src/db/migrations/0151_mhp_whatsapp_owner_one_to_one.sql', import.meta.url);
const migration152Url = new URL('../../src/db/migrations/0152_pp_followup_email_sequences.sql', import.meta.url);
const migration153Url = new URL('../../src/db/migrations/0153_stop_per_channel_and_email_block_ledger.sql', import.meta.url);
const migration154Url = new URL('../../src/db/migrations/0154_seo_blog_attach_mhp_workspace.sql', import.meta.url);
const migration155Url = new URL('../../src/db/migrations/0155_email_connections.sql', import.meta.url);
const migration156Url = new URL('../../src/db/migrations/0156_email_sending_protection.sql', import.meta.url);
const migration157Url = new URL('../../src/db/migrations/0157_email_connect_allowlist.sql', import.meta.url);
const migration158Url = new URL('../../src/db/migrations/0158_affiliate_studio.sql', import.meta.url);
const migration159Url = new URL('../../src/db/migrations/0159_mhp_book_crm.sql', import.meta.url);
const migration160Url = new URL('../../src/db/migrations/0160_group_hq_staff_crm.sql', import.meta.url);
const migration161Url = new URL('../../src/db/migrations/0161_group_hq_staff_email.sql', import.meta.url);
const migration162Url = new URL('../../src/db/migrations/0162_group_hq_staff_email_confirm.sql', import.meta.url);
const migration163Url = new URL('../../src/db/migrations/0163_group_hq_staff_email_review.sql', import.meta.url);
const migration164Url = new URL('../../src/db/migrations/0164_group_hq_staff_email_replies.sql', import.meta.url);

/** Frozen on the completed run; the 131-compatible bridge admits exactly this applied row. */
const SEO_BLOG_SOCIAL_PROMOTION_CHECKSUM = '6a413abf1e1f04c7ce7cfa181c2ee6c7ced7b0155fcc2c4106ff860c98fa03cb';

function normalise(sql: string): string {
  return sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
}

test('0001 creates hardened roles, extensions, private ledger, and context helpers', async () => {
  const sql = normalise(await readFile(migration1Url, 'utf8'));
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS pgcrypto/);
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS citext/);
  for (const role of ['r72_owner', 'r72_security_definer', 'r72_web', 'r72_public', 'r72_worker', 'r72_webhook', 'r72_readonly']) {
    assert.match(sql, new RegExp(`'${role}'`));
  }
  for (const role of ['r72_owner', 'r72_security_definer']) {
    assert.match(sql, new RegExp(`\('${role}', false, true\)`));
  }
  for (const role of ['r72_web', 'r72_public', 'r72_worker', 'r72_webhook', 'r72_readonly']) {
    assert.match(sql, new RegExp(`\('${role}', true, false\)`));
  }
  assert.match(sql, /'CREATE ROLE %I %s %s'/);
  assert.match(sql, /rolcanlogin = expected_login AND rolinherit = expected_inherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls/);
  assert.match(sql, /Unsafe role attributes/);
  assert.match(sql, /REVOKE r72_owner, r72_security_definer FROM r72_web, r72_public, r72_worker, r72_webhook, r72_readonly/);
  assert.match(sql, /FROM pg_catalog\.pg_auth_members AS membership/);
  assert.match(sql, /Unsafe role membership/);
  assert.match(sql, /CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION r72_owner; CREATE SCHEMA IF NOT EXISTS app_private AUTHORIZATION r72_owner; SET LOCAL ROLE r72_owner/);
  assert.match(sql, /CREATE TABLE app_private\.schema_migrations/);
  assert.match(sql, /checksum text NOT NULL CHECK \(checksum ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.match(sql, /CREATE TABLE app_private\.workspace_table_registry/);
  for (const setting of ['app.user_id', 'app.workspace_id', 'app.actor_kind', 'app.request_id']) {
    assert.match(sql, new RegExp(setting.replace('.', '\\.')));
  }
});

test('0002 forces RLS on every identity table and registers workspace-bearing tables', async () => {
  const sql = normalise(await readFile(migration2Url, 'utf8'));
  const tables = [...sql.matchAll(/CREATE TABLE app\.([a-z_]+) \(/g)].map((match) => match[1]!);
  assert.deepEqual(tables, [
    'organizations',
    'users',
    'organization_branding',
    'workspaces',
    'organization_domains',
    'organization_memberships',
    'workspace_memberships',
    'membership_invitations',
    'identity_action_tokens',
    'user_sessions',
    'platform_memberships',
  ]);
  for (const table of tables) {
    assert.match(sql, new RegExp(`ALTER TABLE app\\.${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(`ALTER TABLE app\\.${table} FORCE ROW LEVEL SECURITY`));
  }
  for (const [table, workspaceColumn] of [
    ['workspaces', 'id'],
    ['organization_domains', 'workspace_id'],
    ['workspace_memberships', 'workspace_id'],
    ['membership_invitations', 'workspace_id'],
    ['user_sessions', 'selected_workspace_id'],
  ]) {
    assert.match(sql, new RegExp(`'${table}', '${workspaceColumn}'`));
  }
});

test('0002 encodes same-workspace links, opaque tokens, and revocable sourced access', async () => {
  const sql = normalise(await readFile(migration2Url, 'utf8'));
  assert.match(sql, /FOREIGN KEY \(organization_id, workspace_id\) REFERENCES app\.workspaces \(organization_id, id\)/);
  assert.match(sql, /FOREIGN KEY \(source_organization_id, user_id\) REFERENCES app\.organization_memberships \(organization_id, user_id\)/);
  assert.match(sql, /FOREIGN KEY \(workspace_id, resolved_user_id\) REFERENCES app\.workspace_memberships \(workspace_id, user_id\)/);
  assert.match(sql, /FOREIGN KEY \(selected_workspace_id, user_id\) REFERENCES app\.workspace_memberships \(workspace_id, user_id\)/);
  assert.match(sql, /token_hash bytea NOT NULL UNIQUE CHECK \(octet_length\(token_hash\) = 32\)/);
  assert.match(sql, /membership\.source_organization_id IS NULL OR EXISTS/);
  assert.match(sql, /source_membership\.status = 'active'/);
  assert.match(sql, /session\.revoked_at IS NULL/);
  assert.match(sql, /session\.expires_at > statement_timestamp\(\)/);
});

test('0002 rejects padded or structurally invalid identity email addresses', async () => {
  const sql = normalise(await readFile(migration2Url, 'utf8'));
  for (const column of ['email', 'support_email', 'invited_email']) {
    assert.match(sql, new RegExp(`${column}::text = btrim\\(${column}::text\\)`));
    assert.match(sql, new RegExp(`${column}::text ~ '\\^\\[\\^\\[:space:\\]@\\]\\+@`));
  }
});

test('0002 keeps tenant ownership columns immutable to the web role', async () => {
  const sql = normalise(await readFile(migration2Url, 'utf8'));
  assert.match(sql, /GRANT UPDATE \(name, slug, status, row_version, updated_at\) ON app\.organizations TO r72_web/);
  assert.match(sql, /GRANT UPDATE \(name, slug, status, timezone, locale, currency, settings, row_version, updated_at\) ON app\.workspaces TO r72_web/);
  assert.match(sql, /GRANT UPDATE \(product_name, logo_storage_key, logo_sha256, primary_color, accent_color, support_email, updated_at\) ON app\.organization_branding TO r72_web/);
  assert.doesNotMatch(sql, /GRANT (?:SELECT, )?UPDATE ON app\.(?:organizations|workspaces) TO r72_web/);
  assert.doesNotMatch(sql, /GRANT UPDATE \([^)]*\b(?:id|organization_id|workspace_id)\b[^)]*\) ON app\.(?:organizations|workspaces|organization_branding|organization_domains|organization_memberships|workspace_memberships|membership_invitations) TO r72_web/);
});

test('0002 keeps domain verification and access grants behind command boundaries', async () => {
  const sql = normalise(await readFile(migration2Url, 'utf8'));
  assert.match(sql, /hostname::text ~ '\^\[a-z0-9\]/);
  for (const table of ['organization_domains', 'organization_memberships', 'workspace_memberships', 'membership_invitations']) {
    assert.match(sql, new RegExp(`GRANT SELECT ON app\\.${table} TO r72_web`));
    assert.doesNotMatch(sql, new RegExp(`GRANT [^;]*(?:INSERT|UPDATE|DELETE)[^;]* ON app\\.${table} TO r72_web`));
  }
  assert.doesNotMatch(sql, /CREATE POLICY organization_domains_web_write/);
  assert.doesNotMatch(sql, /CREATE POLICY (?:organization_memberships|workspace_memberships)_manager_write/);
  assert.doesNotMatch(sql, /CREATE POLICY membership_invitations_manager_all/);
});

test('security-definer helpers have fixed search paths, private execution, and nested schema access', async () => {
  const sql = normalise(await readFile(migration2Url, 'utf8'));
  const securityDefinerCount = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  const fixedPathCount = (sql.match(/SET search_path = pg_catalog/g) ?? []).length;
  assert.equal(securityDefinerCount, 7);
  assert.equal(fixedPathCount, securityDefinerCount);
  assert.match(sql, /GRANT USAGE ON SCHEMA app, app_private TO r72_security_definer/);
  assert.match(sql, /GRANT CREATE ON SCHEMA app_private TO r72_security_definer/);
  assert.match(sql, /REVOKE CREATE ON SCHEMA app_private FROM r72_security_definer/);
  for (const helper of [
    'has_active_organization_membership(uuid, uuid)',
    'can_manage_organization(uuid, uuid)',
    'has_active_workspace_membership(uuid, uuid)',
    'can_write_workspace(uuid, uuid)',
    'can_manage_workspace(uuid, uuid)',
    'workspace_is_in_organization(uuid, uuid)',
    'resolve_session(bytea)',
  ]) {
    assert.ok(sql.includes(`ALTER FUNCTION app_private.${helper} OWNER TO r72_security_definer`));
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION app_private.${helper} FROM PUBLIC`));
  }
  assert.doesNotMatch(sql, /GRANT [^;]*user_sessions[^;]* TO r72_web/);
  assert.doesNotMatch(sql, /CREATE POLICY user_sessions_[^;]* TO r72_web/);
});

test('pre-launch 0001 role bootstrap and issued 0002 bytes remain checksum-pinned', async () => {
  const digest = (source: string): string => createHash('sha256')
    .update(source.replace(/\r\n/g, '\n'))
    .digest('hex');
  assert.equal(digest(await readFile(migration1Url, 'utf8')), '188dff7a4c51034e197c3166e8170c1b77c2e1a48c088bb213c6a1258021ba6d');
  assert.equal(digest(await readFile(migration2Url, 'utf8')), '6e231cdf96281cdd246e01a7780a2ddb0bdfe7465a955167b071b911d89378ed');
});

test('role bootstraps never ALTER protected attributes that managed Postgres cannot change', async () => {
  const sources = await Promise.all([
    migration1Url,
    migration3Url,
    migration4Url,
    migration6Url,
    migration8Url,
  ].map((url) => readFile(url, 'utf8')));
  const sql = normalise(sources.join('\n'));
  assert.doesNotMatch(
    sql,
    /ALTER ROLE [^;]*\b(?:SUPERUSER|NOSUPERUSER|CREATEDB|NOCREATEDB|CREATEROLE|NOCREATEROLE|REPLICATION|NOREPLICATION|BYPASSRLS|NOBYPASSRLS)\b/,
  );
});

test('0003 creates and registers the complete workspace-scoped CRM first loop behind forced RLS', async () => {
  const sql = normalise(await readFile(migration3Url, 'utf8'));
  const tables = [...sql.matchAll(/CREATE TABLE app\.([a-z_]+) \(/g)].map((match) => match[1]!);
  assert.deepEqual(tables, [
    'contacts',
    'contact_points',
    'pipelines',
    'pipeline_stages',
    'opportunities',
    'opportunity_stage_history',
    'tasks',
    'activities',
    'command_receipts',
    'outbox_events',
  ]);
  for (const table of tables) {
    assert.match(sql, new RegExp(`CREATE TABLE app\\.${table} \\([^;]*workspace_id uuid NOT NULL`));
    assert.match(sql, new RegExp(`UNIQUE \\(workspace_id, id\\)`));
    assert.match(sql, new RegExp(`'${table}'`));
  }
  assert.match(sql, /ALTER TABLE app\.%I ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE app\.%I FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /FOREACH table_name IN ARRAY ARRAY\[ 'contacts', 'contact_points', 'pipelines', 'pipeline_stages', 'opportunities', 'opportunity_stage_history', 'tasks', 'activities', 'command_receipts', 'outbox_events' \]/);
});

test('0003 bootstraps and audits the isolated CRM command role', async () => {
  const sql = normalise(await readFile(migration3Url, 'utf8'));
  assert.match(sql, /CREATE ROLE r72_crm_command LOGIN NOINHERIT/);
  assert.match(sql, /rolname = 'r72_crm_command' AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls/);
  assert.match(sql, /Unsafe role attributes: r72_crm_command/);
  assert.match(sql, /REVOKE r72_owner, r72_security_definer FROM r72_crm_command/);
  assert.match(sql, /REVOKE r72_crm_command FROM r72_web, r72_public, r72_worker, r72_webhook, r72_readonly/);
  assert.match(sql, /Unsafe CRM command role membership/);
  assert.match(sql, /Unsafe CRM command role grant/);
  assert.doesNotMatch(sql, /GRANT r72_crm_command TO r72_(?:web|public|worker|webhook|readonly)/);
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA app FROM r72_crm_command/);
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM r72_crm_command/);
  for (const helper of [
    'current_workspace_id()',
    'current_user_id()',
    'current_actor_kind()',
    'current_request_id()',
    'has_active_workspace_membership(uuid, uuid)',
    'can_write_workspace(uuid, uuid)',
    'can_manage_workspace(uuid, uuid)',
  ]) {
    assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION app_private.${helper} TO r72_crm_command`));
  }
});

test('0003 makes all CRM relationships same-workspace and enforces stage terminal truth', async () => {
  const sql = normalise(await readFile(migration3Url, 'utf8'));
  for (const relationship of [
    /FOREIGN KEY \(workspace_id, contact_id\) REFERENCES app\.contacts \(workspace_id, id\)/,
    /FOREIGN KEY \(workspace_id, pipeline_id\) REFERENCES app\.pipelines \(workspace_id, id\)/,
    /FOREIGN KEY \(workspace_id, pipeline_id, stage_id, status\) REFERENCES app\.pipeline_stages \(workspace_id, pipeline_id, id, stage_type\)/,
    /FOREIGN KEY \(workspace_id, pipeline_id, opportunity_id\) REFERENCES app\.opportunities \(workspace_id, pipeline_id, id\)/,
    /FOREIGN KEY \(workspace_id, opportunity_id\) REFERENCES app\.opportunities \(workspace_id, id\)/,
    /FOREIGN KEY \(workspace_id, opportunity_id, contact_id\) REFERENCES app\.opportunities \(workspace_id, id, contact_id\)/,
    /FOREIGN KEY \(workspace_id, task_id\) REFERENCES app\.tasks \(workspace_id, id\)/,
    /FOREIGN KEY \(workspace_id, owner_user_id\) REFERENCES app\.workspace_memberships \(workspace_id, user_id\)/,
    /FOREIGN KEY \(workspace_id, assignee_user_id\) REFERENCES app\.workspace_memberships \(workspace_id, user_id\)/,
  ]) {
    assert.match(sql, relationship);
  }
  assert.match(sql, /CHECK \(is_terminal = \(stage_type IN \('won', 'lost'\)\)\)/);
  assert.match(sql, /CHECK \(\(status = 'open'\) = \(closed_at IS NULL\)\)/);
  assert.match(sql, /CHECK \(\(status = 'completed'\) = \(completed_at IS NOT NULL\)\)/);
  assert.match(sql, /CHECK \(\(status = 'completed'\) = \(completed_by_user_id IS NOT NULL\)\)/);
  assert.match(sql, /CHECK \(opportunity_id IS NULL OR contact_id IS NOT NULL\)/);
  assert.match(sql, /row_version bigint NOT NULL DEFAULT 1 CHECK \(row_version > 0\)/);
});

test('0003 makes the web pool CRM read-only and isolates all mutations to the command role', async () => {
  const sql = normalise(await readFile(migration3Url, 'utf8'));
  assert.match(sql, /FOR SELECT TO r72_web, r72_crm_command USING/);
  assert.match(sql, /app_private\.can_write_workspace\( app_private\.current_user_id\(\), app_private\.current_workspace_id\(\) \)/);
  assert.match(sql, /FOREACH table_name IN ARRAY ARRAY\['contacts', 'contact_points', 'opportunities', 'tasks'\]/);
  assert.match(sql, /FOREACH table_name IN ARRAY ARRAY\['pipelines', 'pipeline_stages'\]/);
  assert.match(sql, /app_private\.can_manage_workspace\( app_private\.current_user_id\(\), app_private\.current_workspace_id\(\) \)/);
  assert.match(sql, /FOR INSERT TO r72_crm_command WITH CHECK/);
  assert.match(sql, /FOR UPDATE TO r72_crm_command USING/);
  assert.match(sql, /FOR DELETE TO r72_crm_command USING/);
  assert.doesNotMatch(sql, /FOR (?:INSERT|UPDATE|DELETE) TO r72_web/);
  assert.doesNotMatch(sql, /FOR (?:INSERT|UPDATE|DELETE) TO r72_worker/);
  assert.doesNotMatch(sql, /GRANT [^;]*(?:INSERT|UPDATE|DELETE)[^;]* TO r72_web/);
  assert.doesNotMatch(sql, /GRANT [^;]*(?:INSERT|UPDATE|DELETE)[^;]* TO r72_worker/);
  for (const table of ['contacts', 'contact_points', 'pipelines', 'pipeline_stages', 'opportunities', 'tasks']) {
    assert.match(sql, new RegExp(`GRANT [^;]*(?:INSERT|UPDATE|DELETE)[^;]*app\\.${table}[^;]*TO r72_crm_command`));
  }
});

test('0003 exposes only a scoped security-definer lock for writable default-pipeline commands', async () => {
  const sql = normalise(await readFile(migration3Url, 'utf8'));
  assert.match(sql, /CREATE FUNCTION app_private\.lock_active_default_pipeline_stage\( p_stage_id uuid, p_pipeline_id uuid \)/);
  assert.match(sql, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(sql, /stage\.workspace_id = nullif\(current_setting\('app\.workspace_id', true\), ''\)::uuid/);
  assert.match(sql, /pipeline\.status = 'active' AND pipeline\.is_default/);
  assert.match(sql, /app_private\.can_write_workspace\(/);
  assert.match(sql, /FOR SHARE OF pipeline, stage/);
  assert.match(sql, /ALTER FUNCTION app_private\.lock_active_default_pipeline_stage\(uuid, uuid\) OWNER TO r72_security_definer/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.lock_active_default_pipeline_stage\(uuid, uuid\) FROM PUBLIC/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.lock_active_default_pipeline_stage\(uuid, uuid\) TO r72_crm_command/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.lock_active_default_pipeline_stage\(uuid, uuid\) TO r72_(?:web|public|worker|webhook|readonly)/);
});

test('0003 grants append-only facts exclusively to the CRM command role', async () => {
  const sql = normalise(await readFile(migration3Url, 'utf8'));
  for (const table of ['opportunity_stage_history', 'activities']) {
    assert.match(sql, new RegExp(`GRANT SELECT, INSERT ON app\\.${table} TO r72_crm_command`));
    assert.doesNotMatch(sql, new RegExp(`GRANT [^;]*INSERT[^;]* ON app\\.${table} TO r72_(?:web|worker)`));
    assert.doesNotMatch(sql, new RegExp(`GRANT [^;]*(?:UPDATE|DELETE)[^;]* ON app\\.${table} TO r72_(?:web|crm_command|worker)`));
    assert.doesNotMatch(sql, new RegExp(`CREATE POLICY ${table}_[^;]*(?:FOR UPDATE|FOR DELETE)`));
  }
  assert.match(sql, /GRANT INSERT ON app\.outbox_events TO r72_crm_command/);
  assert.doesNotMatch(sql, /GRANT [^;]*INSERT[^;]* ON app\.outbox_events TO r72_(?:web|worker)/);
  assert.doesNotMatch(sql, /GRANT [^;]*(?:UPDATE|DELETE)[^;]* ON app\.outbox_events TO r72_(?:web|crm_command|worker)/);
  assert.doesNotMatch(sql, /CREATE POLICY outbox_events_[^;]*(?:FOR UPDATE|FOR DELETE)/);
  assert.match(sql, /status text NOT NULL DEFAULT 'pending' CHECK \(status = 'pending'\)/);
  assert.match(sql, /attempt_count integer NOT NULL DEFAULT 0 CHECK \(attempt_count = 0\)/);
});

test('0003 makes command idempotency caller-scoped and permits only one-way terminal completion', async () => {
  const sql = normalise(await readFile(migration3Url, 'utf8'));
  assert.match(sql, /UNIQUE \(workspace_id, actor_user_id, command_name, idempotency_key\)/);
  assert.match(sql, /payload_hash bytea NOT NULL CHECK \(octet_length\(payload_hash\) = 32\)/);
  assert.match(sql, /actor_user_id = app_private\.current_user_id\(\)/);
  assert.match(sql, /AND status = 'started' \) WITH CHECK/);
  assert.match(sql, /AND status IN \('succeeded', 'failed'\)/);
  assert.match(sql, /GRANT SELECT, INSERT ON app\.command_receipts TO r72_crm_command/);
  assert.match(sql, /GRANT UPDATE \(result, status, response_status, completed_at\) ON app\.command_receipts TO r72_crm_command/);
  assert.doesNotMatch(sql, /command_receipts[^;]*expires_at/);
  assert.doesNotMatch(sql, /GRANT [^;]*(?:SELECT|INSERT|UPDATE|DELETE)[^;]*app\.command_receipts[^;]*TO r72_(?:web|worker)/);
  assert.doesNotMatch(sql, /GRANT UPDATE \([^)]*(?:workspace_id|actor_user_id|command_name|idempotency_key|payload_hash)[^)]*\) ON app\.command_receipts/);
});

test('0003 seeds an idempotent default sales pipeline and ordered semantic stages for existing workspaces', async () => {
  const sql = normalise(await readFile(migration3Url, 'utf8'));
  assert.match(sql, /INSERT INTO app\.pipelines \(workspace_id, name, slug, is_default\) SELECT workspace\.id, 'Sales', 'sales', false FROM app\.workspaces AS workspace ON CONFLICT \(workspace_id, slug\) DO NOTHING/);
  assert.match(sql, /NOT EXISTS \( SELECT 1 FROM app\.pipelines AS existing_default WHERE existing_default\.workspace_id = pipeline\.workspace_id AND existing_default\.is_default \)/);
  for (const stage of [
    /\('New lead', 'new-lead', 1, 'open'\)/,
    /\('Qualified', 'qualified', 2, 'open'\)/,
    /\('Proposal', 'proposal', 3, 'open'\)/,
    /\('Won', 'won', 4, 'won'\)/,
    /\('Lost', 'lost', 5, 'lost'\)/,
  ]) {
    assert.match(sql, stage);
  }
  assert.match(sql, /ON CONFLICT DO NOTHING/);
});

test('0004 creates an isolated identity command role with function-only authority', async () => {
  const sql = normalise(await readFile(migration4Url, 'utf8'));
  assert.match(sql, /CREATE ROLE r72_identity_command LOGIN NOINHERIT/);
  assert.match(sql, /rolname = 'r72_identity_command' AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls/);
  assert.match(sql, /Unsafe role attributes: r72_identity_command/);
  assert.match(sql, /REVOKE r72_owner, r72_security_definer FROM r72_identity_command/);
  assert.match(sql, /Unsafe identity role membership/);
  assert.match(sql, /Unsafe identity role grant/);
  assert.match(sql, /parent\.rolname = 'r72_identity_command' AND member\.rolname <> current_user/);
  assert.match(sql, /Unsafe privileged role membership/);
  assert.match(sql, /Unsafe privileged role grant/);
  assert.match(sql, /parent\.rolname = 'r72_owner' AND member\.rolname <> current_user/);
  assert.match(sql, /parent\.rolname = 'r72_security_definer' AND member\.rolname NOT IN \('r72_owner', current_user\)/);
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA app FROM r72_identity_command/);
  assert.doesNotMatch(sql, /GRANT (?:SELECT|INSERT|UPDATE|DELETE)[^;]* TO r72_identity_command/);
  for (const fn of [
    'portal_login_credential',
    'create_portal_session',
    'revoke_portal_session',
    'upgrade_portal_password_hash',
  ]) {
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION app_private\\.${fn}\\(`));
  }
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.(?:resolve_portal_session|lock_active_portal_session|active_portal_session)[^;]* TO r72_identity_command/);
});

test('0004 makes login credentials pre-context but session issuance compare-and-swap safe', async () => {
  const sql = normalise(await readFile(migration4Url, 'utf8'));
  assert.match(sql, /CREATE FUNCTION app_private\.portal_login_credential\(p_email text\)/);
  assert.match(sql, /person\.status = 'active' AND person\.password_hash IS NOT NULL/);
  assert.match(sql, /app_private\.has_active_workspace_membership\(person\.id, candidate\.workspace_id\)/);
  assert.match(sql, /candidate_workspace\.legacy_tenant_key IS NOT NULL/);
  assert.match(sql, /candidate_workspace\.legacy_tenant_key = btrim\(candidate_workspace\.legacy_tenant_key\)/);
  assert.match(sql, /pg_catalog\.lower\(person\.email::text\) = pg_catalog\.lower\(pg_catalog\.btrim\(p_email\)\)/);
  assert.match(sql, /RETURNS TABLE \( user_id uuid, user_email text, password_hash text/);
  assert.match(sql, /CREATE FUNCTION app_private\.create_portal_session\( p_user_id uuid, p_workspace_id uuid, p_expected_password_hash text/);
  assert.match(sql, /person\.password_hash = p_expected_password_hash/);
  assert.match(sql, /FOR SHARE OF person, membership, workspace, organization/);
  assert.match(sql, /RETURN QUERY SELECT created_session_id, p_user_id, selected_user_email, p_workspace_id/);
  assert.match(sql, /FOR SHARE OF source_membership/);
  assert.match(sql, /GRANT UPDATE \(updated_at\) ON app\.organizations, app\.workspaces, app\.organization_memberships, app\.workspace_memberships TO r72_security_definer/);
  for (const table of ['organizations', 'workspaces', 'organization_memberships', 'workspace_memberships']) {
    assert.match(sql, new RegExp(`CREATE POLICY ${table}_security_lock ON app\\.${table} FOR UPDATE TO r72_security_definer USING \\(true\\) WITH CHECK \\(true\\)`));
  }
  assert.match(sql, /octet_length\(p_token_hash\) <> 32/);
  assert.match(sql, /statement_timestamp\(\) \+ interval '14 days'/);
  assert.match(sql, /INSERT INTO app\.user_sessions/);
  assert.match(sql, /CREATE FUNCTION app_private\.upgrade_portal_password_hash/);
  assert.match(sql, /p_expected_hash IS NULL OR p_replacement_hash IS NULL/);
  assert.match(sql, /person\.password_hash = p_expected_hash/);
});

test('0004 revalidates portal sessions inside read and command transactions', async () => {
  const sql = normalise(await readFile(migration4Url, 'utf8'));
  assert.match(sql, /CREATE FUNCTION app_private\.resolve_portal_session\(p_token_hash bytea\)/);
  assert.match(sql, /JOIN app\.users AS person ON person\.id = resolved\.user_id AND person\.status = 'active'/);
  assert.match(sql, /SELECT resolved\.session_id, resolved\.user_id, person\.email::text/);
  assert.match(sql, /CREATE FUNCTION app_private\.lock_active_portal_session/);
  assert.match(sql, /session\.token_hash = p_token_hash/);
  assert.match(sql, /session\.user_id = p_user_id/);
  assert.match(sql, /session\.selected_workspace_id = p_workspace_id/);
  assert.match(sql, /session\.revoked_at IS NULL/);
  assert.match(sql, /session\.expires_at > statement_timestamp\(\)/);
  assert.match(sql, /FOR SHARE OF session/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.lock_active_portal_session\(bytea, uuid, uuid\) TO r72_crm_command/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.active_portal_session\(bytea, uuid, uuid\) TO r72_web/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.lock_active_portal_session[^;]* TO r72_web/);
});

test('0004 exposes an exact read-only migration ledger without exposing its table', async () => {
  const sql = normalise(await readFile(migration4Url, 'utf8'));
  assert.match(sql, /CREATE FUNCTION app_private\.runtime_schema_migrations\(\)/);
  assert.match(sql, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(sql, /FROM app_private\.schema_migrations/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.runtime_schema_migrations\(\) FROM PUBLIC/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.runtime_schema_migrations\(\) TO r72_web/);
  assert.doesNotMatch(sql, /GRANT SELECT ON app_private\.schema_migrations TO r72_web/);
});

test('0005 recreates effective portal authentication under the non-login function owner', async () => {
  const sql = normalise(await readFile(migration5Url, 'utf8'));
  assert.match(sql, /SET LOCAL ROLE r72_owner; GRANT CREATE ON SCHEMA app_private TO r72_security_definer; SET LOCAL ROLE r72_security_definer/);
  for (const signature of [
    'portal_login_credential\\(text\\)',
    'create_portal_session\\(uuid, uuid, text, bytea, bytea, bytea, bytea\\)',
    'resolve_portal_session\\(bytea\\)',
    'upgrade_portal_password_hash\\(uuid, text, text\\)',
  ]) {
    assert.match(sql, new RegExp(`DROP FUNCTION app_private\\.${signature}`));
  }
  assert.equal((sql.match(/CREATE FUNCTION app_private\./g) ?? []).length, 3);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path = pg_catalog/g) ?? []).length, 3);
  assert.doesNotMatch(sql, /CREATE FUNCTION app_private\.upgrade_portal_password_hash/);
  assert.match(sql, /CREATE FUNCTION app_private\.resolve_portal_session\(p_token_hash bytea\)[^;]+\$function\$; SET LOCAL ROLE r72_owner; REVOKE CREATE ON SCHEMA app_private FROM r72_security_definer/);
});

test('0005 removes the JSON tenant bridge and returns canonical identity columns only', async () => {
  const sql = normalise(await readFile(migration5Url, 'utf8'));
  assert.doesNotMatch(sql, /legacy_tenant_key/);
  assert.match(sql, /CREATE FUNCTION app_private\.portal_login_credential\(p_email text\) RETURNS TABLE \( user_id uuid, user_email text, password_hash text, selected_workspace_id uuid \)/);
  assert.match(sql, /CREATE FUNCTION app_private\.create_portal_session\([^;]+RETURNS TABLE \( session_id uuid, user_id uuid, user_email text, selected_workspace_id uuid, expires_at timestamptz \)/);
  assert.match(sql, /CREATE FUNCTION app_private\.resolve_portal_session\(p_token_hash bytea\) RETURNS TABLE \( session_id uuid, user_id uuid, user_email text, selected_workspace_id uuid \)/);
  assert.match(sql, /SELECT resolved\.session_id, resolved\.user_id, person\.email::text, resolved\.selected_workspace_id FROM app_private\.resolve_session\(p_token_hash\) AS resolved/);
});

test('0005 preserves active membership checks, lifecycle locks, and least-privilege grants', async () => {
  const sql = normalise(await readFile(migration5Url, 'utf8'));
  assert.match(sql, /candidate\.status = 'active'/);
  assert.match(sql, /app_private\.has_active_workspace_membership\(person\.id, candidate\.workspace_id\)/);
  assert.match(sql, /person\.status = 'active' AND person\.password_hash IS NOT NULL/);
  for (const predicate of [
    /person\.status = 'active'/,
    /membership\.status = 'active'/,
    /workspace\.status = 'active'/,
    /organization\.status = 'active'/,
  ]) {
    assert.match(sql, predicate);
  }
  assert.match(sql, /person\.password_hash = p_expected_password_hash/);
  assert.match(sql, /FOR SHARE OF person, membership, workspace, organization/);
  assert.match(sql, /selected_source_organization_id IS NOT NULL/);
  assert.match(sql, /source_membership\.status = 'active' FOR SHARE OF source_membership/);
  assert.match(sql, /RAISE EXCEPTION 'portal identity source membership is not active' USING ERRCODE = '42501'/);

  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.portal_login_credential\(text\) TO r72_identity_command/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.create_portal_session\(uuid, uuid, text, bytea, bytea, bytea, bytea\) TO r72_identity_command/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.resolve_portal_session\(bytea\) TO r72_web/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.resolve_portal_session\(bytea\) TO r72_identity_command/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.(?:portal_login_credential|create_portal_session)[^;]+ TO r72_web/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.upgrade_portal_password_hash/);
});

test('bundled migration discovery orders and checksums through source refresh receipts', async () => {
  const migrations = await discoverMigrations();
  const tail = migrations.slice(6);
  assert.deepEqual(tail.map(({ filename, version }) => ({ filename, version })), [
    { filename: '0007_public_schema_hardening.sql', version: 7 },
    { filename: '0008_setup_delivery_recovery.sql', version: 8 },
    { filename: '0009_neon_integration_repairs.sql', version: 9 },
    { filename: '0010_delivery_lease_portability.sql', version: 10 },
    { filename: '0011_stable_chronology_defaults.sql', version: 11 },
    { filename: '0012_paid_checkout_provenance.sql', version: 12 },
    { filename: '0013_setup_delivery_provider_settlement.sql', version: 13 },
    { filename: '0014_conversion_journeys.sql', version: 14 },
    { filename: '0015_external_event_shadow_bridge.sql', version: 15 },
    { filename: '0016_property_predator_growth_evidence.sql', version: 16 },
    { filename: '0017_property_predator_growth_projector.sql', version: 17 },
    { filename: '0018_property_predator_journey_runtime.sql', version: 18 },
    { filename: '0019_legacy_lead_import_foundation.sql', version: 19 },
    { filename: '0020_legacy_lead_journey_board_materialization.sql', version: 20 },
    { filename: '0021_company_content_versions_and_approvals.sql', version: 21 },
    { filename: '0022_provider_operations_and_inbox_core.sql', version: 22 },
    { filename: '0023_provider_operation_dispatch.sql', version: 23 },
    { filename: '0024_mailgun_webhook_evidence.sql', version: 24 },
    { filename: '0025_property_predator_email_pilot_boundary.sql', version: 25 },
    { filename: '0026_database_installation_identity.sql', version: 26 },
    { filename: '0027_property_predator_founder_bootstrap.sql', version: 27 },
    { filename: '0028_operator_action_control_foundation.sql', version: 28 },
    { filename: '0029_property_predator_sso_identity.sql', version: 29 },
    { filename: '0030_property_predator_complete_snapshot_staging.sql', version: 30 },
    { filename: '0031_property_predator_brand_brain_foundation.sql', version: 31 },
    { filename: '0032_property_predator_affiliate_compliance_foundation.sql', version: 32 },
    { filename: '0033_property_predator_company_asset_foundation.sql', version: 33 },
    { filename: '0034_property_predator_email_pilot_clock_fence.sql', version: 34 },
    { filename: '0035_company_asset_portal_session_capability.sql', version: 35 },
    { filename: '0036_portal_abuse_limits.sql', version: 36 },
    { filename: '0037_crm_bounded_page_indexes.sql', version: 37 },
    { filename: '0038_test_inbox_webhook_inbound.sql', version: 38 },
    { filename: '0039_public_social_campaign_scheduler.sql', version: 39 },
    { filename: '0040_public_social_operational_planner.sql', version: 40 },
    { filename: '0041_public_social_worker_runtime_readiness.sql', version: 41 },
    { filename: '0042_content_adapter_runtime_installation_readiness.sql', version: 42 },
    { filename: '0043_property_predator_mailgun_worker_jobs.sql', version: 43 },
    { filename: '0044_company_content_sync_command_consumption.sql', version: 44 },
    { filename: '0045_property_predator_email_pilot_signed_recovery_guard.sql', version: 45 },
    { filename: '0046_neon_mailgun_worker_creator_membership.sql', version: 46 },
    { filename: '0047_property_predator_owned_seed_campaign_loop.sql', version: 47 },
    { filename: '0048_property_predator_owned_seed_live_message.sql', version: 48 },
    { filename: '0049_property_predator_owned_seed_attestation_window.sql', version: 49 },
    { filename: '0050_property_predator_mailgun_inbound_reply.sql', version: 50 },
    { filename: '0051_property_predator_campaign_machine.sql', version: 51 },
    { filename: '0052_property_predator_owned_public_social_live_foundation.sql', version: 52 },
    { filename: '0053_property_predator_meta_whatsapp_live_foundation.sql', version: 53 },
    { filename: '0054_property_predator_customer_email_live_foundation.sql', version: 54 },
    { filename: '0055_property_predator_operational_conversion_inbox.sql', version: 55 },
    { filename: '0056_property_predator_twilio_sms_live_foundation.sql', version: 56 },
    { filename: '0057_property_predator_live_channel_emergency_pause.sql', version: 57 },
    { filename: '0058_property_predator_whatsapp_activation_readiness.sql', version: 58 },
    { filename: '0059_property_predator_owned_social_activation_readiness.sql', version: 59 },
    { filename: '0060_owned_social_function_acl_repair.sql', version: 60 },
    { filename: '0061_property_predator_twilio_sms_founder_binding.sql', version: 61 },
    { filename: '0062_operational_inbox_live_evidence_read_boundary.sql', version: 62 },
    { filename: '0063_contact_permission_founder_decisions.sql', version: 63 },
    { filename: '0064_founder_email_pilot_endpoint_and_readiness.sql', version: 64 },
    { filename: '0065_founder_pilot_preparation_and_evidence.sql', version: 65 },
    { filename: '0066_founder_email_endpoint_select_repair.sql', version: 66 },
    { filename: '0067_founder_pilot_preparation_source_approval_repair.sql', version: 67 },
    { filename: '0068_founder_pilot_preparation_approval_state_repair.sql', version: 68 },
    { filename: '0069_founder_pilot_preparation_trigger_capture_repair.sql', version: 69 },
    { filename: '0070_founder_pilot_evidence_runtime_contract_repair.sql', version: 70 },
    { filename: '0071_founder_pilot_evidence_startup_identity_repair.sql', version: 71 },
    { filename: '0072_founder_mailgun_inbound_sender_binding_repair.sql', version: 72 },
    { filename: '0073_founder_mailgun_inbound_live_job_correlation_repair.sql', version: 73 },
    { filename: '0074_property_predator_zernio_social_connections.sql', version: 74 },
    { filename: '0075_zernio_social_read_session_acl_repair.sql', version: 75 },
    { filename: '0076_zernio_social_expired_intent_delete_acl_repair.sql', version: 76 },
    { filename: '0077_company_content_sync_session_acl_repair.sql', version: 77 },
    { filename: '0078_company_content_adapter_catalog_acl_repair.sql', version: 78 },
    { filename: '0079_property_predator_zernio_reply_lifecycle.sql', version: 79 },
    { filename: '0080_instagram_linkedin_calendar_live_rail.sql', version: 80 },
    { filename: '0081_founder_mailgun_inbound_dual_job_correlation.sql', version: 81 },
    { filename: '0082_founder_email_pilot_readiness_membership_rls_repair.sql', version: 82 },
    { filename: '0083_founder_email_pilot_readiness_membership_rls_tightening.sql', version: 83 },
    { filename: '0084_founder_email_pilot_readiness_app_rls_repair.sql', version: 84 },
    { filename: '0085_property_predator_zernio_calendar_publishing.sql', version: 85 },
    { filename: '0086_property_predator_zernio_linkedin_comment_replies.sql', version: 86 },
    { filename: '0087_property_predator_zernio_live_channel_truth.sql', version: 87 },
    { filename: '0088_property_predator_zernio_calendar_command.sql', version: 88 },
    { filename: '0089_property_predator_zernio_social_dm_truth.sql', version: 89 },
    { filename: '0090_property_predator_daily_social_outreach_foundation.sql', version: 90 },
    { filename: '0091_property_predator_creator_watch_and_message_families.sql', version: 91 },
    { filename: '0092_property_predator_zernio_inbound_data_plane.sql', version: 92 },
    { filename: '0093_property_predator_zernio_facebook_engagement.sql', version: 93 },
    { filename: '0094_property_predator_zernio_direct_calendar.sql', version: 94 },
    { filename: '0095_property_predator_calendar_reconciliation_and_media.sql', version: 95 },
    { filename: '0096_zernio_direct_calendar_lock_repair.sql', version: 96 },
    { filename: '0097_property_predator_zernio_calendar_safe_cutover.sql', version: 97 },
    { filename: '0098_zernio_messaging_provider_account_binding.sql', version: 98 },
    { filename: '0099_generated_draft_adapter_session_lock.sql', version: 99 },
    { filename: '0100_social_publication_copy_delivery.sql', version: 100 },
    { filename: '0101_generated_social_planning_compatibility.sql', version: 101 },
    { filename: '0102_combined_social_post_image.sql', version: 102 },
    { filename: '0103_content_source_refresh_receipts.sql', version: 103 },
    { filename: '0104_combined_social_planning_validation.sql', version: 104 },
    { filename: '0105_public_social_planner_session_lock.sql', version: 105 },
    { filename: '0106_finance_planning_drafts.sql', version: 106 },
    { filename: '0107_investor_programme.sql', version: 107 },
    { filename: '0108_investor_sites.sql', version: 108 },
    { filename: '0109_investor_mail_connections.sql', version: 109 },
    { filename: '0110_investor_email_workflow.sql', version: 110 },
    { filename: '0111_investor_email_dispatch.sql', version: 111 },
    { filename: '0112_investor_email_replies.sql', version: 112 },
    { filename: '0113_mhp_brand.sql', version: 113 },
    { filename: '0114_mhp_commerce.sql', version: 114 },
    { filename: '0115_mhp_auth.sql', version: 115 },
    { filename: '0116_mhp_members.sql', version: 116 },
    { filename: '0117_mhp_manual_grants.sql', version: 117 },
    { filename: '0118_mhp_catalogue_v3.sql', version: 118 },
    { filename: '0119_mhp_deal_desk.sql', version: 119 },
    { filename: '0120_mhp_deal_desk_credit.sql', version: 120 },
    { filename: '0121_mhp_prospects_learning.sql', version: 121 },
    { filename: '0122_property_predator_sms_phone_verification.sql', version: 122 },
    { filename: '0123_sms_phone_receipt_trigger_acl.sql', version: 123 },
    { filename: '0124_mhp_brand_marketing_workspace.sql', version: 124 },
    { filename: '0125_mhp_webinar_lead_candidates.sql', version: 125 },
    { filename: '0126_mhp_owner_email_editor.sql', version: 126 },
    { filename: '0127_mhp_followup_sequences.sql', version: 127 },
    { filename: '0128_mhp_sequence_capture_entry.sql', version: 128 },
    { filename: '0129_mhp_local_channel_drafts.sql', version: 129 },
    { filename: '0130_mhp_owned_sms_pilot.sql', version: 130 },
    { filename: '0131_seo_blog_engine.sql', version: 131 },
    { filename: '0132_seo_blog_social_promotion.sql', version: 132 },
    { filename: '0133_seo_blog_social_dispatch_reservations.sql', version: 133 },
    { filename: '0134_mhp_event_phone_programme.sql', version: 134 },
    { filename: '0135_mhp_event_phone_signup_handoff.sql', version: 135 },
    { filename: '0136_mhp_webinar_applications.sql', version: 136 },
    { filename: '0137_seo_blog_media_storage.sql', version: 137 },
    { filename: '0138_seo_blog_method_packs.sql', version: 138 },
    { filename: '0139_method_evidence_campaign_creators.sql', version: 139 },
    { filename: '0140_private_method_automatic_defaults.sql', version: 140 },
    { filename: '0141_mhp_event_whatsapp_programme.sql', version: 141 },
    { filename: '0142_mhp_payments_live.sql', version: 142 },
    { filename: '0143_mhp_whatsapp_direct_inbox.sql', version: 143 },
    { filename: '0144_creative_studio_library.sql', version: 144 },
    { filename: '0145_seo_owner_limits.sql', version: 145 },
    { filename: WEBINARS_MIGRATION, version: 146 },
    { filename: GROUP_HQ_SSO_MIGRATION, version: 147 },
    { filename: OPERATOR_OAUTH_MIGRATION, version: 148 },
    { filename: '0149_mhp_kits.sql', version: 149 },
    { filename: '0150_mhp_kit_course_credit.sql', version: 150 },
    { filename: '0151_mhp_whatsapp_owner_one_to_one.sql', version: 151 },
    { filename: PP_FOLLOWUP_MIGRATION, version: 152 },
    { filename: EMAIL_BLOCK_MIGRATION, version: 153 },
    { filename: SEO_BLOG_ATTACH_MIGRATION, version: 154 },
    { filename: EMAIL_CONNECTION_MIGRATION, version: 155 },
    { filename: EMAIL_PROTECTION_MIGRATION, version: 156 },
    { filename: EMAIL_ALLOWLIST_MIGRATION, version: 157 },
    { filename: AFFILIATE_MIGRATION, version: 158 },
    { filename: MHP_BOOK_CRM_MIGRATION, version: 159 },
    { filename: GROUP_HQ_STAFF_MIGRATION, version: 160 },
    { filename: GROUP_HQ_STAFF_EMAIL_MIGRATION, version: 161 },
    { filename: GROUP_HQ_STAFF_EMAIL_CONFIRM_MIGRATION, version: 162 },
    { filename: GROUP_HQ_STAFF_EMAIL_REVIEW_MIGRATION, version: 163 },
    { filename: GROUP_HQ_STAFF_EMAIL_REPLIES_MIGRATION, version: 164 },
  ]);
  const sources = [
    (await readFile(migration7Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration8Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration9Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration10Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration11Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration12Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration13Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration14Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration15Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration16Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration17Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration18Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration19Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration20Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration21Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration22Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration23Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration24Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration25Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration26Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration27Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration28Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration29Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration30Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration31Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration32Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration33Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration34Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration35Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration36Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration37Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration38Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration39Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration40Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration41Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration42Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration43Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration44Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration45Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration46Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration47Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration48Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration49Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration50Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration51Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration52Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration53Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration54Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration55Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration56Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration57Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration58Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration59Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration60Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration61Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration62Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration63Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration64Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration65Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration66Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration67Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration68Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration69Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration70Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration71Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration72Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration73Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration74Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration75Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration76Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration77Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration78Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration79Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration80Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration81Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration82Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration83Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration84Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration85Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration86Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration87Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration88Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration89Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration90Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration91Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration92Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration93Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration94Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration95Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration96Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration97Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration98Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration99Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration100Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration101Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration102Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration103Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration104Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration105Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration106Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration107Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration108Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration109Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration110Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration111Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration112Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration113Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration114Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration115Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration116Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration117Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration118Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration119Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration120Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration121Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration122Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration123Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration124Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration125Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration126Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration127Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration128Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration129Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration130Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration131Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration132Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration133Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration134Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration135Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration136Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration137Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration138Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration139Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration140Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration141Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration142Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration143Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration144Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration145Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration146Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration147Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration148Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration149Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration150Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration151Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration152Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration153Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration154Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration155Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration156Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration157Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration158Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration159Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration160Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration161Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration162Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration163Url, 'utf8')).replace(/\r\n?/g, '\n'),
    (await readFile(migration164Url, 'utf8')).replace(/\r\n?/g, '\n'),
  ];
  // A source list shorter than the discovered tail would hash `undefined` and
  // pass nothing; make the pairing itself an assertion.
  assert.equal(sources.length, tail.length);
  assert.equal(tail.find(m=>m.version===130)?.checksum, 'e6bb5be3a87e0fde3e29d3f47edde1c5daf8492f4c368f80e2e4335f5b239797');
  assert.equal(tail.find(m=>m.version===131)?.checksum, '904c4651c51da6507370ca7eb2f271ca0347a27d76c60b0f24a19aba01695784');
  assert.equal(tail.find(m=>m.version===132)?.checksum, SEO_BLOG_SOCIAL_PROMOTION_CHECKSUM);
  assert.equal(tail.find(m=>m.version===133)?.checksum, '457402d6dc48129fe457044564a99720061bdc2e701e84ddbbb9cd957bba591f');
  assert.equal(tail.find(m=>m.version===134)?.checksum, 'c3480208038aace2211f7a50cf64cb6cda45bedce980d274bdb661a7b9466e33');
  assert.equal(tail.find(m=>m.version===135)?.checksum, '9f73caa543ac243304063866897c4900301c4bb64bcf7f6d238cd668c8cc2be2');
  assert.equal(tail.find(m=>m.version===136)?.checksum, '9bf6605cdc536794fae989964542eb8253cdd49ebd995d3e6dd346c01c746139');
  assert.equal(tail.find(m=>m.version===137)?.checksum, 'ff85dc3ee825e2529333fc8efb0de070a05e43786717d9ae279aa469e41e1255');
  assert.equal(tail.find(m=>m.version===142)?.checksum, '2f5ee2ad95de6244a080d20120b106820536eca8f0df5ca6a8a124c8e78f910d');
  assert.equal(tail.find(m=>m.version===143)?.checksum, '69eae7f9f1672973b6dcf72fd093922df7cf94580da9f535e063a1fa886bc42e');
  assert.equal(tail.find(m=>m.version===144)?.checksum, CREATIVE_STUDIO_CHECKSUM);
  assert.equal(tail.find(m=>m.version===145)?.checksum, SEO_LIMITS_CHECKSUM);
  assert.equal(tail.find(m=>m.version===146)?.checksum, WEBINARS_CHECKSUM);
  assert.equal(tail.find(m=>m.version===147)?.checksum, GROUP_HQ_SSO_CHECKSUM);
  assert.equal(tail.find(m=>m.version===148)?.checksum, OPERATOR_OAUTH_CHECKSUM);
  assert.equal(tail.find(m=>m.version===152)?.checksum, PP_FOLLOWUP_CHECKSUM);
  assert.equal(tail.find(m=>m.version===153)?.checksum, EMAIL_BLOCK_CHECKSUM);
  assert.equal(tail.find(m=>m.version===154)?.checksum, SEO_BLOG_ATTACH_CHECKSUM);
  assert.equal(tail.find(m=>m.version===155)?.checksum, EMAIL_CONNECTION_CHECKSUM);
  assert.equal(tail.find(m=>m.version===156)?.checksum, EMAIL_PROTECTION_CHECKSUM);
  assert.equal(tail.find(m=>m.version===157)?.checksum, EMAIL_ALLOWLIST_CHECKSUM);
  assert.equal(tail.find(m=>m.version===158)?.checksum, AFFILIATE_CHECKSUM);
  assert.equal(tail.find(m=>m.version===159)?.checksum, MHP_BOOK_CRM_CHECKSUM);
  assert.equal(tail.find(m=>m.version===160)?.checksum, GROUP_HQ_STAFF_CHECKSUM);
  assert.equal(tail.find(m=>m.version===161)?.checksum, GROUP_HQ_STAFF_EMAIL_CHECKSUM);
  assert.equal(tail.find(m=>m.version===162)?.checksum, GROUP_HQ_STAFF_EMAIL_CONFIRM_CHECKSUM);
  assert.equal(tail.find(m=>m.version===163)?.checksum, GROUP_HQ_STAFF_EMAIL_REVIEW_CHECKSUM);
  assert.equal(tail.find(m=>m.version===164)?.checksum, GROUP_HQ_STAFF_EMAIL_REPLIES_CHECKSUM);
  for (const [index, migration] of tail.entries()) {
    assert.equal(migration!.checksum, createHash('sha256').update(sources[index]!, 'utf8').digest('hex'));
  }
});

test('0152 keeps PP follow-up email runs pinned, additive and behind definer functions', async () => {
  const sql = normalise(await readFile(migration152Url, 'utf8'));
  const pinned = "d975ff66-336a-46c2-b36b-d7095a11af97";
  for (const table of ['pp_followup_runs', 'pp_followup_sends', 'pp_followup_dispatch_proofs', 'pp_followup_commands']) {
    assert.ok(sql.includes(`CREATE TABLE app_private.${table}(`), table);
  }
  assert.equal((sql.match(new RegExp(`workspace_id uuid NOT NULL CHECK\\(workspace_id='${pinned}'\\)`, 'g')) ?? []).length, 4);
  // Additive only: no MHP object, no shared-table trigger, no ALTER of an existing table or function.
  assert.doesNotMatch(sql, /mhp_/u);
  assert.doesNotMatch(sql, /ALTER TABLE app\./u);
  assert.doesNotMatch(sql, /ALTER FUNCTION|CREATE OR REPLACE|DROP /u);
  assert.equal((sql.match(/CREATE TRIGGER/g) ?? []).length, 1);
  assert.match(sql, /CREATE TRIGGER pp_followup_proof_immutable BEFORE UPDATE OR DELETE ON app_private\.pp_followup_dispatch_proofs/u);
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.ok(definers >= 15);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.match(sql, /CREATE ROLE r72_pp_followup_definer NOLOGIN NOINHERIT/u);
  assert.match(sql, /REVOKE CREATE ON SCHEMA app_private FROM r72_pp_followup_definer/u);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.pp_followup_snapshot\(bytea,uuid,text\) TO r72_web;/u);
  assert.match(sql, /app_private\.pp_followup_hold_runs\(\) TO r72_identity_command;/u);
  assert.doesNotMatch(sql, /GRANT [^;]*pp_followup_(?:runs|sends|dispatch_proofs|commands)[^;]* TO r72_(?:web|identity_command)/u);
  // The only write outside this feature: an unsubscribe suppression by the system actor, for the two Property
  // Predator marketing purposes and nothing wider (never purpose-free, never another purpose).
  assert.match(sql, /GRANT INSERT ON app\.communication_suppression_events TO r72_pp_followup_definer/u);
  assert.match(sql, /purpose IN\('marketing','property_predator_marketing'\) AND state='suppressed' AND reason='recipient_unsubscribe' AND source='pp\.followup\.unsubscribe'/u);
  assert.equal((sql.match(/GRANT INSERT ON app\./g) ?? []).length, 1);
  assert.doesNotMatch(sql, /GRANT (?:UPDATE|DELETE|ALL)[^;]* ON app\.communication_/u);
  // Permission reads the product purpose as well as the owner-recorded one, at every point, and never the mutable column.
  const allowed = sql.slice(sql.indexOf('CREATE FUNCTION app_private.pp_followup_endpoint_allowed('), sql.indexOf('CREATE FUNCTION app_private.pp_followup_next('));
  assert.equal((allowed.match(/IN\('marketing','property_predator_marketing'\)/g) ?? []).length, 2, 'suppressions and consents both read both purposes');
  assert.match(allowed, /bool_and\(latest\.state='granted'\)/u);
  assert.doesNotMatch(sql, /purpose='marketing'/u, 'no path reads or writes the owner purpose alone');
  assert.ok((sql.match(/pp_followup_endpoint_allowed\(/g) ?? []).length >= 9, 'enrolment, resume, claim (twice), prepare and the owner lists all go through the one rule');
  assert.doesNotMatch(sql, /consent_status/u);
  // Attempts are spent when the hand-off proof is written, never at claim; resume restarts an unclaimed step's clock.
  const claim = sql.slice(sql.indexOf('CREATE FUNCTION app_private.pp_followup_claim('), sql.indexOf('CREATE FUNCTION app_private.pp_followup_prepare('));
  const prepare = sql.slice(sql.indexOf('CREATE FUNCTION app_private.pp_followup_prepare('), sql.indexOf('CREATE FUNCTION app_private.pp_followup_settle('));
  assert.doesNotMatch(claim, /attempts=attempts\+1/u); assert.match(prepare, /SET attempts=attempts\+1/u);
  assert.match(sql, /due_at=CASE WHEN current_send_id IS NULL THEN greatest\(due_at,clock_timestamp\(\)\) ELSE due_at END/u);
  assert.match(sql, /CREATE INDEX pp_followup_runs_contact_point ON app_private\.pp_followup_runs\(contact_point_id\);/u);
  assert.match(sql, /app_private\.pp_followup_settle\(uuid,uuid,text,text\)/u);
  assert.match(sql, /app_private\.pp_followup_command\(bytea,text,uuid,uuid,uuid,uuid,uuid,text,text\[\]\)/u);
});

test('0153 makes a STOP per channel and keeps the email block ledger pinned, additive and behind definer functions', async () => {
  const sql = normalise(await readFile(migration153Url, 'utf8'));
  assert.match(sql, /SET LOCAL lock_timeout='5s';/u);
  // Additive: nothing deleted, truncated or dropped; no existing table altered; no trigger added.
  assert.doesNotMatch(sql, /\bDELETE FROM\b|\bTRUNCATE\b|\bDROP\b/u);
  assert.doesNotMatch(sql, /ALTER TABLE app\./u);
  assert.equal((sql.match(/ALTER TABLE/g) ?? []).length, 4, 'only the two new tables enable and force RLS');
  // The owner-lift audit trail is append-only: insert and read for the definer, nothing else, for nobody else.
  assert.match(sql, /CREATE TABLE app_private\.email_address_block_lifts\(/u);
  assert.match(sql, /GRANT SELECT,INSERT ON app_private\.email_address_block_lifts TO r72_email_block_definer;/u);
  assert.doesNotMatch(sql, /GRANT [^;]*(?:UPDATE|DELETE|ALL)[^;]*email_address_block_lifts/u);
  assert.doesNotMatch(sql, /GRANT [^;]*email_address_block_lifts[^;]* TO r72_(?:web|identity_command)/u);
  assert.doesNotMatch(sql, /CREATE TRIGGER/u);
  assert.doesNotMatch(sql, /UPDATE app\.|UPDATE app_private\.(?!email_address_blocks)/u, 'no existing row is rewritten');
  // A. The only replaced object: the owner one-to-one origin check, same signature, WhatsApp suppressions only.
  assert.equal((sql.match(/CREATE OR REPLACE/g) ?? []).length, 1);
  const origin = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION app_private.mhp_wa_owner_origin_blocked('), sql.indexOf('ALTER POLICY'));
  assert.match(origin, /mhp_wa_owner_origin_blocked\(p_origin_workspace uuid,p_origin_contact uuid,p_origin_point uuid,p_number text\) RETURNS text/u);
  assert.match(origin, /s\.channel='whatsapp'/u);
  assert.doesNotMatch(origin, /sms/u);
  assert.match(origin, /p\.consent_status='opted_out'/u, 'the whole-number opt-out on the contact point still blocks');
  assert.match(origin, /THEN 'number_not_found'/u, 'a removed picked point still blocks');
  const policy = sql.slice(sql.indexOf('ALTER POLICY'), sql.indexOf('CREATE TABLE'));
  assert.match(policy, /ALTER POLICY mhp_wa_owner_origin_suppressions_worker ON app\.communication_suppression_events/u);
  assert.match(policy, /channel='whatsapp'/u); assert.doesNotMatch(policy, /sms/u);
  // B. One pinned private table with forced RLS; only the definer and the owner touch it.
  assert.match(sql, /CREATE TABLE app_private\.email_address_blocks\(/u);
  assert.match(sql, /CHECK\(workspace_id IN\('2789228d-55a6-4688-b1e8-2f70abca990b','d975ff66-336a-46c2-b36b-d7095a11af97'\)\)/u);
  assert.match(sql, /UNIQUE\(workspace_id,source_key,email,reason\)/u);
  assert.match(sql, /CHECK\(scope=CASE reason WHEN 'unsubscribe' THEN 'marketing' ELSE 'all' END\)/u);
  assert.match(sql, /CHECK\(lifted_at IS NULL OR reason IN\('unsubscribe','manual'\) OR \(reason='hard_bounce' AND lifted_by_user_id IS NOT NULL AND lift_note IS NOT NULL AND lifted_event_id IS NULL\)\)/u,
    'a spam complaint is never lifted; a hard bounce only by a named owner with a reason');
  assert.match(sql, /ALTER TABLE app_private\.email_address_blocks FORCE ROW LEVEL SECURITY/u);
  assert.match(sql, /CREATE ROLE r72_email_block_definer NOLOGIN NOINHERIT/u);
  assert.match(sql, /REVOKE CREATE ON SCHEMA app_private FROM r72_email_block_definer,r72_pp_followup_definer/u);
  assert.doesNotMatch(sql, /GRANT [^;]*email_address_blocks[^;]* TO r72_(?:web|identity_command)/u);
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 10);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.equal((sql.match(/IF session_user<>'r72_identity_command'/g) ?? []).length, 6, 'every granted ledger entry point checks its caller');
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.email_block_record\(uuid,text,text,text,text,text,timestamptz\),app_private\.email_block_record_list\(uuid,text,text,jsonb\), app_private\.email_block_lift\(uuid,text,text,text,timestamptz\),app_private\.email_block_decide\(uuid,text,text\),app_private\.email_block_rows\(uuid,integer\), app_private\.email_block_owner_lift\(bytea,uuid,text,text\) TO r72_identity_command;/u);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.pp_followup_release_bounce\(text,uuid,text\) TO r72_email_block_definer;/u, 'the PP release is reachable only through the owner lift');
  assert.match(sql, /state='released' AND purpose IS NULL AND reason='owner_confirmed_working' AND source='pp\.owner\.email_health' AND actor_kind='user' AND actor_user_id IS NOT NULL/u);
  assert.doesNotMatch(sql, /email_block_(?:put|signed_up_since)\([^)]*\)[^;]* TO r72_/u, 'inner helpers are never granted');
  // C. PP's true-reason CRM stop: purpose-free for a dead address or spam report, the two marketing purposes for an unsubscribe.
  assert.match(sql, /\(reason IN\('hard_bounce','spam_complaint'\) AND purpose IS NULL\) OR \(reason='recipient_unsubscribe' AND purpose IN\('marketing','property_predator_marketing'\)\)/u);
  assert.match(sql, /source='pp\.postmark\.bounce' AND actor_kind='system' AND actor_user_id IS NULL/u);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.pp_followup_block_email\(uuid,text\) TO r72_identity_command;/u);
  assert.doesNotMatch(sql, /GRANT (?:INSERT|UPDATE|DELETE|ALL)[^;]* ON app\./u, 'no new write grant on a shared table');
  // Nothing about a message body or provider payload is stored.
  assert.doesNotMatch(sql.slice(sql.indexOf('CREATE TABLE app_private.email_address_blocks('), sql.indexOf('CREATE INDEX email_address_blocks_address')), /body|payload|subject|metadata/iu);
});

test('0154 attaches only the pinned Martin Howard Property workspace, additively, behind two content-command definer functions', async () => {
  const sql = normalise(await readFile(migration154Url, 'utf8'));
  assert.match(sql, /^SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s';/u);
  // Additive: nothing deleted, dropped, altered, rewritten or triggered; no role, table, policy or grant on a table.
  assert.doesNotMatch(sql, /\bDELETE FROM\b|\bTRUNCATE\b|\bDROP\b|\bALTER\b|\bUPDATE\b|CREATE TRIGGER|CREATE OR REPLACE|CREATE ROLE|CREATE TABLE|CREATE POLICY|BEGIN;|COMMIT/u);
  assert.doesNotMatch(sql, /GRANT [^;]* ON (?:TABLE )?app/u);
  assert.equal((sql.match(/CREATE FUNCTION/g) ?? []).length, 2);
  // Owned by r72_owner exactly like seo_blog_create_brand (0131), executable by the content command role only.
  assert.match(sql, /SET LOCAL ROLE r72_owner; CREATE FUNCTION app_private\.seo_blog_attach_workspace_offer\(p_workspace uuid\)/u);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.seo_blog_attach_workspace_offer\(uuid\), app_private\.seo_blog_attach_workspace\(uuid,uuid,text,jsonb\) FROM PUBLIC;/u);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.seo_blog_attach_workspace_offer\(uuid\), app_private\.seo_blog_attach_workspace\(uuid,uuid,text,jsonb\) TO r72_content_command; RESET ROLE;$/u);
  assert.equal((sql.match(/GRANT /g) ?? []).length, 1);
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 2);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.equal((sql.match(/IF session_user<>'r72_content_command' THEN RAISE EXCEPTION/g) ?? []).length, definers, 'every entry point checks its caller');
  // Pinned: the MHP workspace in the MHP organisation, its canonical slug, an active org owner who can manage it.
  const attach = sql.slice(sql.indexOf('CREATE FUNCTION app_private.seo_blog_attach_workspace('), sql.indexOf('REVOKE ALL'));
  assert.match(attach, /brand CONSTANT uuid:='2789228d-55a6-4688-b1e8-2f70abca990b'; org CONSTANT uuid:='ba41b1a4-9752-4dbf-8312-d04a0f03d0b8';/u);
  assert.match(attach, /IF p_workspace IS DISTINCT FROM brand THEN RAISE EXCEPTION/u);
  assert.match(attach, /w\.id=brand AND w\.organization_id=org AND w\.slug::text='mhp-brand-marketing' AND w\.status='active' AND o\.status='active'/u);
  assert.match(attach, /m\.organization_id=org AND m\.user_id=actor AND m\.role='owner' AND m\.status='active' AND m\.revoked_at IS NULL/u);
  assert.match(attach, /NOT app_private\.can_manage_workspace\(actor,brand\)/u);
  assert.match(attach, /pg_advisory_xact_lock\(hashtextextended\('seo-blog-brand:'\|\|actor::text,131\)\)/u, 'the same per-user lock as seo_blog_create_brand');
  assert.match(attach, /INSERT INTO app\.seo_blog_brands\(workspace_id,organization_id,created_by_user_id,website,settings\) VALUES\(brand,org,actor,p_website,p_settings\) ON CONFLICT \(workspace_id\) DO NOTHING;/u);
  assert.match(attach, /INSERT INTO app\.seo_blog_brand_commands\(user_id,command_id,workspace_id\) VALUES\(actor,p_command,brand\);/u);
  // Writes only the two blog tables: never a workspace, organisation, membership, CRM, consent, webinar or email row.
  assert.deepEqual([...sql.matchAll(/INSERT INTO ([a-z_.]+)/g)].map((m) => m[1]), ['app.seo_blog_brands', 'app.seo_blog_brand_commands']);
  assert.doesNotMatch(sql, /contact|consent|suppression|webinar|email|crm|pipeline|mhp_/iu);
  const offer = sql.slice(sql.indexOf('CREATE FUNCTION app_private.seo_blog_attach_workspace_offer('), sql.indexOf('CREATE FUNCTION app_private.seo_blog_attach_workspace(p_command'));
  assert.match(offer, /RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER/u);
  assert.doesNotMatch(offer, /INSERT|pg_advisory/u);
  assert.match(offer, /NOT EXISTS\(SELECT 1 FROM app\.seo_blog_brands b WHERE b\.workspace_id='2789228d-55a6-4688-b1e8-2f70abca990b'\)/u);
});

test('0155 keeps email connections pinned to Property Predator, additive, behind identity-command definer functions that re-check the owner', async () => {
  const sql = normalise(await readFile(migration155Url, 'utf8'));
  assert.match(sql, /^SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s';/u);
  // Additive: nothing deleted, dropped, altered on an existing table, rewritten or triggered; no ALTER except on the new tables.
  assert.doesNotMatch(sql, /\bDELETE FROM\b|\bTRUNCATE\b|\bDROP\b|CREATE TRIGGER|CREATE OR REPLACE|ALTER POLICY|ALTER FUNCTION|BEGIN;|COMMIT/u);
  for (const altered of sql.matchAll(/ALTER TABLE ([a-z_.]+)/g)) assert.ok(['app_private.email_connections', 'app_private.email_connection_events', 'app_private.email_protection_events'].includes(altered[1]!), altered[1]);
  assert.doesNotMatch(sql, /UPDATE app\.|INSERT INTO app\./u, 'no existing app table is written');
  assert.deepEqual([...sql.matchAll(/CREATE TABLE ([a-z_.]+)/g)].map(m => m[1]), ['app_private.email_connections', 'app_private.email_connection_events', 'app_private.email_protection_events']);
  for (const table of ['email_connections', 'email_connection_events', 'email_protection_events']) {
    assert.match(sql, new RegExp(`ALTER TABLE app_private\\.${table} ENABLE ROW LEVEL SECURITY; ALTER TABLE app_private\\.${table} FORCE ROW LEVEL SECURITY; REVOKE ALL ON app_private\\.${table} FROM PUBLIC;`, 'u'));
    assert.match(sql, new RegExp(`CREATE TABLE app_private\\.${table}\\( (?:id uuid PRIMARY KEY DEFAULT gen_random_uuid\\(\\), )?workspace_id uuid (?:PRIMARY KEY|NOT NULL) CHECK\\(workspace_id='d975ff66-336a-46c2-b36b-d7095a11af97'\\)`, 'u'), `${table} is pinned`);
  }
  // The NOLOGIN definer role, as 0153 makes its own.
  assert.match(sql, /CREATE ROLE r72_email_connection_definer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;/u);
  // Append-only events: the definer may only insert and read them.
  assert.match(sql, /GRANT SELECT,INSERT ON app_private\.email_connection_events TO r72_email_connection_definer;/u);
  assert.match(sql, /GRANT SELECT,INSERT ON app_private\.email_protection_events TO r72_email_connection_definer;/u);
  assert.doesNotMatch(sql, /GRANT [^;]*(?:UPDATE|DELETE)[^;]* ON app_private\.email_(?:connection|protection)_events/u);
  // The definer can never change mode, the test list, the protection state, the caps or the go-live approval.
  const updatable = /GRANT UPDATE\(([^)]*)\) ON app_private\.email_connections TO r72_email_connection_definer;/u.exec(sql)![1]!.split(',');
  for (const column of ['mode', 'test_recipients', 'protection_state', 'protection_reason', 'protection_since', 'daily_cap', 'hourly_cap', 'warmup_started_at', 'go_live_approved_by', 'go_live_approved_at', 'workspace_id']) {
    assert.equal(updatable.includes(column), false, column);
  }
  // Groundwork defaults and CHECKs.
  assert.match(sql, /mode text NOT NULL DEFAULT 'off' CHECK\(mode IN\('off','test','live'\)\)/u);
  assert.match(sql, /protection_state text NOT NULL DEFAULT 'ok' CHECK\(protection_state IN\('ok','slowed','paused','off'\)\)/u);
  assert.match(sql, /daily_cap integer NOT NULL DEFAULT 50 CHECK\(daily_cap>=0\), hourly_cap integer NOT NULL DEFAULT 13 CHECK\(hourly_cap>=0\)/u);
  assert.match(sql, /numbers jsonb NOT NULL DEFAULT '\{\}'::jsonb CHECK\(jsonb_typeof\(numbers\)='object' AND octet_length\(numbers::text\)<=4000 AND numbers::text!~'@'\)/u, 'no address in the protection numbers');
  // Every definer function: search_path=pg_catalog and the identity-command check; only those executable are granted.
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 14);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.equal((sql.match(/IF session_user<>'r72_identity_command' THEN RAISE EXCEPTION 'Email connection boundary required'/g) ?? []).length, definers, 'every entry point checks its caller');
  const granted = /GRANT EXECUTE ON FUNCTION (app_private\.email_connection_state[^;]*) TO r72_identity_command;/u.exec(sql)![1]!;
  assert.deepEqual([...granted.matchAll(/app_private\.([a-z_]+)\(/g)].map(m => m[1]), ['email_connection_state', 'email_connection_accept_terms', 'email_connection_begin',
    'email_connection_intend', 'email_connection_record', 'email_connection_save_sealed', 'email_connection_sealed', 'email_connection_checked', 'email_connection_disconnect', 'email_connection_sources']);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.email_connection_actor\(bytea,uuid\) TO r72_email_connection_definer;/u);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.email_connection_person\(uuid\) TO r72_email_connection_definer;/u);
  // The owner rule: the session resolved in SQL with this workspace selected, an active organisation owner who can manage it.
  const actor = sql.slice(sql.indexOf('CREATE FUNCTION app_private.email_connection_actor('), sql.indexOf('CREATE FUNCTION app_private.email_connection_person('));
  assert.match(actor, /FROM app_private\.resolve_session\(p_session\) r; IF actor IS NULL OR selected IS DISTINCT FROM p_workspace THEN RETURN NULL;/u);
  assert.match(actor, /m\.role='owner' AND m\.status='active' AND m\.revoked_at IS NULL/u);
  assert.match(actor, /AND app_private\.can_manage_workspace\(actor,p_workspace\) THEN RETURN actor;/u);
  // The page read never returns a sealed column.
  const state = sql.slice(sql.indexOf('CREATE FUNCTION app_private.email_connection_state('), sql.indexOf('CREATE FUNCTION app_private.email_connection_accept_terms('));
  assert.doesNotMatch(state.replace(/c\.sealed_[a-z_]+ IS NOT NULL/g, ''), /sealed_/u);
  // Rules before begin.
  const begin = sql.slice(sql.indexOf('CREATE FUNCTION app_private.email_connection_begin('), sql.indexOf('CREATE FUNCTION app_private.email_connection_intend('));
  assert.match(begin, /IF NOT existing OR p_terms IS NULL OR c\.terms_version IS DISTINCT FROM p_terms THEN RETURN 'terms_required'; END IF;/u);
  assert.match(sql, /RESET ROLE; SET LOCAL ROLE r72_owner; REVOKE CREATE ON SCHEMA app_private FROM r72_email_connection_definer; RESET ROLE;$/u);
});

test('0156 is additive on 0155: pinned tables, append-only evidence, the ladder\'s direction and founder-only buttons enforced in SQL', async () => {
  const sql = normalise(await readFile(migration156Url, 'utf8'));
  assert.match(sql, /SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s';/u);
  // Additive: nothing deleted, dropped, replaced or triggered; ALTER only on its own new tables; no role created.
  assert.doesNotMatch(sql, /\bTRUNCATE\b|\bDROP\b|CREATE TRIGGER|CREATE OR REPLACE|ALTER POLICY|ALTER FUNCTION|CREATE ROLE|BEGIN;|COMMIT/u);
  // The one DELETE: counter rows no decision can read any more, inside the prune function, at most 10,000 a call.
  assert.deepEqual([...sql.matchAll(/DELETE FROM ([a-z_.]+)/g)].map(m => m[1]), ['app_private.email_send_events']);
  const prune = sql.slice(sql.indexOf('CREATE FUNCTION app_private.email_send_events_prune('), sql.indexOf('CREATE FUNCTION app_private.email_sending_config('));
  assert.match(prune, /ORDER BY e\.occurred_at DESC OFFSET 49 LIMIT 1; IF v_keep IS NULL THEN RETURN 0; END IF; DELETE FROM app_private\.email_send_events WHERE id IN\(SELECT e\.id FROM app_private\.email_send_events e WHERE e\.workspace_id=p_workspace AND e\.occurred_at<least\(v_now-interval '180 days',v_keep\) LIMIT 10000\);/u);
  const tables = ['app_private.email_sending_controls', 'app_private.email_send_events', 'app_private.email_protection_alerts', 'app_private.email_account_protection', 'app_private.email_account_events'];
  assert.deepEqual([...sql.matchAll(/CREATE TABLE ([a-z_.]+)/g)].map(m => m[1]), tables);
  for (const altered of sql.matchAll(/ALTER TABLE ([a-z_.]+)/g)) assert.ok(tables.includes(altered[1]!), `${altered[1]} is not one of 0156's own tables`);
  assert.doesNotMatch(sql, /UPDATE app\.|INSERT INTO app\./u, 'no app table is written');
  for (const table of tables) assert.match(sql, new RegExp(`ALTER TABLE ${table.replace('.', '\\.')} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table.replace('.', '\\.')} FORCE ROW LEVEL SECURITY; REVOKE ALL ON ${table.replace('.', '\\.')} FROM PUBLIC;`, 'u'), table);
  for (const table of ['email_sending_controls', 'email_send_events']) {
    assert.match(sql, new RegExp(`CREATE TABLE app_private\\.${table}\\( (?:id uuid PRIMARY KEY DEFAULT gen_random_uuid\\(\\), )?workspace_id uuid (?:PRIMARY KEY|NOT NULL) CHECK\\(workspace_id='d975ff66-336a-46c2-b36b-d7095a11af97'\\)`, 'u'), `${table} is pinned`);
  }
  // The 0155 groundwork columns become writable through the definer, nothing else of that table.
  assert.match(sql, /GRANT UPDATE\(mode,test_recipients,protection_state,protection_reason,protection_since,daily_cap,hourly_cap,warmup_started_at,go_live_approved_by,go_live_approved_at\) ON app_private\.email_connections TO r72_email_connection_definer;/u);
  // Append-only evidence: no DELETE anywhere; a counter row can only be settled; the account log only inserted.
  assert.deepEqual([...sql.matchAll(/GRANT ([A-Z,]*DELETE[A-Z,]*) ON ([a-z_.]+)/g)].map(m => [m[1], m[2]]), [['SELECT,INSERT,DELETE', 'app_private.email_send_events']]);
  assert.match(sql, /GRANT SELECT,INSERT,DELETE ON app_private\.email_send_events TO r72_email_connection_definer; GRANT UPDATE\(state,settled_at\) ON app_private\.email_send_events TO r72_email_connection_definer;/u);
  assert.match(sql, /UNIQUE\(workspace_id,event_key\)/u, 'one key per event, whatever its kind');
  assert.match(sql, /CREATE INDEX email_send_events_live ON app_private\.email_send_events\(workspace_id,occurred_at DESC\) WHERE kind='send' AND purpose='live' AND state IN\('reserved','accepted'\);/u);
  assert.match(sql, /GRANT SELECT,INSERT ON app_private\.email_account_events TO r72_email_connection_definer;/u);
  assert.doesNotMatch(sql, /GRANT [^;]*UPDATE[^;]* ON app_private\.email_(?:protection|account)_events/u);
  assert.match(sql, /event_key text NOT NULL CHECK\(event_key~'\^\[!-~\]\{1,200\}\$' AND event_key!~'@'\)/u, 'no address in a counter key');
  // Every definer function: search_path=pg_catalog and the identity-command check.
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 25);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.equal((sql.match(/IF session_user<>'r72_identity_command' THEN RAISE EXCEPTION '(?:Email connection|PP follow-up) boundary required'/g) ?? []).length, definers, 'every function checks its caller');
  const granted = /GRANT EXECUTE ON FUNCTION (app_private\.email_sending_state[^;]*) TO r72_identity_command;/u.exec(sql)![1]!;
  assert.deepEqual([...granted.matchAll(/app_private\.([a-z_]+)\(/g)].map(m => m[1]), ['email_sending_state', 'email_sending_details', 'email_send_reserve', 'email_send_settle',
    'email_counter_record', 'email_send_events_prune', 'email_sending_config', 'email_protection_numbers', 'email_protection_apply', 'email_account_apply', 'email_sending_command', 'email_sending_test_reserve',
    'email_sending_test_result', 'email_protection_status', 'email_protection_founder_view', 'email_protection_founder_act', 'email_protection_alerts_claim', 'email_protection_alert_done']);
  for (const helper of ['email_protection_founder(bytea)', 'email_sending_user_email(uuid)', 'email_sending_owner_emails(uuid)']) {
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION app_private\\.${helper.replace(/[()]/g, '\\$&')} TO r72_email_connection_definer;`, 'u'), helper);
  }
  // The founder: the session resolved again here, and only a user on the founder list (0145's seo_limit_operators).
  const founder = sql.slice(sql.indexOf('CREATE FUNCTION app_private.email_protection_founder('), sql.indexOf('CREATE FUNCTION app_private.email_sending_user_email('));
  assert.match(founder, /FROM app_private\.resolve_session\(p_session\) r; IF actor IS NOT NULL AND EXISTS\(SELECT 1 FROM app_private\.seo_limit_operators o WHERE o\.user_id=actor\) THEN RETURN actor;/u);
  const act = sql.slice(sql.indexOf('CREATE FUNCTION app_private.email_protection_founder_act('), sql.indexOf('CREATE FUNCTION app_private.email_protection_alerts_claim('));
  assert.match(act, /actor:=app_private\.email_protection_founder\(p_session\); IF actor IS NULL THEN RAISE EXCEPTION 'Founder required' USING ERRCODE='42501';/u);
  // The system can only move a business up the ladder (or slowed back to ok), and a second own pause in 90 days is off.
  const apply = sql.slice(sql.indexOf('CREATE FUNCTION app_private.email_protection_apply('), sql.indexOf('CREATE FUNCTION app_private.email_account_apply('));
  assert.match(apply, /IF c\.protection_state<>p_from THEN RETURN 'stale'; END IF;/u);
  assert.match(apply, /IF NOT \(p_from=p_to OR \(p_from='ok' AND p_to IN\('slowed','paused','off'\)\) OR \(p_from='slowed' AND p_to IN\('ok','paused','off'\)\)\) THEN RETURN 'refused'; END IF;/u);
  assert.match(apply, /p\.kind IN\('paused','switched_off'\) AND p\.numbers->>'cause'='own' AND p\.occurred_at>v_now-interval '90 days'; IF v_prior IS NOT NULL THEN/u);
  // S-3: off only with 50 live sends since the founder's restart; with fewer, paused again (and why is recorded).
  assert.match(apply, /e\.occurred_at>=coalesce\(s\.counted_since,'-infinity'::timestamptz\); v_numbers:=v_numbers\|\|jsonb_build_object\('previousPauseAt',v_prior,'sendsSinceRestart',v_since\); IF v_since>=50 OR v_pauses>=2 THEN v_to:='off'; v_kind:='switched_off'; ELSE v_to:='paused'; v_kind:='paused'; END IF;/u);
  // A repeat offender is removed: the third own pause within 90 days is off whatever was sent.
  assert.match(apply, /SELECT max\(p\.occurred_at\),count\(\*\) INTO v_prior,v_pauses FROM app_private\.email_protection_events p/u);
  assert.match(apply, /IF v_to IN\('ok','slowed'\) AND \(p_daily<>v_daily OR p_hourly<>v_hourly\) THEN RETURN 'refused'; END IF;/u, 'caps from the ramp only');
  assert.match(apply, /IF p_sample='passed' AND \(s\.sample_full_at IS NULL OR s\.sample_full_at>v_now-interval '2 hours'\) THEN RETURN 'refused'; END IF;/u);
  // Every send is reserved against the holds and caps before it is handed to Postmark.
  const reserve = sql.slice(sql.indexOf('CREATE FUNCTION app_private.email_send_reserve('), sql.indexOf('CREATE FUNCTION app_private.email_send_settle('));
  for (const hold of ["RETURN 'off'", "RETURN 'owner_paused'", "RETURN 'account_held'", "RETURN 'paused'", "RETURN 'not_live'", "RETURN 'not_approved'", "RETURN 'needs_test'",
    "RETURN 'sample_held'", "RETURN 'sample_wait'", "RETURN 'daily_cap'", "RETURN 'hourly_cap'", "RETURN 'replayed'"]) {
    assert.ok(reserve.includes(hold), hold);
  }
  assert.match(reserve, /IF sample_count>=50 THEN UPDATE app_private\.email_sending_controls SET sample_state='waiting'/u);
  // The page and the founder never get a sealed value; only the sender's read does.
  for (const name of ['email_sending_state', 'email_protection_status']) {
    const start = sql.indexOf(`CREATE FUNCTION app_private.${name}(`);
    assert.doesNotMatch(sql.slice(start, sql.indexOf('END $f$;', start)), /sealed/u, name);
  }
  assert.match(sql, /'sealedServerToken',c\.sealed_server_token/u);
  // Every send-path query compares with one moment taken in the function, never with clock_timestamp() row by row.
  for (const name of ['email_send_reserve', 'email_protection_counts', 'email_sending_config', 'email_protection_numbers']) {
    const start = sql.indexOf(`CREATE FUNCTION app_private.${name}(`);
    assert.doesNotMatch(sql.slice(start, sql.indexOf('END $f$;', start)), /occurred_at[<>=]+clock_timestamp\(\)/u, name);
  }
  // The held runs' windows: owned by 0152's PP follow-up definer, identity command only, bounded, never a handed-off step.
  const wait = sql.slice(sql.indexOf('CREATE FUNCTION app_private.pp_followup_hold_wait('));
  assert.match(sql, /RESET ROLE; SET LOCAL ROLE r72_pp_followup_definer; CREATE FUNCTION app_private\.pp_followup_hold_wait\(\)/u);
  assert.match(wait, /IF session_user<>'r72_identity_command' THEN RAISE EXCEPTION 'PP follow-up boundary required' USING ERRCODE='42501';/u);
  // The latest hand-off proof decides, as 0152's claim does: unresolved and not the owner-acknowledged unknown one.
  assert.match(wait, /NOT EXISTS\(SELECT 1 FROM \(SELECT p\.id,p\.accepted FROM app_private\.pp_followup_dispatch_proofs p WHERE p\.send_id=q\.id ORDER BY p\.checked_at DESC,p\.id DESC LIMIT 1\) p WHERE p\.accepted IS NULL AND p\.id IS DISTINCT FROM r\.unknown_ack_proof_id\)/u);
  // S-2: gated on the runs that can wait, never on one that cannot.
  assert.match(wait, /min\(r\.due_at\) OVER \(\) AS oldest/u);
  assert.match(wait, /FROM due d WHERE d\.oldest<v_now-interval '20 minutes'\)/u);
  assert.match(wait, /ORDER BY r\.due_at,r\.id LIMIT 5000\)/u);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.pp_followup_hold_wait\(\) TO r72_identity_command;/u);
  assert.match(sql, /RESET ROLE; SET LOCAL ROLE r72_owner; REVOKE CREATE ON SCHEMA app_private FROM r72_email_connection_definer,r72_pp_followup_definer; RESET ROLE;$/u);
});

test('0121 keeps prospects, stories, sends and course text behind definer functions', async () => {
  const sql = normalise(await readFile(migration121Url, 'utf8'));
  for (const table of ['mhp_prospects', 'mhp_prospect_signups', 'mhp_marketing_sends', 'mhp_member_stories', 'mhp_lesson_progress', 'mhp_course_modules', 'mhp_course_lessons']) {
    assert.match(sql, new RegExp(`'${table}'`));
  }
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE CREATE ON SCHEMA app_private FROM r72_mhp_prospect_definer/);
  assert.doesNotMatch(sql, /GRANT (SELECT|INSERT|UPDATE|DELETE)[^;]* TO r72_(web|identity_command)\b/);
  assert.match(sql, /number_text !~ '£'/);
  assert.match(sql, /mhp_course_content\(bytea,text\) TO r72_web/);
  assert.match(sql, /app_private\.mhp_import_course\(bytea,jsonb\) TO r72_identity_command/);
  assert.match(sql, /IF tier='desk' AND left\(p_lesson,2\) NOT IN\('00','01'\)/);
});

test('0009 stabilises session defaults and grants only the claim-lock capability', async () => {
  const foundation = normalise(await readFile(migration2Url, 'utf8'));
  const sql = normalise(await readFile(migration9Url, 'utf8'));
  assert.match(foundation, /CHECK \(expires_at > created_at\)/);
  assert.match(foundation, /CHECK \(last_seen_at >= created_at\)/);
  assert.match(sql, /SET LOCAL ROLE r72_owner/);
  assert.match(sql, /ALTER TABLE app\.user_sessions ALTER COLUMN last_seen_at SET DEFAULT statement_timestamp\(\), ALTER COLUMN created_at SET DEFAULT statement_timestamp\(\)/);
  assert.doesNotMatch(sql, /DROP CONSTRAINT/);
  assert.match(sql, /GRANT UPDATE \(created_at\) ON app_private\.account_setup_claims TO r72_security_definer/);
  assert.doesNotMatch(sql, /GRANT UPDATE ON app_private\.account_setup_claims/);
});

test('0010 repairs lease renewal without weakening its function boundary', async () => {
  const sql = normalise(await readFile(migration10Url, 'utf8'));
  assert.match(sql, /CREATE OR REPLACE FUNCTION app_private\.renew_account_setup_delivery_lease\(/);
  assert.match(sql, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(sql, /SET lease_expires_at = least\(/);
  assert.doesNotMatch(sql, /pg_catalog\.least/);
  assert.match(sql, /REVOKE CREATE ON SCHEMA app_private FROM r72_setup_delivery_definer/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.renew_account_setup_delivery_lease\( uuid, bytea, integer \) FROM PUBLIC/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.renew_account_setup_delivery_lease\( uuid, bytea, integer \) TO r72_setup_delivery_command/);
});

test('0011 makes lifecycle chronology deterministic without inverting event facts', async () => {
  const crm = normalise(await readFile(migration3Url, 'utf8'));
  const sql = normalise(await readFile(migration11Url, 'utf8'));
  const stableColumns: Readonly<Record<string, readonly string[]>> = {
    'app.organizations': ['created_at', 'updated_at'],
    'app.users': ['created_at', 'updated_at'],
    'app.organization_branding': ['created_at', 'updated_at'],
    'app.workspaces': ['created_at', 'updated_at'],
    'app.organization_domains': ['created_at', 'updated_at'],
    'app.organization_memberships': ['granted_at', 'updated_at'],
    'app.workspace_memberships': ['granted_at', 'updated_at'],
    'app.membership_invitations': ['created_at', 'updated_at'],
    'app.identity_action_tokens': ['created_at'],
    'app.contacts': ['created_at', 'updated_at'],
    'app.contact_points': ['created_at', 'updated_at'],
    'app.pipelines': ['created_at', 'updated_at'],
    'app.pipeline_stages': ['created_at', 'updated_at'],
    'app.opportunities': ['created_at', 'updated_at'],
    'app.tasks': ['created_at', 'updated_at'],
    'app.command_receipts': ['created_at'],
    'app_private.account_setup_deliveries': ['created_at', 'updated_at'],
    'app_private.account_setup_claims': ['created_at'],
  };
  for (const [table, columns] of Object.entries(stableColumns)) {
    for (const column of columns) {
      assert.match(
        sql,
        new RegExp(`ALTER TABLE ${table.replace('.', '\\.')}[^;]*ALTER COLUMN ${column} SET DEFAULT statement_timestamp\\(\\)`),
      );
    }
  }
  assert.match(crm, /CHECK \(closed_at IS NULL OR closed_at >= created_at\)/);
  assert.match(crm, /CHECK \(completed_at IS NULL OR completed_at >= created_at\)/);
  assert.doesNotMatch(sql, /ALTER TABLE app\.(?:activities|outbox_events|user_sessions)/);
  assert.doesNotMatch(sql, /DROP CONSTRAINT/);
});

test('0012 creates an isolated private paid-checkout ledger with hash-only claims', async () => {
  const sql = normalise(await readFile(migration12Url, 'utf8'));
  const tables = [...sql.matchAll(/CREATE TABLE app_private\.([a-z_]+) \(/g)]
    .map((match) => match[1]!);
  assert.deepEqual(tables, [
    'checkout_intents',
    'order_claim_grants',
    'stripe_checkout_events',
    'platform_orders',
  ]);

  assert.match(sql, /CREATE ROLE r72_commerce_definer NOLOGIN NOINHERIT/);
  assert.match(sql, /rolname = 'r72_commerce_definer' AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls/);
  assert.match(sql, /Unsafe commerce role membership/);
  assert.match(sql, /Unsafe commerce role grant/);
  assert.doesNotMatch(
    sql,
    /ALTER ROLE [^;]*\b(?:SUPERUSER|NOSUPERUSER|CREATEDB|NOCREATEDB|CREATEROLE|NOCREATEROLE|REPLICATION|NOREPLICATION|BYPASSRLS|NOBYPASSRLS)\b/,
  );

  const claimTable = /CREATE TABLE app_private\.order_claim_grants \((.*?)\);/.exec(sql)?.[1];
  assert.ok(claimTable);
  assert.match(claimTable, /token_hash bytea NOT NULL UNIQUE CHECK \(octet_length\(token_hash\) = 32\)/);
  assert.doesNotMatch(claimTable, /raw_token|claim_token|token_value|token_plaintext/);

  for (const table of ['checkout_intents', 'order_claim_grants', 'stripe_checkout_events', 'platform_orders']) {
    const definition = new RegExp(`CREATE TABLE app_private\\.${table} \\((.*?)\\);`).exec(sql)?.[1];
    assert.ok(definition);
    assert.match(definition, /DEFAULT statement_timestamp\(\)/);
  }
  assert.match(sql, /FOREIGN KEY \(organization_id, workspace_id\) REFERENCES app\.workspaces \(organization_id, id\)/);
  assert.match(sql, /FOREIGN KEY \(workspace_id, owner_user_id\) REFERENCES app\.workspace_memberships \(workspace_id, user_id\)/);
  assert.match(sql, /CHECK \(provisioned_at IS NULL OR provisioned_at >= created_at\)/);
  assert.doesNotMatch(sql, /paid_at <= created_at/);
});

test('0012 begins and binds one-off Checkout with exact immutable commercial facts', async () => {
  const sql = normalise(await readFile(migration12Url, 'utf8'));
  const begin = /CREATE FUNCTION app_private\.begin_one_off_checkout\((.*?)END \$function\$;/.exec(sql)?.[1];
  const bind = /CREATE FUNCTION app_private\.bind_one_off_checkout_session\((.*?)END \$function\$;/.exec(sql)?.[1];
  assert.ok(begin);
  assert.ok(bind);

  assert.match(sql, /expected_mode text NOT NULL DEFAULT 'payment' CHECK \(expected_mode = 'payment'\)/);
  assert.match(sql, /product_key = 'autopsy' AND through_stage = 'S1' AND NOT portal_access/);
  assert.match(sql, /product_key IN \('core', 'core_bump', 'pro'\) AND through_stage = 'S9' AND portal_access/);
  for (const binding of [
    'normalized_product_key',
    'p_entitlement_version',
    'p_through_stage',
    'p_portal_access',
    'normalized_price_id',
    'p_expected_amount_minor',
    'normalized_currency',
    "'payment'",
    'p_expected_livemode',
    "pg_catalog.encode(p_order_claim_hash, 'hex')",
  ]) {
    assert.ok(begin.includes(binding), `begin request hash binds ${binding}`);
  }
  assert.match(begin, /pg_catalog\.pg_advisory_xact_lock\( pg_catalog\.hashtextextended\(normalized_request_key, 7200012\) \)/);
  assert.match(begin, /created_expires_at timestamptz := pg_catalog\.date_trunc\('second', statement_timestamp\(\)\) \+ interval '1 hour'/);
  assert.match(begin, /existing_request_hash <> stable_request_hash/);
  assert.match(begin, /checkout idempotency key was reused with different input/);
  assert.match(begin, /INSERT INTO app_private\.order_claim_grants \( checkout_intent_id, token_hash, expires_at \)/);
  assert.match(begin, /RETURN QUERY SELECT existing_intent_id, existing_provider_key, existing_expires_at, existing_session_id, false/);

  assert.match(bind, /FROM app_private\.checkout_intents AS intent WHERE intent\.id = p_checkout_intent_id FOR UPDATE/);
  assert.match(bind, /selected_provider_key <> normalized_provider_key/);
  assert.match(bind, /checkout intent is already bound to a different Stripe Session/);
  assert.match(bind, /selected_status <> 'created' OR selected_expires_at <= statement_timestamp\(\)/);
  assert.match(bind, /SET stripe_session_id = normalized_session_id, status = 'session_created', updated_at = statement_timestamp\(\)/);
});

test('0012 records signed Checkout completion idempotently and rejects commercial mismatches', async () => {
  const sql = normalise(await readFile(migration12Url, 'utf8'));
  const webhook = /CREATE FUNCTION app_private\.record_paid_checkout_completed\((.*?)END \$function\$;/.exec(sql)?.[1];
  assert.ok(webhook);

  assert.match(webhook, /INSERT INTO app_private\.stripe_checkout_events/);
  assert.match(webhook, /ON CONFLICT \(event_id\) DO NOTHING/);
  assert.match(webhook, /existing_payload_sha256 <> p_payload_sha256 OR existing_event_type <> normalized_event_type/);
  assert.match(webhook, /Stripe event id was replayed with different signed payload bytes/);
  for (const rejection of [
    'unsupported_event_type',
    'unknown_checkout_intent',
    'checkout_completed_after_expiry',
    'metadata_schema_mismatch',
    'client_reference_mismatch',
    'checkout_session_unbound',
    'checkout_session_mismatch',
    'checkout_intent_state_mismatch',
    'checkout_mode_mismatch',
    'checkout_not_paid',
    'checkout_livemode_mismatch',
    'checkout_price_mismatch',
    'checkout_line_item_count_mismatch',
    'checkout_quantity_mismatch',
    'checkout_amount_mismatch',
    'checkout_currency_mismatch',
    'payment_intent_missing',
    'payment_intent_conflict',
    'checkout_completion_conflict',
  ]) {
    assert.ok(webhook.includes(`'${rejection}'`), `webhook rejects ${rejection}`);
  }
  assert.match(webhook, /p_provider_created_at > selected_expires_at/);
  assert.match(webhook, /p_line_item_count IS DISTINCT FROM 1/);
  assert.match(webhook, /receipt_email_is_valid := p_receipt_email IS NOT NULL AND length\(normalized_receipt_email\) BETWEEN 3 AND 320/);
  assert.match(webhook, /CASE WHEN receipt_email_is_valid THEN 'awaiting_intake' ELSE 'blocked' END/);
  assert.match(webhook, /CASE WHEN receipt_email_is_valid THEN NULL ELSE 'missing_or_invalid_receipt_email' END/);
  assert.match(webhook, /SET status = 'completed', completed_at = statement_timestamp\(\), updated_at = statement_timestamp\(\)/);
  assert.doesNotMatch(webhook, /provision_customer_workspace/);
});

test('0012 atomically consumes a paid portal claim through native provisioning', async () => {
  const sql = normalise(await readFile(migration12Url, 'utf8'));
  const authorize = /CREATE FUNCTION app_private\.authorize_paid_portal_fulfilment\((.*?)\$function\$;/.exec(sql)?.[1];
  const fulfil = /CREATE FUNCTION app_private\.fulfil_paid_portal_checkout_with_setup_delivery\((.*?)END \$function\$;/.exec(sql)?.[1];
  assert.ok(authorize);
  assert.ok(fulfil);

  assert.match(authorize, /claim\.token_hash = p_order_claim_hash/);
  assert.match(authorize, /intent\.status = 'completed' AND platform_order\.financial_status = 'paid' AND platform_order\.portal_access/);
  assert.match(authorize, /platform_order\.fulfilment_status = 'awaiting_intake' AND claim\.consumed_at IS NULL AND claim\.expires_at > statement_timestamp\(\)/);

  const intentLock = fulfil.indexOf('FROM app_private.checkout_intents AS intent');
  const orderLock = fulfil.indexOf('FROM app_private.platform_orders AS platform_order', intentLock);
  const claimLock = fulfil.indexOf('FROM app_private.order_claim_grants AS claim', orderLock);
  const replayBranch = fulfil.indexOf("IF selected_fulfilment_status = 'provisioned' THEN", claimLock);
  const recipientValidation = fulfil.indexOf('IF p_recipient_email_hash IS NULL', replayBranch);
  const nativeProvision = fulfil.indexOf('FROM app_private.provision_customer_workspace_with_setup_delivery(', claimLock);
  const claimConsume = fulfil.indexOf('UPDATE app_private.order_claim_grants AS claim', nativeProvision);
  const orderLink = fulfil.indexOf('UPDATE app_private.platform_orders AS platform_order', claimConsume);
  assert.ok(intentLock >= 0 && intentLock < orderLock && orderLock < claimLock
    && claimLock < replayBranch && replayBranch < recipientValidation
    && recipientValidation < nativeProvision && nativeProvision < claimConsume && claimConsume < orderLink);
  assert.match(fulfil, /JOIN app_private\.account_setup_deliveries AS delivery ON delivery\.id = existing_setup_delivery_id AND delivery\.action_token_id = action_token\.id/);
  assert.match(fulfil, /RETURN QUERY SELECT existing_organization_id, existing_workspace_id, existing_owner_user_id, existing_setup_action_token_id, existing_setup_expires_at, existing_setup_delivery_id, existing_setup_delivery_generation, false/);
  assert.match(fulfil, /p_recipient_email_hash <> public\.digest\( pg_catalog\.convert_to\(pg_catalog\.lower\(selected_receipt_email\), 'UTF8'\), 'sha256' \)/);
  assert.match(fulfil, /FROM app_private\.provision_customer_workspace_with_setup_delivery\( normalized_session_id,[^;]+selected_receipt_email/);
  assert.match(fulfil, /SET consumed_at = statement_timestamp\(\)/);
  assert.match(fulfil, /SET fulfilment_status = 'provisioned', organization_id = provisioned_organization_id, workspace_id = provisioned_workspace_id, owner_user_id = provisioned_owner_user_id, setup_action_token_id = provisioned_setup_action_token_id, setup_delivery_id = provisioned_setup_delivery_id, provisioned_at = statement_timestamp\(\), updated_at = statement_timestamp\(\)/);
});

test('0012 exposes function capabilities without runtime table or inner-provisioning bypass', async () => {
  const sql = normalise(await readFile(migration12Url, 'utf8'));
  const securityDefinerCount = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  const fixedPathCount = (sql.match(/SET search_path = pg_catalog/g) ?? []).length;
  assert.equal(securityDefinerCount, 5);
  assert.equal(fixedPathCount, securityDefinerCount);

  for (const table of ['checkout_intents', 'order_claim_grants', 'stripe_checkout_events', 'platform_orders']) {
    assert.doesNotMatch(
      sql,
      new RegExp(`GRANT [^;]*app_private\\.${table}[^;]* TO r72_(?:web|public|worker|webhook|readonly|crm_command|identity_command|provisioning_command|setup_delivery_command|setup_reissue_command)`),
    );
  }
  for (const helper of [
    'begin_one_off_checkout',
    'bind_one_off_checkout_session',
    'record_paid_checkout_completed',
    'authorize_paid_portal_fulfilment',
    'fulfil_paid_portal_checkout_with_setup_delivery',
  ]) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION app_private\\.${helper}\\([^;]+\\) FROM PUBLIC`));
  }
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.begin_one_off_checkout\([^;]+\) TO r72_public/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.bind_one_off_checkout_session\([^;]+\) TO r72_public/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.record_paid_checkout_completed\([^;]+\) TO r72_webhook/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.authorize_paid_portal_fulfilment\([^;]+\) TO r72_provisioning_command/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.fulfil_paid_portal_checkout_with_setup_delivery\([^;]+\) TO r72_provisioning_command/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.provision_customer_workspace_with_setup_delivery\([^;]+\) FROM r72_provisioning_command/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.provision_customer_workspace_with_setup_delivery\([^;]+\) TO r72_provisioning_command/);
});

test('0013 records provider acceptance as an all-or-nothing delivered fact', async () => {
  const sql = normalise(await readFile(migration13Url, 'utf8'));
  for (const column of [
    'provider_id text',
    'provider_reference_id text',
    'provider_accepted_at timestamptz',
    'acceptance_recorded_at timestamptz',
  ]) {
    assert.match(sql, new RegExp(`ADD COLUMN ${column}`));
  }
  assert.match(sql, /state = 'delivered' AND provider_id IS NOT NULL AND provider_reference_id IS NOT NULL AND provider_accepted_at IS NOT NULL AND acceptance_recorded_at IS NOT NULL/);
  assert.match(sql, /provider_id IS NULL AND provider_reference_id IS NULL AND provider_accepted_at IS NULL AND acceptance_recorded_at IS NULL/);
  assert.match(sql, /provider_reference_id ~ '\^\[A-Za-z0-9\]\[A-Za-z0-9\._:-\]\{0,254\}\$'/);
  assert.match(sql, /delivered_at = acceptance_recorded_at/);
  assert.match(sql, /provider_accepted_at >= created_at - interval '5 minutes'/);
  assert.match(sql, /provider_accepted_at <= acceptance_recorded_at \+ interval '5 minutes'/);
  assert.match(sql, /CREATE UNIQUE INDEX account_setup_deliveries_provider_reference_uq ON app_private\.account_setup_deliveries \(provider_id, provider_reference_id\) WHERE provider_id IS NOT NULL AND provider_reference_id IS NOT NULL/);
});

test('0013 caps initial leases and settles accepted or permanent provider outcomes under the live hash fence', async () => {
  const sql = normalise(await readFile(migration13Url, 'utf8'));
  assert.match(sql, /lease_expires_at = least\( statement_timestamp\(\) \+ pg_catalog\.make_interval\(secs => p_lease_seconds\), candidates\.setup_expires_at \)/);
  assert.match(sql, /CREATE FUNCTION app_private\.acknowledge_account_setup_delivery_acceptance/);
  assert.match(sql, /SET state = 'delivered', encryption_iv = NULL, encrypted_payload = NULL, authentication_tag = NULL, lease_token_hash = NULL, lease_expires_at = NULL, provider_id = normalized_provider_id, provider_reference_id = normalized_provider_reference, provider_accepted_at = p_provider_accepted_at, acceptance_recorded_at = statement_timestamp\(\), delivered_at = statement_timestamp\(\)/);
  assert.match(sql, /delivery\.state = 'leased' AND delivery\.superseded_at IS NULL AND delivery\.lease_token_hash = p_lease_token_hash AND delivery\.lease_expires_at > statement_timestamp\(\)/);
  assert.match(sql, /p_provider_accepted_at >= delivery\.created_at - interval '5 minutes'/);
  assert.doesNotMatch(sql, /p_provider_accepted_at < statement_timestamp\(\) - interval/);
  assert.match(sql, /CREATE FUNCTION app_private\.reject_account_setup_delivery_permanently/);
  assert.match(sql, /SET state = 'dead_letter', encryption_iv = NULL, encrypted_payload = NULL, authentication_tag = NULL, lease_token_hash = NULL, lease_expires_at = NULL, last_error_code = normalized_error_code, dead_lettered_at = statement_timestamp\(\)/);
});

test('0013 removes unattributed acknowledgement and grants only exact settlement functions', async () => {
  const sql = normalise(await readFile(migration13Url, 'utf8'));
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.acknowledge_account_setup_delivery\(uuid, bytea\) FROM r72_setup_delivery_command/);
  for (const signature of [
    'acknowledge_account_setup_delivery_acceptance\\( uuid, bytea, text, text, timestamptz \\)',
    'reject_account_setup_delivery_permanently\\( uuid, bytea, text \\)',
  ]) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION app_private\\.${signature} FROM PUBLIC`));
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION app_private\\.${signature} TO r72_setup_delivery_command`));
  }
  assert.match(sql, /LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog/g);
  assert.match(sql, /REVOKE CREATE ON SCHEMA app_private FROM r72_setup_delivery_definer/);
});

test('0014 creates and registers one forced-RLS conversion foundation', async () => {
  const sql = normalise(await readFile(migration14Url, 'utf8'));
  const tables = [...sql.matchAll(/CREATE TABLE app\.([a-z_]+) \(/g)]
    .map((match) => match[1]!);
  const expectedTables = [
    'lead_score_models',
    'lead_score_model_versions',
    'conversion_journeys',
    'conversion_journey_versions',
    'conversion_journey_milestones',
    'conversion_journey_triggers',
    'conversion_enrollments',
    'communication_consent_events',
    'communication_suppression_events',
    'conversion_commerce_facts',
    'conversion_milestone_facts',
    'lead_score_snapshots',
  ];
  assert.deepEqual(tables, expectedTables);

  const rls = /DO \$rls\$(.*?)\$rls\$;/.exec(sql)?.[1];
  assert.ok(rls);
  assert.match(rls, /ALTER TABLE app\.%I ENABLE ROW LEVEL SECURITY/);
  assert.match(rls, /ALTER TABLE app\.%I FORCE ROW LEVEL SECURITY/);
  assert.match(rls, /FOR ALL TO r72_owner USING \(true\) WITH CHECK \(true\)/);
  for (const table of expectedTables) {
    const definition = new RegExp(`CREATE TABLE app\\.${table} \\((.*?)\\);`).exec(sql)?.[1];
    assert.ok(definition, `${table} has a table definition`);
    assert.match(definition, /workspace_id uuid NOT NULL/);
    assert.match(definition, /UNIQUE \(workspace_id, id\)/);
    assert.match(rls, new RegExp(`'${table}'`));
    assert.match(sql, new RegExp(`\\('app', '${table}', 'workspace_id'\\)`));
  }

  assert.match(sql, /ADD CONSTRAINT contact_points_workspace_id_id_contact_id_uq UNIQUE \(workspace_id, id, contact_id\)/);
  assert.doesNotMatch(sql, /(?:CREATE|ALTER|INSERT INTO|UPDATE|DELETE FROM) app_private\.platform_orders/);
});

test('0014 pins immutable journey and score versions through same-workspace keys', async () => {
  const sql = normalise(await readFile(migration14Url, 'utf8'));
  assert.match(sql, /FOREIGN KEY \(workspace_id, id, active_version_id\) REFERENCES app\.lead_score_model_versions \(workspace_id, model_id, id\) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED/);
  assert.match(sql, /FOREIGN KEY \(workspace_id, id, active_version_id\) REFERENCES app\.conversion_journey_versions \(workspace_id, journey_id, id\) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED/);
  assert.match(sql, /UNIQUE \(workspace_id, model_id, version_no\)/);
  assert.match(sql, /UNIQUE \(workspace_id, journey_id, version_no\)/);
  assert.match(sql, /definition_sha256 bytea NOT NULL CHECK \(octet_length\(definition_sha256\) = 32\)/);
  for (const versionTable of ['lead_score_model_versions', 'conversion_journey_versions']) {
    const versionDefinition = new RegExp(`CREATE TABLE app\\.${versionTable} \\((.*?)\\);`).exec(sql)?.[1];
    assert.ok(versionDefinition);
    assert.match(versionDefinition, /published_at timestamptz/);
    assert.match(versionDefinition, /CHECK \(published_at IS NULL OR published_at >= created_at\)/);
  }
  assert.match(sql, /FOREIGN KEY \(workspace_id, journey_id, journey_version_id\) REFERENCES app\.conversion_journey_versions \(workspace_id, journey_id, id\) ON DELETE RESTRICT/);
  assert.match(sql, /FOREIGN KEY \(workspace_id, opportunity_id, contact_id\) REFERENCES app\.opportunities \(workspace_id, id, contact_id\) ON DELETE RESTRICT/);
  assert.match(sql, /FOREIGN KEY \(workspace_id, journey_version_id, current_milestone_id\) REFERENCES app\.conversion_journey_milestones \(workspace_id, journey_version_id, id\) ON DELETE RESTRICT/);
  assert.match(sql, /FOREIGN KEY \(workspace_id, enrollment_id, contact_id, score_model_version_id\) REFERENCES app\.conversion_enrollments \(workspace_id, id, contact_id, score_model_version_id\) ON DELETE RESTRICT/);
  const activationGate = /CREATE FUNCTION app_private\.require_active_journey_completion\(\)(.*?)\$function\$;/.exec(sql)?.[1];
  assert.ok(activationGate);
  assert.match(activationGate, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(activationGate, /IF NEW\.status = 'active' THEN/);
  assert.match(activationGate, /milestone\.journey_version_id = NEW\.active_version_id AND milestone\.is_completion/);
  assert.match(activationGate, /IF completion_count <> 1 THEN/);
  assert.match(sql, /CREATE CONSTRAINT TRIGGER conversion_journeys_active_completion_ck AFTER INSERT OR UPDATE OF status, active_version_id ON app\.conversion_journeys DEFERRABLE INITIALLY DEFERRED/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.require_active_journey_completion\(\) FROM PUBLIC/);

  for (const functionName of [
    'require_monotonic_score_model_activation',
    'mark_score_model_version_published',
    'require_monotonic_journey_activation',
    'mark_journey_version_published',
    'require_unpublished_journey_version',
  ]) {
    const functionBody = new RegExp(`CREATE FUNCTION app_private\\.${functionName}\\(\\)(.*?)\\$function\\$;`).exec(sql)?.[1];
    assert.ok(functionBody, `${functionName} exists`);
    assert.match(functionBody, /SECURITY DEFINER SET search_path = pg_catalog/);
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION app_private\\.${functionName}\\(\\) FROM PUBLIC`));
  }
  assert.match(sql, /require_monotonic_score_model_activation[\s\S]+target_version < latest_published_version/);
  assert.match(sql, /require_monotonic_journey_activation[\s\S]+target_version < latest_published_version/);
  assert.match(sql, /SET published_at = coalesce\(version_row\.published_at, statement_timestamp\(\)\)/g);
  assert.match(sql, /IF NOT FOUND THEN RAISE EXCEPTION 'active score model version could not be published'/);
  assert.match(sql, /IF NOT FOUND THEN RAISE EXCEPTION 'active conversion journey version could not be published'/);
  assert.match(sql, /CREATE TRIGGER lead_score_models_publish_version AFTER INSERT OR UPDATE OF status, active_version_id ON app\.lead_score_models FOR EACH ROW WHEN \(NEW\.status = 'active'\)/);
  assert.match(sql, /CREATE TRIGGER conversion_journeys_publish_version AFTER INSERT OR UPDATE OF status, active_version_id ON app\.conversion_journeys FOR EACH ROW WHEN \(NEW\.status = 'active'\)/);
  assert.match(sql, /CREATE TRIGGER conversion_journeys_monotonic_activation_ck BEFORE UPDATE OF status, active_version_id ON app\.conversion_journeys/);
  assert.match(sql, /CREATE TRIGGER lead_score_models_monotonic_activation_ck BEFORE UPDATE OF status, active_version_id ON app\.lead_score_models/);
  const childFreeze = /CREATE FUNCTION app_private\.require_unpublished_journey_version\(\)(.*?)\$function\$;/.exec(sql)?.[1];
  assert.ok(childFreeze);
  assert.match(childFreeze, /published_at/);
  assert.match(childFreeze, /FOR UPDATE/);
  assert.match(childFreeze, /published conversion journey versions are frozen/);
  assert.match(sql, /CREATE TRIGGER conversion_journey_milestones_unpublished_ck BEFORE INSERT ON app\.conversion_journey_milestones/);
  assert.match(sql, /CREATE TRIGGER conversion_journey_triggers_unpublished_ck BEFORE INSERT ON app\.conversion_journey_triggers/);
  assert.match(sql, /trigger_kind = 'event' AND source_key IN \( 'identity\.account\.created', 'product\.analysis\.completed' \)/);
  assert.match(sql, /trigger_kind = 'commerce' AND source_key = 'payment_collected'/);
  assert.doesNotMatch(sql, /trigger_kind <> 'commerce' OR source_key = 'payment_collected'/);
  const versionLock = /CREATE FUNCTION app_private\.lock_conversion_journey_version\( p_journey_id uuid, p_version_no integer \)(.*?)\$function\$;/.exec(sql)?.[1];
  assert.ok(versionLock);
  assert.match(versionLock, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(versionLock, /trusted_workspace_id := app_private\.current_workspace_id\(\)/);
  assert.match(versionLock, /app_private\.can_manage_workspace\(trusted_user_id, trusted_workspace_id\)/);
  assert.match(versionLock, /version_row\.workspace_id = trusted_workspace_id/);
  assert.match(versionLock, /FOR UPDATE/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.lock_conversion_journey_version\(uuid, integer\) FROM PUBLIC/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.lock_conversion_journey_version\(uuid, integer\) TO r72_crm_command/);

  for (const delimiter of [
    'configuration_version_policies',
    'configuration_child_policies',
  ]) {
    const policyBlock = new RegExp(`DO \\$${delimiter}\\$(.*?)\\$${delimiter}\\$;`).exec(sql)?.[1];
    assert.ok(policyBlock);
    assert.match(policyBlock, /FOR INSERT TO r72_crm_command/);
    assert.doesNotMatch(policyBlock, /FOR (?:UPDATE|DELETE)/);
  }
  const containerPolicies = /DO \$configuration_container_policies\$(.*?)\$configuration_container_policies\$;/.exec(sql)?.[1];
  assert.ok(containerPolicies);
  assert.match(containerPolicies, /status = ''draft'' AND active_version_id IS NULL/);
  const childPolicies = /DO \$configuration_child_policies\$(.*?)\$configuration_child_policies\$;/.exec(sql)?.[1];
  assert.ok(childPolicies);
  assert.match(childPolicies, /draft_version\.published_at IS NULL/);
  for (const table of [
    'lead_score_model_versions',
    'conversion_journey_versions',
    'conversion_journey_milestones',
    'conversion_journey_triggers',
    'communication_consent_events',
    'communication_suppression_events',
    'conversion_commerce_facts',
    'conversion_milestone_facts',
    'lead_score_snapshots',
  ]) {
    assert.doesNotMatch(sql, new RegExp(`GRANT (?:UPDATE|DELETE)[^;]*app\\.${table}`));
  }
});

test('0014 separates human commands, verified webhook facts, and read-only roles', async () => {
  const sql = normalise(await readFile(migration14Url, 'utf8'));
  const managerContainers = /DO \$configuration_container_policies\$(.*?)\$configuration_container_policies\$;/.exec(sql)?.[1];
  assert.ok(managerContainers);
  assert.match(managerContainers, /app_private\.can_manage_workspace/);
  assert.match(managerContainers, /FOR INSERT TO r72_crm_command/);
  assert.match(managerContainers, /FOR UPDATE TO r72_crm_command/);

  for (const role of ['r72_web', 'r72_worker']) {
    assert.doesNotMatch(
      sql,
      new RegExp(`GRANT (?:INSERT|UPDATE|DELETE)[^;]* TO [^;]*\\b${role}\\b`),
    );
  }
  assert.doesNotMatch(sql, /GRANT (?:INSERT|UPDATE|DELETE)[^;]*app\.(?:lead_score_models|lead_score_model_versions|conversion_journeys|conversion_journey_versions|conversion_journey_milestones|conversion_journey_triggers)[^;]* TO [^;]*\br72_webhook\b/);
  assert.doesNotMatch(sql, /GRANT INSERT ON app\.conversion_commerce_facts TO [^;]*\br72_crm_command\b/);
  assert.match(sql, /CREATE POLICY conversion_commerce_facts_webhook_insert ON app\.conversion_commerce_facts FOR INSERT TO r72_webhook WITH CHECK \( workspace_id = app_private\.current_workspace_id\(\) AND actor_kind = 'webhook' AND actor_user_id IS NULL \)/);
  assert.match(sql, /CREATE POLICY communication_suppression_events_webhook_insert[^;]+state = 'suppressed'[^;]+actor_kind = 'webhook'/);
  assert.match(sql, /CREATE POLICY conversion_milestone_facts_command_insert[^;]+source_kind = 'manual'[^;]+actor_kind = 'user'/);
  assert.match(sql, /CREATE POLICY lead_score_snapshots_webhook_insert[^;]+actor_kind = 'webhook'/);

  const commandEnrollmentInsert = /CREATE POLICY conversion_enrollments_command_insert(.*?);/.exec(sql)?.[1];
  const commandEnrollmentUpdate = /CREATE POLICY conversion_enrollments_command_update(.*?);/.exec(sql)?.[1];
  const webhookEnrollmentInsert = /CREATE POLICY conversion_enrollments_webhook_insert(.*?);/.exec(sql)?.[1];
  const webhookEnrollmentUpdate = /CREATE POLICY conversion_enrollments_webhook_update(.*?);/.exec(sql)?.[1];
  assert.ok(commandEnrollmentInsert);
  assert.ok(commandEnrollmentUpdate);
  assert.ok(webhookEnrollmentInsert);
  assert.ok(webhookEnrollmentUpdate);
  for (const insertPolicy of [commandEnrollmentInsert, webhookEnrollmentInsert]) {
    assert.match(insertPolicy, /FROM app\.conversion_journey_versions AS selected_version/);
    assert.match(insertPolicy, /selected_version\.score_model_version_id IS NOT DISTINCT FROM conversion_enrollments\.score_model_version_id/);
  }
  for (const commandPolicy of [commandEnrollmentInsert, commandEnrollmentUpdate]) {
    assert.match(commandPolicy, /status <> 'completed'[^;]+completion\.is_completion/);
    assert.match(commandPolicy, /NOT EXISTS \([^;]+milestone\.semantic = 'sale'/);
    assert.doesNotMatch(commandPolicy, /conversion_milestone_facts/);
  }
  assert.match(webhookEnrollmentUpdate, /status <> 'completed'[^;]+completion\.is_completion/);
  assert.match(webhookEnrollmentUpdate, /NOT EXISTS \([^;]+milestone\.semantic = 'sale'/);
  assert.match(webhookEnrollmentUpdate, /OR EXISTS \([^;]+FROM app\.conversion_milestone_facts AS fact/);
  assert.match(webhookEnrollmentUpdate, /fact\.milestone_semantic = 'sale' AND fact\.source_kind = 'commerce'/);
});

test('0014 makes consent, payment-backed sales, and score evidence durable facts', async () => {
  const sql = normalise(await readFile(migration14Url, 'utf8'));
  assert.match(sql, /FOREIGN KEY \(workspace_id, contact_point_id, contact_id\) REFERENCES app\.contact_points \(workspace_id, id, contact_id\) ON DELETE RESTRICT/g);
  assert.match(sql, /state text NOT NULL CHECK \(state IN \('granted', 'denied', 'withdrawn'\)\)/);
  assert.match(sql, /state text NOT NULL CHECK \(state IN \('suppressed', 'released'\)\)/);
  assert.match(sql, /COMMENT ON COLUMN app\.contact_points\.consent_status IS 'Compatibility hint only; outbound eligibility must use communication consent and suppression events\.'/);
  assert.equal((sql.match(/endpoint_identity_sha256 bytea NOT NULL CHECK \(octet_length\(endpoint_identity_sha256\) = 32\)/g) ?? []).length, 2);
  const endpointCapture = /CREATE FUNCTION app_private\.capture_communication_endpoint_identity\(\)(.*?)\$function\$;/.exec(sql)?.[1];
  assert.ok(endpointCapture);
  assert.match(endpointCapture, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(endpointCapture, /point\.kind, point\.value, point\.normalized_value/);
  assert.match(endpointCapture, /NEW\.endpoint_identity_sha256 := public\.digest/);
  assert.match(sql, /CREATE TRIGGER communication_consent_events_capture_endpoint_identity BEFORE INSERT ON app\.communication_consent_events/);
  assert.match(sql, /CREATE TRIGGER communication_suppression_events_capture_endpoint_identity BEFORE INSERT ON app\.communication_suppression_events/);
  assert.match(sql, /REVOKE UPDATE \(kind, value, normalized_value\) ON app\.contact_points FROM r72_crm_command/);
  assert.match(sql, /UNIQUE \(workspace_id, source_system, source_event_id\)/);
  assert.match(sql, /commerce_fact_type = 'payment_collected'/);
  assert.match(sql, /\(milestone_semantic = 'sale'\) = \(source_kind = 'commerce'\)/);
  assert.match(sql, /total_score smallint NOT NULL CHECK \(total_score BETWEEN 0 AND 100\)/);
  assert.match(sql, /source_payload_sha256 bytea NOT NULL CHECK \(octet_length\(source_payload_sha256\) = 32\)/);

  const outboxPolicy = /CREATE POLICY outbox_events_conversion_webhook_insert(.*?);/.exec(sql)?.[1];
  assert.ok(outboxPolicy);
  assert.match(outboxPolicy, /FOR INSERT TO r72_webhook/);
  for (const eventType of [
    'conversion.enrollment.started',
    'conversion.milestone.achieved',
    'conversion.score.updated',
    'conversion.commerce.fact_recorded',
    'communication.consent.recorded',
    'communication.suppression.recorded',
  ]) {
    assert.match(outboxPolicy, new RegExp(`'${eventType.replaceAll('.', '\\.')}'`));
  }
  assert.match(outboxPolicy, /status = 'pending' AND attempt_count = 0 AND published_at IS NULL AND last_error IS NULL/);
  assert.match(sql, /GRANT INSERT ON app\.outbox_events TO r72_webhook/);
  assert.doesNotMatch(sql, /GRANT (?:SELECT|UPDATE|DELETE)[^;]*app\.outbox_events[^;]* TO [^;]*\br72_webhook\b/);
});

test('0015 exposes one immutable receipt-only capability for authenticated PP events', async () => {
  const sql = normalise(await readFile(migration15Url, 'utf8'));
  assert.match(sql, /'r72_external_event_definer', false/);
  assert.match(sql, /'r72_external_event_command', true/);
  assert.match(sql, /'CREATE ROLE %I %s NOINHERIT'/);
  assert.doesNotMatch(sql, /ALTER ROLE r72_external_event_definer/);
  assert.doesNotMatch(sql, /ALTER ROLE r72_external_event_command/);
  assert.match(sql, /CREATE TABLE app_private\.external_event_shadow_receipts \(/);
  assert.match(sql, /PRIMARY KEY \(workspace_id, source, event_id\)/);
  assert.match(sql, /payload_sha256 bytea NOT NULL CHECK \(octet_length\(payload_sha256\) = 32\)/);
  assert.match(sql, /disposition text NOT NULL DEFAULT 'shadow' CHECK \(disposition = 'shadow'\)/);
  assert.match(sql, /GRANT SELECT, INSERT ON app_private\.external_event_shadow_receipts TO r72_external_event_definer/);
  assert.doesNotMatch(sql, /GRANT (?:UPDATE|DELETE)[^;]*external_event_shadow_receipts/);
  assert.doesNotMatch(sql, /GRANT [^;]*external_event_shadow_receipts[^;]* TO [^;]*\br72_(?:web|webhook|worker|crm_command)\b/);

  const receiptFunction = /CREATE FUNCTION app_private\.record_external_event_shadow_receipt\((.*?)\$function\$;/.exec(sql)?.[1];
  assert.ok(receiptFunction);
  assert.match(receiptFunction, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(receiptFunction, /trusted_actor_kind IS DISTINCT FROM 'webhook'/);
  assert.match(receiptFunction, /p_workspace_id IS DISTINCT FROM trusted_workspace_id/);
  assert.match(receiptFunction, /ON CONFLICT \(workspace_id, source, event_id\) DO NOTHING/);
  assert.match(receiptFunction, /existing_payload_sha256 IS DISTINCT FROM p_payload_sha256/);
  assert.match(receiptFunction, /RETURN QUERY SELECT 'shadow'::text, true/);
  assert.doesNotMatch(receiptFunction, /INSERT INTO app\./);
  assert.doesNotMatch(receiptFunction, /outbox_events|conversion_enrollments|contacts|opportunities|tasks/);

  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.record_external_event_shadow_receipt\([^)]+\) TO r72_external_event_command/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.record_external_event_shadow_receipt\([^)]+\) TO [^;]*\br72_(?:web|webhook|worker|crm_command)\b/);
  assert.match(sql, /owner_role\.rolname = 'r72_external_event_definer'/);
  assert.match(sql, /procedure\.proconfig = ARRAY\['search_path=pg_catalog'\]::text\[\]/);
  assert.match(sql, /unexpectedly has table privilege/);
});

test('0007 removes ambient public-schema object creation from every application role', async () => {
  const sql = normalise(await readFile(migration7Url, 'utf8'));
  assert.match(sql, /REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
  for (const role of [
    'r72_owner', 'r72_security_definer', 'r72_web', 'r72_public',
    'r72_worker', 'r72_webhook', 'r72_readonly', 'r72_crm_command',
    'r72_identity_command', 'r72_provisioning_command',
  ]) {
    assert.match(sql, new RegExp(`(?:FROM|,) ${role}(?:,|;)`));
  }
  assert.doesNotMatch(sql, /REVOKE USAGE ON SCHEMA public/);
  assert.doesNotMatch(sql, /DROP (?:EXTENSION|SCHEMA)/);
});

test('0006 isolates native provisioning behind one function-only runtime role', async () => {
  const sql = normalise(await readFile(migration6Url, 'utf8'));
  assert.match(sql, /CREATE ROLE r72_provisioning_command LOGIN NOINHERIT/);
  assert.match(sql, /rolname = 'r72_provisioning_command' AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls/);
  assert.match(sql, /Unsafe role attributes: r72_provisioning_command/);
  assert.match(sql, /REVOKE r72_owner, r72_security_definer FROM r72_provisioning_command/);
  assert.match(sql, /Unsafe provisioning role membership/);
  assert.match(sql, /Unsafe provisioning role grant/);
  assert.match(sql, /Unsafe privileged role membership/);
  assert.match(sql, /Unsafe privileged role grant/);
  assert.match(sql, /parent\.rolname = 'r72_security_definer' AND member\.rolname NOT IN \('r72_owner', current_user\)/);
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA app FROM r72_provisioning_command/);
  assert.match(sql, /REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM r72_provisioning_command/);
  assert.match(sql, /REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM r72_provisioning_command/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.provision_customer_workspace\([^;]+\) TO r72_provisioning_command/);
  assert.doesNotMatch(sql, /GRANT (?:SELECT|INSERT|UPDATE|DELETE)[^;]* TO r72_provisioning_command/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.complete_native_account_setup\([^;]+\) TO r72_provisioning_command/);
});

test('0006 binds setup credentials to one workspace and keeps idempotency state private', async () => {
  const sql = normalise(await readFile(migration6Url, 'utf8'));
  assert.match(sql, /ALTER TABLE app\.identity_action_tokens ADD COLUMN workspace_id uuid/);
  assert.match(sql, /FOREIGN KEY \(workspace_id, user_id\) REFERENCES app\.workspace_memberships \(workspace_id, user_id\) ON DELETE CASCADE/);
  assert.match(sql, /CHECK \(purpose <> 'account_setup' OR workspace_id IS NOT NULL\)/);
  assert.match(sql, /CREATE INDEX identity_action_tokens_workspace_active_idx ON app\.identity_action_tokens \(workspace_id, user_id, purpose, expires_at\) WHERE consumed_at IS NULL AND revoked_at IS NULL/);
  assert.match(sql, /CREATE UNIQUE INDEX identity_action_tokens_one_active_setup_uq ON app\.identity_action_tokens \(user_id\) WHERE purpose = 'account_setup' AND consumed_at IS NULL AND revoked_at IS NULL/);
  assert.match(sql, /VALUES \('app', 'identity_action_tokens', 'workspace_id'\)/);

  const receipt = /CREATE TABLE app_private\.customer_provisioning_receipts \((.*?)\);/.exec(sql)?.[1];
  assert.ok(receipt);
  assert.match(receipt, /idempotency_key text PRIMARY KEY/);
  assert.match(receipt, /request_hash bytea NOT NULL CHECK \(octet_length\(request_hash\) = 32\)/);
  assert.match(receipt, /organization_id uuid NOT NULL UNIQUE REFERENCES app\.organizations/);
  assert.match(receipt, /workspace_id uuid NOT NULL UNIQUE REFERENCES app\.workspaces/);
  assert.match(receipt, /setup_token_id uuid NOT NULL UNIQUE/);
  assert.doesNotMatch(receipt, /REFERENCES app\.identity_action_tokens/);
  assert.doesNotMatch(receipt, /token_hash|raw_token|token_value/);
  assert.match(sql, /REVOKE ALL ON app_private\.customer_provisioning_receipts FROM PUBLIC/);
  assert.doesNotMatch(sql, /GRANT [^;]*app_private\.customer_provisioning_receipts[^;]* TO r72_(?:web|public|worker|webhook|readonly|crm_command|identity_command|provisioning_command)/);
});

test('0006 provisions the entire first workspace atomically and replays only a stable receipt', async () => {
  const sql = normalise(await readFile(migration6Url, 'utf8'));
  assert.match(sql, /CREATE FUNCTION app_private\.provision_customer_workspace\(/);
  assert.match(sql, /SECURITY DEFINER SET search_path = pg_catalog/);
  assert.match(sql, /pg_advisory_xact_lock\( pg_catalog\.hashtextextended\(normalized_idempotency_key, 7200006\) \)/);
  assert.match(sql, /customer provisioning idempotency key was reused with different input/);
  assert.match(sql, /customer provisioning idempotency key was reused with different input' USING ERRCODE = '22023'/);
  assert.match(sql, /RETURN QUERY SELECT existing_organization_id, existing_workspace_id, existing_owner_user_id, existing_setup_token_id, existing_setup_expires_at, false/);

  const stableHash = /stable_request_hash := public\.digest\((.*?)\);/.exec(sql)?.[1];
  assert.ok(stableHash);
  assert.match(stableHash, /normalized_organization_name/);
  assert.match(stableHash, /normalized_workspace_slug/);
  assert.match(stableHash, /normalized_owner_email/);
  assert.doesNotMatch(stableHash, /p_setup_token_hash/);

  assert.match(sql, /INSERT INTO app\.organizations \(name, slug, kind\)/);
  assert.match(sql, /INSERT INTO app\.users \(email, display_name\)/);
  assert.match(sql, /INSERT INTO app\.workspaces/);
  assert.match(sql, /FROM pg_catalog\.pg_timezone_names AS timezone WHERE timezone\.name = normalized_timezone/);
  assert.match(sql, /INSERT INTO app\.organization_memberships/);
  assert.match(sql, /INSERT INTO app\.workspace_memberships/);
  assert.match(sql, /INSERT INTO app\.identity_action_tokens/);
  assert.match(sql, /created_setup_expires_at timestamptz := statement_timestamp\(\) \+ interval '24 hours'/);
  assert.match(sql, /'account_setup', p_setup_token_hash, created_setup_expires_at/);
  assert.match(sql, /INSERT INTO app\.pipelines \(workspace_id, name, slug, is_default\) VALUES \(created_workspace_id, 'Sales', 'sales', true\)/);
  for (const stage of [
    /'New lead', 'new-lead', 1, 'open', false/,
    /'Qualified', 'qualified', 2, 'open', false/,
    /'Proposal', 'proposal', 3, 'open', false/,
    /'Won', 'won', 4, 'won', true/,
    /'Lost', 'lost', 5, 'lost', true/,
  ]) {
    assert.match(sql, stage);
  }
  assert.match(sql, /RETURN QUERY SELECT created_organization_id, created_workspace_id, created_owner_user_id, created_setup_token_id, created_setup_expires_at, true/);
  assert.doesNotMatch(sql, /p_setup_token(?!_(?:hash|id))/);
});

test('0006 consumes setup once, activates the owner, and issues the first opaque session atomically', async () => {
  const sql = normalise(await readFile(migration6Url, 'utf8'));
  assert.match(sql, /CREATE FUNCTION app_private\.complete_native_account_setup\(/);
  assert.match(sql, /p_password_hash !~ '\^scrypt\\\$v1\\\$16384,8,1\\\$\[A-Za-z0-9_-\]\{22\}\\\$\[A-Za-z0-9_-\]\{43\}\$'/);
  assert.match(sql, /action_token\.token_hash = p_setup_token_hash/);
  assert.match(sql, /action_token\.workspace_id INTO selected_action_token_id, selected_user_id, selected_user_email, selected_setup_workspace_id/);
  assert.match(sql, /action_token\.purpose = 'account_setup'/);
  assert.match(sql, /action_token\.consumed_at IS NULL/);
  assert.match(sql, /action_token\.revoked_at IS NULL/);
  assert.match(sql, /action_token\.expires_at > statement_timestamp\(\)/);
  assert.match(sql, /person\.status = 'pending' AND person\.password_hash IS NULL/);
  assert.match(sql, /membership\.status = 'active' AND membership\.role = 'owner'/);
  assert.match(sql, /organization_membership\.status = 'active' AND organization_membership\.role = 'owner'/);
  assert.match(sql, /FOR UPDATE OF action_token, person, membership, workspace, tenant_organization, organization_membership/);
  assert.doesNotMatch(sql, /RAISE EXCEPTION 'invalid (?:native account setup input|or expired native account setup token)'/);
  assert.match(sql, /SET password_hash = p_password_hash, email_verified_at = statement_timestamp\(\), status = 'active'/);
  assert.match(sql, /SET consumed_at = statement_timestamp\(\) WHERE action_token\.id = selected_action_token_id/);
  assert.match(sql, /SET revoked_at = statement_timestamp\(\) WHERE peer_token\.user_id = selected_user_id AND peer_token\.purpose = 'account_setup'/);
  assert.match(sql, /INSERT INTO app\.user_sessions/);
  assert.match(sql, /selected_user_id, selected_setup_workspace_id, selected_expires_at/);
  assert.match(sql, /statement_timestamp\(\) \+ interval '14 days'/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.complete_native_account_setup\([^;]+\) TO r72_identity_command/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.provision_customer_workspace\([^;]+\) TO r72_identity_command/);
});

test('0008 separates onboarding, setup delivery, reissue, and identity capabilities', async () => {
  const sql = normalise(await readFile(migration8Url, 'utf8'));
  for (const role of [
    'r72_onboarding_definer', 'r72_setup_delivery_definer',
    'r72_setup_delivery_command', 'r72_setup_reissue_command',
  ]) {
    assert.match(sql, new RegExp(`'${role}'`));
  }
  assert.match(sql, /\('r72_onboarding_definer', false\)/);
  assert.match(sql, /\('r72_setup_delivery_definer', false\)/);
  assert.match(sql, /\('r72_setup_delivery_command', true\)/);
  assert.match(sql, /\('r72_setup_reissue_command', true\)/);
  assert.match(sql, /'CREATE ROLE %I %s NOINHERIT'/);
  assert.match(sql, /rolcanlogin = expected_login AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls/);
  assert.match(sql, /Unsafe role attributes/);
  const allDeliveryRoles = 'r72_onboarding_definer, r72_setup_delivery_definer, r72_setup_delivery_command, r72_setup_reissue_command';
  assert.ok(sql.includes(`REVOKE ALL ON ALL TABLES IN SCHEMA app FROM ${allDeliveryRoles}`));
  assert.ok(sql.includes(`REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM ${allDeliveryRoles}`));
  assert.ok(sql.includes(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM ${allDeliveryRoles}`));
  assert.ok(sql.includes(`REVOKE CREATE ON SCHEMA public FROM ${allDeliveryRoles}`));
  assert.doesNotMatch(sql, /GRANT (?:SELECT|INSERT|UPDATE|DELETE)[^;]* TO r72_setup_(?:delivery|reissue)_command/);

  const createGrant = sql.indexOf('GRANT CREATE ON SCHEMA app_private TO r72_onboarding_definer');
  const ownershipTransfer = sql.indexOf('ALTER FUNCTION app_private.provision_customer_workspace');
  assert.ok(createGrant >= 0 && createGrant < ownershipTransfer, 'target definer can own the existing function');
  assert.match(sql, /ALTER FUNCTION app_private\.provision_customer_workspace\([^;]+\) OWNER TO r72_onboarding_definer/);
  assert.match(sql, /REVOKE INSERT ON app\.organizations,[^;]+ FROM r72_security_definer/);
  assert.match(sql, /REVOKE ALL ON app_private\.customer_provisioning_receipts FROM r72_security_definer/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.provision_customer_workspace\([^;]+\) FROM r72_provisioning_command/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.provision_customer_workspace_with_setup_delivery\([^;]+\) TO r72_provisioning_command/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.reissue_native_account_setup\([^;]+\) TO r72_setup_reissue_command/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION app_private\.reissue_native_account_setup\([^;]+\) TO r72_(?:provisioning|identity|setup_delivery)_command/);
});

test('0008 stores only authenticated ciphertext and hash-only setup credentials', async () => {
  const sql = normalise(await readFile(migration8Url, 'utf8'));
  const table = /CREATE TABLE app_private\.account_setup_deliveries \((.*?)\);/.exec(sql)?.[1];
  assert.ok(table);
  for (const field of [
    /recipient_email_hash bytea NOT NULL CHECK \(octet_length\(recipient_email_hash\) = 32\)/,
    /payload_version smallint NOT NULL CHECK \(payload_version = 1\)/,
    /encryption_key_id text NOT NULL/,
    /encryption_iv bytea/,
    /encrypted_payload bytea/,
    /authentication_tag bytea/,
    /lease_token_hash bytea/,
  ]) assert.match(table, field);
  assert.doesNotMatch(table, /raw|setup_token(?!_id)|recipient_email text|setup_url/);
  assert.match(table, /state IN \('pending', 'leased', 'retry'\) AND encryption_iv IS NOT NULL AND encrypted_payload IS NOT NULL AND authentication_tag IS NOT NULL/);
  assert.match(table, /state IN \('delivered', 'superseded', 'dead_letter'\) AND encryption_iv IS NULL AND encrypted_payload IS NULL AND authentication_tag IS NULL/);
  assert.match(table, /\(state = 'superseded'\) = \(superseded_at IS NOT NULL\)/);
  assert.match(sql, /pg_catalog\.convert_to\('r72\/setup-link\/v1', 'UTF8'\) \|\| pg_catalog\.decode\('00', 'hex'\) \|\| pg_catalog\.convert_to\(pg_catalog\.lower\(claimed\.id::text\), 'UTF8'\)/);
  assert.doesNotMatch(sql, /RETURNS TABLE \([^)]*token_hash/);
  assert.doesNotMatch(sql, /p_(?:raw_)?setup_token(?!_hash)/);
});

test('0008 makes provisioning plus encrypted delivery atomic and replay-stable', async () => {
  const sql = normalise(await readFile(migration8Url, 'utf8'));
  const body = /CREATE FUNCTION app_private\.provision_customer_workspace_with_setup_delivery\((.*?)\$function\$;/.exec(sql)?.[1];
  assert.ok(body);
  assert.match(body, /FROM app_private\.provision_customer_workspace\(/);
  assert.match(body, /IF selected_created_now THEN INSERT INTO app_private\.account_setup_deliveries/);
  assert.match(body, /ELSE SELECT delivery\.id, delivery\.generation/);
  assert.match(body, /provisioned customer has no durable setup delivery; use trusted reissue/);
  assert.match(body, /p_recipient_email_hash <> public\.digest/);
  assert.doesNotMatch(body, /UPDATE app_private\.account_setup_deliveries[^;]*encrypted_payload = p_encrypted_payload/);
  assert.match(sql, /CREATE TRIGGER identity_action_tokens_redact_setup_delivery AFTER UPDATE OF consumed_at, revoked_at ON app\.identity_action_tokens/);
  assert.match(sql, /TG_OP <> 'UPDATE' OR TG_TABLE_SCHEMA <> 'app' OR TG_TABLE_NAME <> 'identity_action_tokens'/);
  assert.match(sql, /delivery\.state IN \('pending', 'leased', 'retry'\) AND delivery\.superseded_at IS NULL/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.redact_terminal_account_setup_delivery\(\) FROM PUBLIC/);
});

test('0008 reissue is idempotent, email-bound, serialized, and appends a new generation', async () => {
  const sql = normalise(await readFile(migration8Url, 'utf8'));
  const body = /CREATE FUNCTION app_private\.reissue_native_account_setup\((.*?)\$function\$;/.exec(sql)?.[1];
  assert.ok(body);
  const receiptHash = /stable_request_hash := public\.digest\((.*?)\);/.exec(body)?.[1];
  assert.ok(receiptHash);
  for (const binding of ['p_workspace_id', 'p_user_id', 'normalized_operator_request', 'p_recipient_email_hash']) {
    assert.match(receiptHash, new RegExp(binding));
  }
  assert.match(body, /public\.digest\( pg_catalog\.convert_to\(pg_catalog\.lower\(person\.email::text\), 'UTF8'\), 'sha256' \) = p_recipient_email_hash/);
  assert.match(body, /setup reissue idempotency key was reused with different input/);
  const userLock = body.indexOf('FROM app.users AS person');
  const membershipLock = body.indexOf('FROM app.workspace_memberships AS workspace_membership', userLock);
  const workspaceLock = body.indexOf('FROM app.workspaces AS workspace', membershipLock);
  const organizationLock = body.indexOf('FROM app.organizations AS organization', workspaceLock);
  const organizationMembershipLock = body.indexOf('FROM app.organization_memberships AS organization_membership', organizationLock);
  const tokenLock = body.indexOf('PERFORM action_token.id');
  const claimDelete = body.indexOf('DELETE FROM app_private.account_setup_claims');
  const revoke = body.indexOf('UPDATE app.identity_action_tokens AS action_token SET revoked_at');
  assert.ok(userLock >= 0 && userLock < membershipLock
    && membershipLock < workspaceLock && workspaceLock < organizationLock
    && organizationLock < organizationMembershipLock
    && organizationMembershipLock < tokenLock
    && tokenLock < claimDelete && claimDelete < revoke);
  assert.match(body, /coalesce\(pg_catalog\.max\(delivery\.generation\), 0\) \+ 1/);
  assert.match(body, /INSERT INTO app_private\.account_setup_deliveries/);
  assert.match(body, /RETURN QUERY SELECT existing_action_token_id,[^;]+ false/);
});

test('0008 delivery claims are bounded, fenced, retryable, and erase terminal secrets', async () => {
  const sql = normalise(await readFile(migration8Url, 'utf8'));
  assert.match(sql, /CREATE FUNCTION app_private\.claim_account_setup_deliveries\(/);
  assert.match(sql, /p_batch_size NOT BETWEEN 1 AND 25/);
  assert.match(sql, /authentication_tag bytea, recipient_email_hash bytea, aad_context bytea/);
  assert.match(sql, /FOR UPDATE OF delivery SKIP LOCKED LIMIT 25/);
  assert.match(sql, /FOR UPDATE OF delivery SKIP LOCKED LIMIT p_batch_size/);
  assert.match(sql, /action_token\.consumed_at IS NULL AND action_token\.revoked_at IS NULL AND action_token\.expires_at > statement_timestamp\(\)/);
  assert.match(sql, /attempt_count = delivery\.attempt_count \+ 1/);
  assert.match(sql, /delivery\.attempt_count >= 8/);
  assert.match(sql, /state = 'dead_letter'/);
  assert.match(sql, /CREATE FUNCTION app_private\.renew_account_setup_delivery_lease\(/);
  assert.match(sql, /CREATE FUNCTION app_private\.acknowledge_account_setup_delivery\(/);
  assert.match(sql, /CREATE FUNCTION app_private\.fail_account_setup_delivery\(/);
  assert.match(sql, /delivery\.lease_token_hash = p_lease_token_hash AND delivery\.lease_expires_at > statement_timestamp\(\)/);
  assert.match(sql, /SET state = 'delivered', encryption_iv = NULL, encrypted_payload = NULL, authentication_tag = NULL/);
  assert.match(sql, /normalized_error_code !~ '\^\[a-z0-9\]\[a-z0-9\._:-\]\{0,99\}\$'/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.claim_account_setup_deliveries\([^;]+\) TO r72_setup_delivery_command/);
  assert.match(sql, /CREATE FUNCTION app_private\.required_account_setup_delivery_key_ids\(\)[^;]+JOIN app\.identity_action_tokens AS action_token[^;]+JOIN app\.users AS person/);
});

test('0008 reserves valid setup hashes before scrypt and requires a live source-bound fence', async () => {
  const sql = normalise(await readFile(migration8Url, 'utf8'));
  const reserve = /CREATE FUNCTION app_private\.reserve_native_account_setup\((.*?)\$function\$;/.exec(sql)?.[1];
  const complete = /CREATE FUNCTION app_private\.complete_native_account_setup\((.*?)\$function\$;/.exec(sql)?.[1];
  assert.ok(reserve);
  assert.ok(complete);
  assert.match(reserve, /p_setup_token_hash bytea, p_claim_hash bytea, p_source_hash bytea/);
  assert.match(reserve, /created_claim_expires_at timestamptz := statement_timestamp\(\) \+ interval '2 minutes'/);
  const cheapLookup = reserve.indexOf('WHERE action_token.token_hash = p_setup_token_hash');
  const passwordLock = reserve.indexOf('FROM app.users AS person');
  assert.ok(cheapLookup >= 0 && cheapLookup < passwordLock, 'invalid tokens stop at the indexed lookup');
  assert.match(reserve, /INSERT INTO app_private\.account_setup_claims/);
  assert.match(sql, /DROP FUNCTION app_private\.complete_native_account_setup\( bytea, text, bytea, bytea, bytea, bytea \)/);
  assert.match(complete, /p_setup_token_hash bytea, p_setup_claim_hash bytea, p_source_hash bytea, p_password_hash text/);
  assert.match(complete, /claim\.claim_hash = p_setup_claim_hash AND claim\.source_hash = p_source_hash AND claim\.expires_at > statement_timestamp\(\)/);
  const userLock = complete.indexOf('FROM app.users AS person');
  const membershipLock = complete.indexOf('FROM app.workspace_memberships AS membership', userLock);
  const workspaceLock = complete.indexOf('FROM app.workspaces AS workspace', membershipLock);
  const organizationLock = complete.indexOf('FROM app.organizations AS organization', workspaceLock);
  const organizationMembershipLock = complete.indexOf('FROM app.organization_memberships AS organization_membership', organizationLock);
  const tokenLock = complete.indexOf('SELECT action_token.id, action_token.workspace_id', organizationMembershipLock);
  const claimLock = complete.indexOf('FROM app_private.account_setup_claims AS claim');
  assert.ok(userLock >= 0 && userLock < membershipLock
    && membershipLock < workspaceLock && workspaceLock < organizationLock
    && organizationLock < organizationMembershipLock
    && organizationMembershipLock < tokenLock && tokenLock < claimLock);
  assert.match(complete, /DELETE FROM app_private\.account_setup_claims AS claim WHERE claim\.user_id = locked_user_id/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.reserve_native_account_setup\( bytea, bytea, bytea \) TO r72_identity_command/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.complete_native_account_setup\( bytea, bytea, bytea, text, bytea, bytea, bytea, bytea \) TO r72_identity_command/);
});

test('0157 changes only the Property Predator pins of 0155/0156, under one short lock, and every new function is a checked definer', async () => {
  const sql = normalise(await readFile(migration157Url, 'utf8'));
  assert.match(sql, /^SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s';/u);
  // No table dropped, truncated or rewritten; no row of 0155/0156 written; no app table written.
  assert.doesNotMatch(sql, /\bTRUNCATE\b|DROP TABLE|DROP FUNCTION|DROP POLICY|ALTER COLUMN|ADD COLUMN|SET DATA TYPE|VALIDATE CONSTRAINT|BEGIN;|COMMIT/u);
  // Outside the function bodies (what runs when the file is applied): no row of 0155/0156 and no app row is written.
  const applied = sql.replace(/\$f\$[\s\S]*?\$f\$/gu, '$f$ $f$');
  assert.doesNotMatch(applied, /(?:UPDATE|DELETE FROM|INSERT INTO) app_private\.email_(?:connections|connection_events|protection_events|sending_controls|send_events|protection_alerts|account_protection|account_events)\b/u);
  assert.doesNotMatch(applied, /UPDATE app\.|INSERT INTO app\.|DELETE FROM app\./u, 'no app table is written');
  // Exactly the six pins: one CHECK each dropped, one policy each reduced to the session-user rule, one guard each.
  const pinned = ['email_connections', 'email_connection_events', 'email_protection_events', 'email_sending_controls', 'email_send_events', 'email_protection_alerts'];
  assert.deepEqual([...sql.matchAll(/ALTER TABLE app_private\.([a-z_]+) DROP CONSTRAINT ([a-z_]+);/g)].map(m => [m[1], m[2]]), pinned.map(t => [t, `${t}_workspace_id_check`]));
  assert.deepEqual([...sql.matchAll(/ALTER POLICY ([a-z_]+) ON app_private\.([a-z_]+) USING\(session_user='r72_identity_command'\) WITH CHECK\(session_user='r72_identity_command'\);/g)].map(m => [m[1], m[2]]),
    pinned.map(t => [`${t}_definer`, t]));
  assert.deepEqual([...sql.matchAll(/CREATE TRIGGER ([a-z_]+) BEFORE INSERT OR UPDATE OF workspace_id ON app_private\.([a-z_]+) FOR EACH ROW EXECUTE FUNCTION app_private\.email_connect_insert_guard\(\);/g)].map(m => m[2]), pinned);
  const tables = ['app_private.email_connect_allowlist', 'app_private.email_connect_allowlist_events'];
  for (const altered of sql.matchAll(/ALTER TABLE ([a-z_.]+) (?!DROP CONSTRAINT [a-z_]+_workspace_id_check;)/g)) assert.ok(tables.includes(altered[1]!), `${altered[1]} is not one of 0157's own tables`);
  for (const table of tables) assert.match(sql, new RegExp(`ALTER TABLE ${table.replace('.', '\\.')} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table.replace('.', '\\.')} FORCE ROW LEVEL SECURITY; REVOKE ALL ON ${table.replace('.', '\\.')} FROM PUBLIC;`, 'u'), table);
  // One LOCK, after every function is created, on exactly the six pinned tables.
  const locks = [...sql.matchAll(/LOCK TABLE ([^;]+) IN ACCESS EXCLUSIVE MODE;/g)];
  assert.equal(locks.length, 1);
  assert.deepEqual(locks[0]![1]!.split(',').map(t => t.trim().replace('app_private.', '')).sort(), [...pinned].sort());
  assert.ok(sql.indexOf('LOCK TABLE') > sql.lastIndexOf('$f$;'), 'the lock is taken after every function is created');
  // Property Predator seeded under the name the code uses; the replaced functions keep their names and signatures.
  assert.match(sql, /INSERT INTO app_private\.email_connect_allowlist\(workspace_id,display_name,note\) VALUES\('d975ff66-336a-46c2-b36b-d7095a11af97','Property Predator',/u);
  assert.deepEqual([...sql.matchAll(/CREATE OR REPLACE FUNCTION (app_private\.[a-z_]+\([^)]*\))/g)].map(m => m[1]!.replace(/p_[a-z]+ /g, '')),
    ['app_private.email_connection_actor(bytea,uuid)', 'app_private.email_connection_owner(bytea,uuid)', 'app_private.email_send_reserve(uuid,text,text)',
      'app_private.email_protection_founder_act(bytea,uuid,text,bigint)']);
  // The new hold comes first in the reservation, under the business's lock.
  assert.match(sql, /PERFORM pg_advisory_xact_lock\(hashtextextended\('email-sending:'\|\|p_workspace::text,156\)\); IF NOT app_private\.email_connect_allowed\(p_workspace\) AND EXISTS\(SELECT 1 FROM app_private\.email_connections x WHERE x\.workspace_id=p_workspace\) THEN RETURN 'not_allowed'; END IF;/u);
  // Every definer function: search_path=pg_catalog and the identity-command check (the trigger guard excepted: it runs for every role).
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.equal((sql.match(/IF session_user<>'r72_identity_command' THEN RAISE EXCEPTION 'Email connection boundary required'/g) ?? []).length, definers - 1);
  assert.match(sql, /CREATE ROLE r72_email_allowlist_definer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;/u);
  assert.match(sql, /REVOKE CREATE ON SCHEMA app_private FROM r72_email_connection_definer;/u);
  assert.match(sql, /REVOKE CREATE ON SCHEMA app_private FROM r72_email_allowlist_definer;/u);
  // Append-only events; the list's own updates limited to named columns.
  assert.match(sql, /GRANT SELECT,INSERT ON app_private\.email_connect_allowlist_events TO r72_email_allowlist_definer;/u);
  assert.doesNotMatch(sql, /GRANT [^;]*(?:UPDATE|DELETE)[^;]* ON app_private\.email_connect_allowlist_events/u);
  assert.doesNotMatch(sql, /GRANT [^;]* ON app_private\.email_connect_allowlist(?:_events)? TO r72_email_connection_definer/u, 'the 0155 definer gains no table grant');
});

test('0160 named staff: additive, definer-only, test transport only, and opt-outs checked inside the queue', async () => {
  const raw = (await readFile(migration160Url, 'utf8')).replace(/\r\n?/g, '\n');
  const sql = normalise(raw);
  assert.equal(createHash('sha256').update(raw, 'utf8').digest('hex'), GROUP_HQ_STAFF_CHECKSUM);
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE|DELETE FROM|ALTER TABLE app\.)/i, 'nothing existing is dropped, deleted or altered');
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 11);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.match(sql, /transport text NOT NULL DEFAULT 'test' CHECK \(transport IN \('test'\)\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION app_private\.ghq_staff_actor\(text,uuid\)/);
  // The membership written here is only ever 'sales', in the caller's current workspace, and never by a non-manager.
  assert.match(sql, /WITH CHECK \(role='sales' AND status='active' AND workspace_id=app_private\.current_workspace_id\(\)\)/);
  assert.ok((sql.match(/can_manage_workspace\(v_caller, v_ws\)/g) ?? []).length >= 3);
  // No password can be written for a user made here.
  assert.match(sql, /GRANT INSERT \(id, email, display_name, status\) ON app\.users TO r72_ghq_staff_definer/);
  assert.doesNotMatch(sql, /password_hash\)? ON app\.users/);
  // The opt-out check runs inside the queue function, after a reply's sender and point are fixed.
  const queue = sql.slice(sql.indexOf('CREATE FUNCTION app_private.ghq_message_queue'), sql.indexOf('CREATE FUNCTION app_private.ghq_message_settle_test'));
  assert.ok(queue.indexOf("ghq:sender_mismatch") < queue.indexOf('ghq_point_blocked(p_point_id, v_sender.channel)'));
  assert.ok(queue.indexOf('ghq_point_blocked(p_point_id, v_sender.channel)') < queue.indexOf('INSERT INTO app.activities'));
});

test('0161 staff email: widens only 0160 checks, definer-only, re-checks before every hand-over, and only the lease holder settles', async () => {
  const raw = (await readFile(migration161Url, 'utf8')).replace(/\r\n?/g, '\n');
  const sql = normalise(raw);
  assert.equal(createHash('sha256').update(raw, 'utf8').digest('hex'), GROUP_HQ_STAFF_EMAIL_CHECKSUM);
  assert.doesNotMatch(sql, /\b(DROP TABLE|DROP FUNCTION|DROP POLICY|TRUNCATE|DELETE FROM|ALTER TABLE app\.|CREATE OR REPLACE)/i,
    'no table, function or policy is dropped or replaced; no row is deleted; no app table is altered');
  // The only constraints dropped are 0160's status and settled CHECKs and its test-only transport CHECK, each re-added wider.
  assert.deepEqual([...sql.matchAll(/DROP CONSTRAINT (\w+)/g)].map(m => m[1]).sort(),
    ['ghq_crm_messages_check4', 'ghq_crm_messages_status_check', 'ghq_crm_senders_transport_check']);
  assert.match(sql, /CHECK \(transport IN \('test','postmark_connection'\)\)/);
  assert.match(sql, /CHECK \(transport='test' OR \(channel='email' AND transport_since IS NOT NULL\)\)/);
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 6);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.match(sql, /SET LOCAL ROLE r72_ghq_staff_definer; CREATE FUNCTION app_private\.ghq_sender_bind/, 'functions owned by the 0160 definer role');
  // Binding a sender is a manager action.
  const bind = sql.slice(sql.indexOf('CREATE FUNCTION app_private.ghq_sender_bind'), sql.indexOf('CREATE FUNCTION app_private.ghq_email_dispatch_claim'));
  assert.match(bind, /can_manage_workspace\(v_caller, v_ws\)/);
  // Every re-check runs inside the claim, before the lease is taken.
  const claim = sql.slice(sql.indexOf('CREATE FUNCTION app_private.ghq_email_dispatch_claim'), sql.indexOf('CREATE FUNCTION app_private.ghq_email_dispatch_settle'));
  for (const check of ["'workspace_inactive'", "'sender_unavailable'", "'sender_changed'", "can_write_workspace(v_m.queued_by_user_id, v_ws)",
    "'gave_up'", "'expired'", "ghq_point_blocked(v_m.contact_point_id, 'email')"]) {
    assert.ok(claim.includes(check), check);
    assert.ok(claim.indexOf(check) < claim.indexOf("SET status='dispatching'"), `${check} before the lease`);
  }
  assert.match(claim, /FOR UPDATE/);
  // A lease that ran out is reconciled, never sent blind.
  assert.match(claim, /v_reconcile := v_m.status='dispatching'/);
  // Only the lease holder settles.
  const settle = sql.slice(sql.indexOf('CREATE FUNCTION app_private.ghq_email_dispatch_settle'), sql.indexOf('CREATE FUNCTION app_private.ghq_email_delivery_record'));
  assert.match(settle, /v_m.lease_token IS DISTINCT FROM p_lease THEN RETURN 'stale'/);
  // Writes are for the CRM command identity only; the timeline read is for the web identity too.
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.ghq_message_deliveries\(uuid\) TO r72_web, r72_crm_command;/);
  assert.doesNotMatch(sql, /ghq_email_dispatch_claim\(uuid,integer\)[^;]*TO r72_web/);
  assert.doesNotMatch(sql, /GRANT [^;]*(DELETE|TRUNCATE)[^;]* TO r72_ghq_staff_definer/);
});

test('0162 staff email confirm: a message the provider may have is never sent again; only a verified bounce of this workspace suppresses', async () => {
  const raw = (await readFile(migration162Url, 'utf8')).replace(/\r\n?/g, '\n');
  const sql = normalise(raw);
  assert.equal(createHash('sha256').update(raw, 'utf8').digest('hex'), GROUP_HQ_STAFF_EMAIL_CONFIRM_CHECKSUM);
  assert.doesNotMatch(sql, /\b(DROP TABLE|DROP FUNCTION|DROP POLICY|TRUNCATE|DELETE FROM|ALTER TABLE app\.|ALTER POLICY)/i,
    'nothing is dropped or deleted; no app table or existing policy is altered');
  // Only two CHECKs are dropped, each re-added wider (a status and three history kinds).
  assert.deepEqual([...sql.matchAll(/DROP CONSTRAINT (\w+)/g)].map(m => m[1]).sort(), ['ghq_crm_message_events_kind_check', 'ghq_crm_messages_status_check']);
  assert.match(sql, /CHECK \(status IN \('queued','dispatching','unconfirmed','provider_accepted','delivered','test_delivered','failed','received'\)\)/);
  // Replaced functions keep their signatures (and so their grants); every definer pins its search path.
  assert.deepEqual([...sql.matchAll(/CREATE OR REPLACE FUNCTION app_private\.(\w+)\(/g)].map(m => m[1]).sort(),
    ['ghq_email_dispatch_claim', 'ghq_email_dispatch_settle', 'ghq_email_due', 'ghq_point_blocked']);
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 6);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.match(sql, /SET LOCAL ROLE r72_ghq_staff_definer; CREATE OR REPLACE FUNCTION app_private\.ghq_point_blocked/, 'owned by the 0160 definer role');
  const between = (from: string, to: string) => sql.slice(sql.indexOf(from), sql.indexOf(to));
  // The claim: whatever may be at the provider is 'confirm' (look up only); every re-check stays before a 'send' lease.
  const claim = between('CREATE OR REPLACE FUNCTION app_private.ghq_email_dispatch_claim', 'CREATE FUNCTION app_private.ghq_email_dispatch_handover');
  assert.match(claim, /IF v_m\.status='unconfirmed' OR v_m\.unconfirmed_since IS NOT NULL OR v_m\.handover_attempt IS NOT NULL THEN/);
  const confirm = claim.slice(claim.indexOf("IF v_m.status='unconfirmed' OR"), claim.indexOf("outcome := 'confirm'"));
  assert.doesNotMatch(confirm, /attempts=|to_address|mail_body/, 'a lookup is not an attempt and carries nothing to send');
  const sendLease = claim.lastIndexOf("SET status='dispatching'");
  for (const check of ["'workspace_inactive'", "'sender_unavailable'", "'sender_changed'", 'can_write_workspace(v_m.queued_by_user_id, v_ws)',
    "'gave_up'", "'expired'", "ghq_point_blocked(v_m.contact_point_id, 'email')"]) {
    assert.ok(claim.indexOf(check) > claim.indexOf("outcome := 'confirm'") && claim.indexOf(check) < sendLease, `${check} before the send lease`);
  }
  assert.doesNotMatch(claim, /'reconcile'|'reconcile_only'/, '0161 reconcile-then-send is no longer answered');
  // The handover needs the live lease of a send claim.
  const handover = between('CREATE FUNCTION app_private.ghq_email_dispatch_handover', 'CREATE OR REPLACE FUNCTION app_private.ghq_email_dispatch_settle');
  assert.match(handover, /v_m\.lease_token IS DISTINCT FROM p_lease OR v_m\.lease_expires_at <= v_now OR v_m\.unconfirmed_since IS NOT NULL/);
  // The settle: only the lease holder; an unconfirmed message can only be found or looked for again; unknown is unconfirmed.
  const settle = between('CREATE OR REPLACE FUNCTION app_private.ghq_email_dispatch_settle', 'CREATE OR REPLACE FUNCTION app_private.ghq_email_due');
  assert.match(settle, /v_m\.lease_token IS DISTINCT FROM p_lease THEN RETURN 'stale'/);
  assert.match(settle, /IF v_m\.unconfirmed_since IS NOT NULL AND p_result NOT IN \('reconciled','not_found'\) THEN RAISE/);
  assert.match(settle, /SET status='unconfirmed', unconfirmed_since=v_now, hold_reason='confirming'/);
  assert.match(settle, /v_review := v_age >= interval '24 hours'/);
  assert.match(settle, /hold_reason=CASE WHEN v_review THEN 'needs_review' ELSE 'confirming' END/);
  // The bounce: worker context only, the current workspace's own message, provider id and recipient; then a suppression
  // the policy limits to this workspace, email, purpose-free, this source and three reasons.
  const bounce = between('CREATE FUNCTION app_private.ghq_email_bounce_record', 'REVOKE CREATE ON SCHEMA');
  assert.match(bounce, /IF v_ws IS NULL OR v_caller IS NOT NULL THEN RAISE EXCEPTION 'ghq:forbidden'/);
  assert.match(bounce, /WHERE m\.workspace_id=v_ws AND m\.id=p_message_id/);
  assert.match(bounce, /v_m\.provider_message_id<>p_provider_message_id\) THEN RETURN 'mismatch'/);
  assert.match(bounce, /lower\(btrim\(v_value\)\) <> lower\(btrim\(p_email\)\) THEN RETURN 'mismatch'/);
  assert.match(bounce, /WHERE p\.workspace_id=v_ws AND p\.kind='email'/);
  assert.match(sql, /CREATE POLICY ghq_staff_bounce_suppression ON app\.communication_suppression_events FOR INSERT TO r72_ghq_staff_definer WITH CHECK \(workspace_id=app_private\.current_workspace_id\(\) AND channel='email' AND state='suppressed' AND purpose IS NULL AND source='ghq\.postmark\.bounce' AND actor_kind='webhook' AND actor_user_id IS NULL AND reason IN \('hard_bounce','spam_complaint','recipient_unsubscribe'\)\);/);
  // New functions: the CRM command identity only.
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.ghq_email_dispatch_handover\(uuid,uuid\), app_private\.ghq_email_bounce_record\(uuid,text,text,text,text,timestamptz,text\) TO r72_crm_command;/);
  assert.doesNotMatch(sql, /TO r72_web/);
  assert.doesNotMatch(sql, /GRANT [^;]*(DELETE|TRUNCATE|UPDATE)[^;]* ON app\./, 'no update or delete on any app table');
});

test('0163 staff email review: the owner closes a held email as unconfirmed beside it; the message is never changed', async () => {
  const raw = (await readFile(migration163Url, 'utf8')).replace(/\r\n?/g, '\n');
  const sql = normalise(raw);
  assert.equal(createHash('sha256').update(raw, 'utf8').digest('hex'), GROUP_HQ_STAFF_EMAIL_REVIEW_CHECKSUM);
  assert.doesNotMatch(sql, /\b(DROP TABLE|DROP FUNCTION|DROP POLICY|TRUNCATE|DELETE FROM|ALTER TABLE app\.|ALTER POLICY|CREATE OR REPLACE FUNCTION)/i,
    'nothing is dropped, deleted or replaced; no app table or existing policy is altered');
  // One CHECK is dropped and re-added wider: the 0162 history kinds plus 'review_closed'.
  assert.deepEqual([...sql.matchAll(/DROP CONSTRAINT (\w+)/g)].map(m => m[1]), ['ghq_crm_message_events_kind_check']);
  assert.match(sql, /CHECK \(kind IN \('claimed','held','provider_accepted','reconciled', 'retry_scheduled','outcome_unknown','failed','delivered','bounced','looked_up','review_needed','complained','review_closed'\)\)/);
  // The message table is never written: no UPDATE of it anywhere, and no new column grant on it.
  assert.doesNotMatch(sql, /UPDATE app_private\.ghq_crm_messages/);
  assert.doesNotMatch(sql, /ON app_private\.ghq_crm_messages TO/);
  // A review: one per message, outcome 'unconfirmed' only, written once (select and insert, never update or delete).
  assert.match(sql, /outcome text NOT NULL CHECK \(outcome IN \('unconfirmed'\)\)/);
  assert.match(sql, /UNIQUE \(workspace_id, message_id\), UNIQUE \(workspace_id, command_key\)/);
  assert.match(sql, /GRANT SELECT, INSERT ON app_private\.ghq_crm_message_reviews TO r72_ghq_staff_definer;/);
  assert.match(sql, /ALTER TABLE app_private\.ghq_crm_message_reviews FORCE ROW LEVEL SECURITY;/);
  // Three new definer functions, each pinning its search path and owned by the 0160 definer role.
  assert.deepEqual([...sql.matchAll(/CREATE FUNCTION app_private\.(\w+)\(/g)].map(m => m[1]).sort(),
    ['ghq_email_review_close', 'ghq_email_reviews', 'ghq_message_reviews']);
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 3);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.match(sql, /SET LOCAL ROLE r72_ghq_staff_definer; CREATE FUNCTION app_private\.ghq_email_review_close\(/, 'owned by the 0160 definer role');
  const between = (from: string, to: string) => sql.slice(sql.indexOf(from), sql.indexOf(to));
  // Close and list: a manager of the current workspace only; close: a held message of this workspace, once.
  const close = between('CREATE FUNCTION app_private.ghq_email_review_close', 'CREATE FUNCTION app_private.ghq_email_reviews');
  const list = between('CREATE FUNCTION app_private.ghq_email_reviews', 'CREATE FUNCTION app_private.ghq_message_reviews');
  for (const body of [close, list]) assert.match(body, /IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private\.can_manage_workspace\(v_caller, v_ws\) THEN RAISE EXCEPTION 'ghq:forbidden'/);
  assert.match(close, /p_outcome IS DISTINCT FROM 'unconfirmed'/);
  assert.match(close, /WHERE m\.workspace_id=v_ws AND m\.id=p_message_id AND m\.direction='outbound' AND m\.channel='email' FOR UPDATE/);
  assert.match(close, /RAISE EXCEPTION 'ghq:review_closed'/);
  assert.match(close, /IF v_m\.status NOT IN \('unconfirmed','dispatching'\) OR v_m\.unconfirmed_since IS NULL OR v_m\.hold_reason IS DISTINCT FROM 'needs_review' THEN RAISE EXCEPTION 'ghq:review_not_open'/);
  assert.match(close, /v_existing\.payload_hash<>p_payload_hash OR v_existing\.closed_by_user_id<>v_caller THEN RAISE EXCEPTION 'ghq:request_conflict'/);
  assert.match(close, /'crm\.message\.review_closed', 'email', 'user', v_caller/, 'the timeline activity is written under the owner');
  // Grants: close and list for the CRM command identity; the per-contact read also for the web role (lead timeline).
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.ghq_email_review_close\(text,bytea,uuid,text,text,text,text\), app_private\.ghq_email_reviews\(text,integer\) TO r72_crm_command;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.ghq_message_reviews\(uuid\) TO r72_web, r72_crm_command;/);
  assert.doesNotMatch(sql, /GRANT [^;]*(DELETE|TRUNCATE|UPDATE)[^;]* ON app/, 'no update or delete grant anywhere');
});

test('0164 staff email replies: a reply reaches a lead only by a reference to the brand\'s own staff email; the rest is kept for review', async () => {
  const raw = (await readFile(migration164Url, 'utf8')).replace(/\r\n?/g, '\n');
  const sql = normalise(raw);
  assert.equal(createHash('sha256').update(raw, 'utf8').digest('hex'), GROUP_HQ_STAFF_EMAIL_REPLIES_CHECKSUM);
  assert.doesNotMatch(sql, /\b(DROP TABLE|DROP FUNCTION|DROP POLICY|DROP CONSTRAINT|TRUNCATE|DELETE FROM|ALTER TABLE app\.|ALTER POLICY|CREATE OR REPLACE FUNCTION)/i,
    'nothing is dropped, deleted or replaced; no existing table, constraint or policy is altered');
  assert.doesNotMatch(sql, /ALTER TABLE app_private\.ghq_crm_(messages|senders|message_events|message_reviews)/, 'no 0160-0163 table changes');
  // Existing staff messages are never changed: an inbound reply is a new row, and no message is updated.
  assert.doesNotMatch(sql, /UPDATE app_private\.ghq_crm_messages/);
  assert.doesNotMatch(sql, /ON app_private\.ghq_crm_messages TO/);
  // The reply record: once per provider message and per Message-ID header, written once (select and insert only).
  assert.match(sql, /UNIQUE \(workspace_id, provider_inbound_id\)/);
  assert.match(sql, /CREATE UNIQUE INDEX ghq_crm_inbound_emails_rfc ON app_private\.ghq_crm_inbound_emails\(workspace_id, rfc_message_id\) WHERE rfc_message_id IS NOT NULL;/);
  assert.match(sql, /outcome text NOT NULL CHECK \(outcome IN \('matched','unmatched'\)\)/);
  assert.match(sql, /CHECK \(\(outcome='matched'\) = \(message_id IS NOT NULL\)\)/);
  assert.match(sql, /GRANT SELECT, INSERT ON app_private\.ghq_crm_inbound_emails TO r72_ghq_staff_definer;/);
  assert.match(sql, /ALTER TABLE app_private\.ghq_crm_inbound_emails FORCE ROW LEVEL SECURITY;/);
  assert.match(sql, /CREATE POLICY ghq_crm_inbound_emails_definer ON app_private\.ghq_crm_inbound_emails TO r72_ghq_staff_definer USING \(workspace_id=app_private\.current_workspace_id\(\)\)/);
  assert.deepEqual([...sql.matchAll(/CREATE FUNCTION app_private\.(\w+)\(/g)].map(m => m[1]).sort(), ['ghq_email_inbound', 'ghq_email_inbound_record']);
  const definers = (sql.match(/SECURITY DEFINER/g) ?? []).length;
  assert.equal(definers, 2);
  assert.equal((sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g) ?? []).length, definers);
  assert.match(sql, /SET LOCAL ROLE r72_ghq_staff_definer; CREATE FUNCTION app_private\.ghq_email_inbound_record\(/, 'owned by the 0160 definer role');
  const between = (from: string, to: string) => sql.slice(sql.indexOf(from), sql.indexOf(to));
  const record = between('CREATE FUNCTION app_private.ghq_email_inbound_record', 'CREATE FUNCTION app_private.ghq_email_inbound(');
  const list = sql.slice(sql.indexOf('CREATE FUNCTION app_private.ghq_email_inbound('));
  // Record: the webhook's worker context of the authenticated connection's workspace only; never a person.
  assert.match(record, /IF v_ws IS NULL OR v_caller IS NOT NULL THEN RAISE EXCEPTION 'ghq:forbidden'/);
  // A retry (same provider message, or same Message-ID header) writes nothing and answers what the first one did.
  assert.match(record, /e\.workspace_id=v_ws AND \(e\.provider_inbound_id=p_provider_inbound_id OR \(v_rfc IS NOT NULL AND e\.rfc_message_id=v_rfc\)\)/);
  // Matching: only this workspace's own handed-over staff email named by its ghq Message-ID on the sender's own domain;
  // addressed to that sender; from the very address it went to; contact still there. Never by address or subject alone.
  assert.match(record, /\^ghq-\(\[0-9a-f\]\{8\}-/);
  assert.match(record, /o\.workspace_id=v_ws AND o\.id=n\.id AND o\.direction='outbound' AND o\.channel='email'/);
  assert.match(record, /split_part\(lower\(s\.address\),'@',2\)=n\.domain/);
  assert.match(record, /IF NOT \(lower\(btrim\(v_sender\.address\)\) = ANY \(v_recipients\)\) THEN v_reason := 'recipient_mismatch'/);
  assert.match(record, /ELSIF v_point_value IS DISTINCT FROM v_from THEN v_reason := 'sender_mismatch'/);
  assert.match(record, /ELSIF v_contacts > 1 THEN v_reason := 'ambiguous'/);
  assert.match(record, /'crm\.message\.received', 'email', 'webhook', NULL/, 'written by the webhook actor, never a person');
  // List: a manager of the current workspace only.
  assert.match(list, /IF v_ws IS NULL OR v_caller IS NULL OR NOT app_private\.can_manage_workspace\(v_caller, v_ws\) THEN RAISE EXCEPTION 'ghq:forbidden'/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app_private\.ghq_email_inbound_record\(text,bytea,text,text,text,text\[\],text,text,integer,text\[\],timestamptz\), app_private\.ghq_email_inbound\(text,integer\) TO r72_crm_command;/);
  assert.doesNotMatch(sql, /TO r72_web/, 'replies are not readable by the web role');
  assert.doesNotMatch(sql, /GRANT [^;]*(DELETE|TRUNCATE|UPDATE)[^;]* ON app/, 'no update or delete grant anywhere');
});
