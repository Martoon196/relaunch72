import { randomUUID } from 'node:crypto';
import { PgSeoLimitsService } from './seo-blog-limits-service.js';
import { databaseEligibility, EmailConnectAllowlistService, EmailConnectionBounceSources, EmailConnectionService, EmailConnectionVault, emailConnectWebhookOrigin,
  loadEmailConnectConfig, PgEmailConnectAllowlist, PgEmailConnectionStore, emailConnectionLockPoolSize, type DatabaseEligibility } from '../email-connections/index.js';
import { bannerFromConfig, EmailProtectionAbsentError, EmailProtectionService, holdBanner, OwnerSendingService, PgEmailProtectionStore, sendingDecision } from '../email-protection/index.js';
import { PP_DELIVERY_UNCHECKED, type PortalFlowDelivery } from './followup-flow-service.js';
import { createPortalSeoBlogService, type PortalSeoBlogService } from './seo-blog-service.js';
import { createSeoBlogZernioWebhookBrands, type SeoBlogZernioWebhookBrands } from './seo-blog-social-pg.js';
import { SeoBlogCredentialVault } from '../seo-blog/vault.js';
import { PgSeoBlogReleasedMediaReader } from '../seo-blog/media-store.js';
import { createHash } from 'node:crypto';
import { createPortalFollowupFlowService, type PortalFollowupFlowService } from './followup-flow-service.js';
import { ppMarketingConfig, type PpMarketingConfig, type PpMarketingStatus } from '../pp-followup/config.js';
import { PgPpFollowupQueue, PgPpFollowupRepository, PP_FOLLOWUP_WORKSPACE_ID } from '../pp-followup/repository.js';
import { InvestorService } from './investor-service.js';
import { InvestorMailService } from './investor-mail-service.js';
import { InvestorMailVault } from '../investor-mail/vault.js';
import type { MailOAuthConfig } from '../investor-mail/oauth.js';

function investorMailVault(env:NodeJS.ProcessEnv):InvestorMailVault|undefined {
  const value=env.INVESTOR_MAIL_ENCRYPTION_KEY?.trim();if(!value)return undefined;
  const key=Buffer.from(value,'base64');if(key.length!==32||key.toString('base64')!==value)throw new Error('INVESTOR_MAIL_ENCRYPTION_KEY must encode 32 bytes');
  return new InvestorMailVault(key);
}
function investorOAuthConfig(env:NodeJS.ProcessEnv):MailOAuthConfig|undefined {
  const base=env.PORTAL_BASE_URL?.trim();if(!base)return undefined;
  const app=(prefix:string)=>env[prefix+'_CLIENT_ID']&&env[prefix+'_CLIENT_SECRET']?{clientId:env[prefix+'_CLIENT_ID']!,clientSecret:env[prefix+'_CLIENT_SECRET']!}:undefined;
  return {redirectUri:new URL('/portal/investors/mail/callback',base).toString(),google:app('INVESTOR_GOOGLE'),microsoft:app('INVESTOR_MICROSOFT')};
}
import type { Pool } from 'pg';
import { createDatabasePool } from '../db/pool.js';
import { loadDatabaseConfig, type DatabaseConfig } from '../db/config.js';
import { assertRuntimeSchemaCurrent } from '../db/runtime-readiness.js';
import { assertExpectedDatabaseInstallation } from '../db/installation-identity.js';
import { requestDatabaseContext } from '../db/rls.js';
import { createGroupHqCrmReadMount, loadGroupHqCrmConfig } from '../integrations/group-hq-crm/read.js';
import { createGroupHqInboxCrmMount, createInboxCrmRunner, loadInboxCrmConfig, type InboxCrmConfig } from '../integrations/group-hq-crm/inbox.js';
import { RecordingTestTransport, type StaffMessageTransport } from '../integrations/group-hq-crm/staff.js';
import { PostmarkStaffEmailProvider, STAFF_EMAIL_STREAM, StaffEmailTransport, StubStaffEmailProvider, staffEmailBrands, staffEmailMode } from '../integrations/group-hq-crm/staff-email.js';
import { composeLeadRelayCrmFeed, type LeadRelayCrmFeed } from '../integrations/leadrelay/crm-feed.js';
import { createGroupHqWebinarsReadMount } from '../integrations/group-hq-crm/webinars.js';
import { GroupHqHandoff, loadGroupHqSsoConfig } from './group-hq-sso.js';
import { MHP_AUTH_ORIGIN } from '../mhp/auth-service.js';
import { loadOperatorConfig, type OperatorConfig } from '../operator/config.js';
import { OperatorSessions } from '../operator/sessions.js';
import { createOperatorTools } from '../operator/tools.js';
import type { McpToolHost } from '../operator/mcp.js';
import { PgOperatorOAuthStore, type OperatorOAuthStore } from '../operator/oauth-store.js';
import {
  createPgInboxReadService,
  type InboxConversationQuery,
} from '../inbox-pg/index.js';
import { PgPortalAuthService } from './auth-pg-service.js';
import { buildMhpRuntime, type MhpRuntime } from '../mhp/runtime.js';
import {
  createPgPortalCrmPrincipalResolver,
  createPgPortalCrmService,
  type PgPortalCrmService,
} from './crm-pg-service.js';
import type { PortalCrmRequestIdentity } from './crm-service.js';
import {
  createPgPortalCompanyContentService,
  PgPortalCompanyContentWorkspaceAccessReader,
  type PgPortalCompanyContentService,
} from './company-content-pg-service.js';
import {
  createPgPortalJourneyManagerService,
  type PgPortalJourneyManagerService,
} from './journey-manager-service.js';
import type { PortalInboxReadBoundary } from './router.js';
import {
  createPgPortalConversionInboxCommandService,
  type PgPortalConversionInboxCommandService,
} from './conversion-inbox-pg-service.js';
import { createPgConversionInboxThreadReadService } from './conversion-inbox-thread-pg-service.js';
import {
  createPgPortalConversionInboxOperationsService,
  type PgPortalConversionInboxOperationsService,
} from './conversion-inbox-operations-pg-service.js';
import {
  createPgPortalLiveChannelTruthService,
  type PgPortalLiveChannelTruthService,
} from './live-channel-truth-pg-service.js';
import {
  createPgPortalLiveChannelPauseService,
  type PgPortalLiveChannelPauseService,
} from './live-channel-pause-pg-service.js';
import {
  createPgPortalContactPermissionService,
  type PgPortalContactPermissionService,
} from './contact-permission-pg-service.js';
import {
  createPgPortalFounderEmailPilotService,
  type PgPortalFounderEmailPilotService,
} from './founder-email-pilot-pg-service.js';
import {
  createPgPortalPermissionUseReceiptService,
  type PgPortalPermissionUseReceiptService,
} from './permission-use-receipt-pg-service.js';
import { createPgCustomerEmailLiveCommandService } from '../customer-email-live-pg/command-service.js';
import { assertCustomerEmailCommandBoundaryReady } from '../customer-email-live-pg/readiness.js';
import type { CustomerEmailLiveCommandService } from '../customer-email-live-pg/types.js';
import {
  createPgPortalOwnedSocialBindingService,
  type PgPortalOwnedSocialBindingService,
} from './owned-social-binding-pg-service.js';
import {
  createPgPortalSmsBindingService,
  type PgPortalSmsBindingService,
} from './sms-binding-pg-service.js';
import { createPgTwilioSmsLiveCommandService } from '../sms-live-pg/command-service.js';
import { assertSmsCommandBoundaryReady } from '../sms-live-pg/readiness.js';
import { createPgOwnedPublicSocialLiveCommandService } from '../owned-public-social-pg/command-service.js';
import { assertOwnedPublicSocialCommandBoundaryReady } from '../owned-public-social-pg/readiness.js';
import {
  createPgPortalCampaignMachineService,
  type PgPortalCampaignMachineService,
} from './campaign-machine-pg-service.js';
import {
  createPgPortalOperatorActionCentreService,
  type PgPortalOperatorActionCentreService,
} from './operator-action-centre-pg-service.js';
import {
  createPgPortalCompanyAssetsService,
  type PgPortalCompanyAssetsService,
} from './company-assets-pg-service.js';
import { PgPortalAbuseGuard } from './abuse-pg-service.js';
import {
  createPgPortalPublicSocialService,
  type PgPortalPublicSocialService,
} from './public-social-pg-service.js';
import {
  assertZernioSocialCommandBoundaryReady,
  createPgPortalZernioSocialConnectionService,
  type PgPortalZernioSocialConnectionService,
} from './zernio-social-connection-pg-service.js';
import {
  createZernioLiveConnectionClient,
  createZernioMessagingClient,
} from '../public-social-outbound/index.js';
import {
  LivePortalZernioMessagingService,
  type PortalZernioMessagingService,
} from './zernio-messaging-service.js';
import { createPgZernioMessagingReplyStore } from './zernio-messaging-pg-store.js';
import {
  createPgPortalZernioCalendarCommandService,
  type PgPortalZernioCalendarCommandService,
  type PortalZernioCalendarConfiguredAccount,
} from './zernio-calendar-command-pg-service.js';
import {
  createPgPortalCompanyContentSyncService,
  loadPropertyPredatorContentSyncSourceConfig,
  type PropertyPredatorContentSyncSourceConfig,
  type PgPortalCompanyContentSyncService,
} from './company-content-sync-pg-service.js';
import {
  createPgPortalCompanyContentReviewService,
  type PgPortalCompanyContentReviewService,
} from './company-content-review-pg-service.js';
import {
  createPgPortalBrandBrainService,
  type PgPortalBrandBrainService,
} from './brand-brain-pg-service.js';
import {
  composePropertyPredatorCampaignDraftRuntime,
} from './property-predator-campaign-draft-composition.js';
import { CompanyContentService, createCompanyContentTransactionRunner } from '../company-content-pg/index.js';
import { PropertyPredatorGeneratedDraftLifecycle } from '../company-content-adapter/property-predator-generation-approval.js';
import { PgPortalCampaignDraftService, type PortalCampaignDraftService } from './campaign-draft-service.js';
import {
  createPropertyPredatorOwnedSeedCampaignService,
  type PropertyPredatorOwnedSeedCampaignService,
} from '../property-predator-owned-seed-campaign-pg/index.js';
import {
  createPgPortalOwnedSeedCampaignService,
  type PgPortalOwnedSeedCampaignService,
} from './owned-seed-campaign-pg-service.js';
import {
  createPropertyPredatorOwnedSeedMessageService,
  type PropertyPredatorOwnedSeedMessageService,
} from '../property-predator-owned-seed-message-pg/index.js';
import {
  createPgPortalOwnedSeedMessageService,
  type PgPortalOwnedSeedMessageService,
} from './owned-seed-message-pg-service.js';
import {
  assertDailyOutreachCommandBoundaryReady,
  assertDailyOutreachReadBoundaryReady,
  createPgPortalDailyOutreachService,
  type PgPortalDailyOutreachService,
} from './daily-outreach-pg-service.js';
import {
  assertCreatorWatchCommandBoundaryReady,
  assertCreatorWatchReadBoundaryReady,
  createPgPortalCreatorWatchService,
  type PgPortalCreatorWatchService,
} from './creator-watch-pg-service.js';

import { createPgFinanceDraftsService } from './finance-drafts-pg-service.js';
import { CrmCommandService as WebinarCrmCommands, createPgCrmTransactionRunner as webinarCrmRunner } from '../crm-pg/index.js';
import { loadWebinarConfig } from '../webinars/config.js';
import { createPostmarkMailer } from '../webinars/messages.js';
import { PgWebinarService } from '../webinars/service.js';
import { CloudflareStreamClient } from '../webinars/stream.js';
import { WebinarWorker } from '../webinars/worker.js';
import { StudioRelay } from '../webinars/studio.js';
import type { WebinarSetupInput } from './router.js';
import type { FinanceDraftsService } from './finance-drafts-service.js';
import type { MhpKitCrmRecorder, MhpKitReplayRegistrar } from '../mhp/kit-service.js';
import { emailBounceHandlingDisabled, loadEmailBounceConfig } from '../email-bounces/config.js';
import { EmailBounceService } from '../email-bounces/service.js';
import { PgEmailBlockLedger } from '../email-bounces/ledger.js';
import { mhpEmailBounceSourceDefault } from '../mhp/email-health.js';
import { ppEmailBounceEffects, ppEmailBounceSourceDefault } from '../pp-followup/bounces.js';

export interface PgPortalPlatform {
  groupHqCrm?: ReturnType<typeof createGroupHqCrmReadMount>;
  groupHqInboxCrm?: ReturnType<typeof createGroupHqInboxCrmMount>;
  /** LeadRelay enquiries and call results copied into the brand CRM (started by the server; inert unless enabled). */
  leadrelayFeed?: LeadRelayCrmFeed;
  groupHqWebinars?: ReturnType<typeof createGroupHqWebinarsReadMount>;
  /** Group HQ sign-in handoff verifier shared by the PP and MHP hosts; absent when not configured. */
  groupHqSso?: GroupHqHandoff;
  /** Operator API (MCP for Claude): tools acting as the configured user; absent when not configured. */
  operator?: { config: OperatorConfig; tools: McpToolHost; store?: OperatorOAuthStore };
  mhp?: MhpRuntime;
  /** Bounce, complaint and unsubscribe handling for every configured email source (started by the server). */
  emailBounces?: EmailBounceService;
  /** Whether bounce handling is on (EMAIL_BOUNCE_HANDLING not off): then the Postmark webhook route is always mounted. */
  emailBounceHandling?: boolean;
  /** "Connect email" (0155): the owner's screens; it reports plainly when switched off or when 0155 is not applied. */
  emailConnections?: EmailConnectionService;
  /** Stored email connections as bounce sources (started by the server; absent while bounce handling is off). */
  emailConnectionSources?: EmailConnectionBounceSources;
  /** Sender protection (0156): the evaluator, alerts and Today lines (started by the server). Inert at 0155. */
  emailProtection?: EmailProtectionService;
  emailProtectionStore?: PgEmailProtectionStore;
  /** The key that opens a stored connection's server token for the sender (EMAIL_CONNECTION_KEY), or null. */
  emailSendingVault?: EmailConnectionVault | null;
  /** EMAIL_CONNECT enabled and bounce handling on: only then may a stored connection send (otherwise it holds). */
  storedSendingAllowed?: boolean;
  /** Release 2 of "Connect email": the owner's sending controls and the founder's page (only while Connect email is on). */
  emailSending?: OwnerSendingService;
  /** Which businesses may use Connect email (0157's allow-list, or the static list while 0157 is not applied). */
  emailConnectEligibility?: DatabaseEligibility;
  /** The founder's allow-list actions (only while Connect email is on). */
  emailAllowlist?: EmailConnectAllowlistService;
  /** Stops the allow-list's own refresh timer (only composed while bounce handling is off; otherwise the sources' tick refreshes it). */
  stopEmailAllowlistRefresh?: () => void;
  /** After-payment work for module kits: replay registration and CRM record (0149). */
  mhpKitJobs?: { replay?: MhpKitReplayRegistrar; crm?: MhpKitCrmRecorder };
  auth: PgPortalAuthService;
  /** Distributed, function-only admission guard shared by every web instance. */
  abuse: PgPortalAbuseGuard;
  crm: PgPortalCrmService;
  financeDrafts: FinanceDraftsService;
  investors: InvestorService;
  investorMail: InvestorMailService;
  journeys: PgPortalJourneyManagerService;
  /** RLS-scoped authoritative operator queue with assignment/snooze overlays only. */
  operatorActions: PgPortalOperatorActionCentreService;
  /** Omitted unless the dedicated r72_content_command identity passes readiness. */
  companyContent?: PgPortalCompanyContentService;
  followupFlows?: PortalFollowupFlowService;
  /** PP follow-up email delivery (0152): run store, unsubscribe and dispatch queue; config is null unless PP_MARKETING_MODE is test/live and complete. */
  ppFollowup?: { queue: PgPpFollowupQueue; unsubscriber: PgPpFollowupRepository; config: PpMarketingConfig | null; status: PpMarketingStatus };
  /** SEO blog engine; omitted unless SEO_BLOG_ENABLED=true and r72_content_command is ready. */
  seoBlog?: PortalSeoBlogService;
  /** Native webinars; omitted unless r72_content_command is ready and migration 0146 is applied. */
  webinars?: PgWebinarService;
  /** In-process worker for webinar messages and Cloudflare reconciliation (started by the server). */
  webinarWorker?: WebinarWorker;
  /** Browser-studio relay (camera/mic/screen → recorded live input); present with the webinar service. */
  webinarStudio?: StudioRelay;
  /** Always present: what the Webinars setup page reports. */
  webinarSetup: WebinarSetupInput;
  releasedSeoMedia?: import('./seo-blog-media.js').PortalReleasedSeoMediaReader;
  /** Brand-routed Zernio account webhook receipts; absent when social delivery is not composed. */
  seoBlogZernioWebhook?: SeoBlogZernioWebhookBrands;
  seoBlogVaultReady?: boolean;
  /** Omitted unless adapter reads and founder command writes both pass readiness. */
  companyAssets?: PgPortalCompanyAssetsService;
  /** Effects-off, operator-triggered source verification and immutable import. */
  companyContentSync?: PgPortalCompanyContentSyncService;
  /** Manager-only exact source review; read-only and provider-incapable. */
  companyContentReview?: PgPortalCompanyContentReviewService;
  /** Product-scoped, metadata-only Brand Brain read boundary. */
  brandBrain?: PgPortalBrandBrainService;
  /** Exact-evidence, review-only source generation; no send/publish surface. */
  campaignDrafts?: PortalCampaignDraftService;
  /** Durable TEST-only public-social campaign planner and safe calendar projection. */
  publicSocial?: PgPortalPublicSocialService;
  /** One-use Zernio account connection and signed account-event evidence only. */
  zernioSocial?: PgPortalZernioSocialConnectionService;
  /** Authenticated, account-bound live social inbox reads; no provider effect. */
  zernioMessaging?: PortalZernioMessagingService;
  /** Calendar-to-Zernio database staging; provider account ids are deployment configuration only. */
  zernioCalendar?: PgPortalZernioCalendarCommandService;
  /** Canonical TEST-only queue read model; it has no send or provider operation. */
  inbox: PortalInboxReadBoundary;
  /** Durable TEST-only draft/approval queue commands; it cannot dispatch. */
  inboxCommands: PgPortalConversionInboxCommandService;
  /** Provider-incapable assignment, internal-note and admin-call workflow commands. */
  inboxOperations: PgPortalConversionInboxOperationsService;
  /** Sanitised evidence-only channel state, caps, blockers and latest receipts. */
  liveChannelTruth: PgPortalLiveChannelTruthService;
  /** Durable engage-only emergency pause command. */
  liveChannelPause: PgPortalLiveChannelPauseService;
  /** RLS-scoped immutable Campaign Machine read model. */
  campaignMachine: PgPortalCampaignMachineService;
  /** Optional table-blind staging command for the fixed owned office seed only. */
  ownedSeedCampaign?: PgPortalOwnedSeedCampaignService;
  /** Fixed office-seed LIVE draft plus deliberate message approval; cannot send. */
  ownedSeedMessages?: PgPortalOwnedSeedMessageService;
  /** Table-blind authoritative Daily Outreach cockpit and evidence commands. */
  dailyOutreach?: PgPortalDailyOutreachService;
  /** Review-only Creator Watch queue on the same least-privilege boundaries. */
  creatorWatch?: PgPortalCreatorWatchService;
  /**
   * Founder-only owned Ayrshare/X binding and approved-publication staging.
   * Composed only from DATABASE_OWNED_SOCIAL_COMMAND_URL authenticated as
   * r72_owned_social_command, and only after that boundary proves table-blind.
   */
  ownedSocialBinding?: PgPortalOwnedSocialBindingService;
  /**
   * Founder-only Twilio SMS binding and owned-test staging. Composed only from
   * DATABASE_SMS_COMMAND_URL authenticated as r72_sms_command.
   */
  smsBinding?: PgPortalSmsBindingService;
  /** Founder-only contact permission decisions for the Lead 360 case file. */
  contactPermission: PgPortalContactPermissionService;
  /** Founder Lead 360 endpoint attach and customer-email pilot readiness. */
  founderEmailPilot?: PgPortalFounderEmailPilotService;
  /** The permission-bound capped enqueue, on its own least-privilege identity. */
  customerEmailCommand?: CustomerEmailLiveCommandService;
  /**
   * The 0065 evidence identity, composed only when its own URL is bound. It is
   * exposed so readiness can report the boundary honestly rather than implying
   * the compliance workflow exists when its credential is absent.
   */
  founderPilotEvidenceBound: boolean;
  /** Bounded caller-owned runtime probe; throws without exposing connection details. */
  assertReady(): Promise<void>;
  close(): Promise<void>;
}

const PROPERTY_PREDATOR_CONTENT_SYNC_ENV = Object.freeze([
  'PROPERTY_PREDATOR_COMPANY_CONTENT_ORIGIN',
  'PROPERTY_PREDATOR_COMPANY_CONTENT_CLIENT_ID',
  'PROPERTY_PREDATOR_COMPANY_CONTENT_READ_TOKEN',
  'PROPERTY_PREDATOR_COMPANY_CONTENT_TIMEOUT_MS',
  'PROPERTY_PREDATOR_COMPANY_CONTENT_ALLOW_LOCAL_HTTP',
] as const);

/**
 * Company-content source composition belongs to one exact branded product.
 * A secret copied to a generic Relaunch72 service therefore fails startup
 * instead of quietly mounting a cross-product source boundary.
 */
export function propertyPredatorContentSyncSourceForProfile(
  env: NodeJS.ProcessEnv,
): PropertyPredatorContentSyncSourceConfig | undefined {
  const exactProfile = env.PORTAL_PRODUCT_PROFILE?.trim() === 'property_predator_growth';
  const configured = PROPERTY_PREDATOR_CONTENT_SYNC_ENV.some(
    (name) => Boolean(env[name]?.trim()),
  );
  if (configured && !exactProfile) {
    throw new Error(
      'Property Predator company-content source is forbidden outside property_predator_growth',
    );
  }
  return exactProfile ? loadPropertyPredatorContentSyncSourceConfig(env) : undefined;
}

const PORTAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const ZERNIO_PROVIDER_PROFILE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/u;

/**
 * Preserve the original single-profile variable as the primary connection
 * target while allowing a bounded, explicit set of additional profile IDs.
 */
export function propertyPredatorZernioProviderProfileIds(
  env: NodeJS.ProcessEnv,
): readonly string[] {
  const primary = env.PROPERTY_PREDATOR_ZERNIO_PROVIDER_PROFILE_ID?.trim() ?? '';
  const configured = (env.PROPERTY_PREDATOR_ZERNIO_PROVIDER_PROFILE_IDS ?? '')
    .split(',').map((value) => value.trim()).filter(Boolean);
  const profileIds = [primary, ...configured.filter((value) => value !== primary)];
  if (!primary || profileIds.length > 16
      || profileIds.some((profileId) => !ZERNIO_PROVIDER_PROFILE_ID.test(profileId))
      || new Set(profileIds).size !== profileIds.length) {
    throw new Error('Zernio provider profile allowlist is invalid');
  }
  return Object.freeze(profileIds);
}

/**
 * The owned-social profile-key encryption contract, if this process has been
 * deliberately given it. It is absent by default, so the founder binding form
 * renders as an honest disabled control rather than accepting a Profile Key
 * the portal could not seal. Returns undefined rather than throwing so a
 * missing or malformed key never takes the whole portal down.
 */
function ownedSocialProfileEncryption(
  env: NodeJS.ProcessEnv,
): Readonly<{ key: Buffer; keyVersion: string }> | undefined {
  const encoded = env.PROPERTY_PREDATOR_PUBLIC_SOCIAL_PROFILE_ENCRYPTION_KEY_BASE64?.trim() ?? '';
  const keyVersion =
    env.PROPERTY_PREDATOR_PUBLIC_SOCIAL_PROFILE_ENCRYPTION_KEY_VERSION?.trim() ?? '';
  if (!encoded || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(keyVersion)) return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) return undefined;
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) return undefined;
  return Object.freeze({ key, keyVersion });
}

function requireCutoverIdentity(
  config: DatabaseConfig,
  sourceEnv: string,
  expectedUser: string,
): DatabaseConfig {
  if (config.sourceEnv !== sourceEnv || config.expectedDatabaseUser !== expectedUser) {
    throw new Error(`PostgreSQL portal cutover requires ${sourceEnv} authenticated as ${expectedUser}`);
  }
  return config;
}

async function assertCompanyAssetRoleCapabilities(
  adapterPool: Pool,
  commandPool: Pool,
): Promise<void> {
  const [adapter, command] = await Promise.all([
    adapterPool.query<{ ready: boolean }>(
      `/* portal.company-assets-adapter-role-readiness */
       SELECT current_user = 'r72_content_adapter'
          AND (SELECT bool_and(pg_catalog.has_table_privilege(
                  current_user, 'app_private.' || required.table_name, 'SELECT'
                ))
               FROM (VALUES
                 ('company_asset_releases'), ('company_asset_release_items'),
                 ('company_asset_source_attestations'), ('company_asset_eval_reports'),
                 ('company_asset_eval_cases'), ('company_asset_founder_approvals'),
                 ('company_asset_quarantine_decisions'), ('company_asset_reconciliations')
               ) AS required(table_name))
          AND pg_catalog.has_function_privilege(
                current_user,
                'app_private.active_portal_session(bytea,uuid,uuid)',
                'EXECUTE'
              )
          AND pg_catalog.has_function_privilege(
                current_user,
                'app_private.lock_active_portal_session(bytea,uuid,uuid)',
                'EXECUTE'
              )
          AND NOT pg_catalog.has_table_privilege(
                current_user,
                'app_private.company_asset_quarantine_decisions',
                'INSERT'
              )
          AND NOT pg_catalog.has_table_privilege(
                current_user, 'app.provider_operations', 'INSERT'
              ) AS ready`,
    ),
    commandPool.query<{ ready: boolean }>(
      `/* portal.company-assets-command-role-readiness */
       SELECT current_user = 'r72_content_command'
          AND pg_catalog.has_table_privilege(
                current_user, 'app_private.company_asset_release_items', 'SELECT'
              )
          AND pg_catalog.has_table_privilege(
                current_user, 'app_private.company_asset_quarantine_decisions', 'SELECT'
              )
          AND pg_catalog.has_table_privilege(
                current_user, 'app_private.company_asset_quarantine_decisions', 'INSERT'
              )
          AND pg_catalog.has_function_privilege(
                current_user,
                'app_private.lock_active_portal_session(bytea,uuid,uuid)',
                'EXECUTE'
              )
          AND NOT pg_catalog.has_function_privilege(
                current_user,
                'app_private.active_portal_session(bytea,uuid,uuid)',
                'EXECUTE'
              )
          AND NOT pg_catalog.has_table_privilege(
                current_user, 'app_private.company_asset_releases', 'INSERT'
              )
          AND NOT pg_catalog.has_table_privilege(
                current_user, 'app_private.company_asset_reconciliations', 'INSERT'
              )
          AND NOT pg_catalog.has_table_privilege(
                current_user, 'app.provider_operations', 'INSERT'
              ) AS ready`,
    ),
  ]);
  if (adapter.rows.length !== 1 || adapter.rows[0]?.ready !== true
      || command.rows.length !== 1 || command.rows[0]?.ready !== true) {
    throw new Error('Company asset portal role capabilities are incomplete');
  }
}

async function assertBrandBrainRoleCapabilities(adapterPool: Pool): Promise<void> {
  const result = await adapterPool.query<{ ready: boolean }>(
    `/* portal.brand-brain-adapter-role-readiness */
     SELECT current_user = 'r72_content_adapter'
        AND (SELECT bool_and(pg_catalog.has_table_privilege(
                current_user, 'app_private.' || required.table_name, 'SELECT'
              ))
             FROM (VALUES
               ('brand_brain_source_releases'), ('brand_brain_source_version_refs'),
               ('brand_brain_specialist_profile_refs'), ('brand_brain_quarantines'),
               ('brand_brain_source_attestations'), ('brand_brain_eval_results'),
               ('brand_brain_review_decisions'), ('brand_brain_activations')
             ) AS required(table_name))
        AND pg_catalog.has_function_privilege(
              current_user,
              'app_private.active_portal_session(bytea,uuid,uuid)',
              'EXECUTE'
            )
        AND pg_catalog.has_function_privilege(
              current_user,
              'app_private.lock_active_portal_session(bytea,uuid,uuid)',
              'EXECUTE'
            )
        AND NOT pg_catalog.has_table_privilege(
              current_user, 'app.provider_operations', 'INSERT'
            ) AS ready`,
  );
  if (result.rows.length !== 1 || result.rows[0]?.ready !== true) {
    throw new Error('Brand Brain portal read role capabilities are incomplete');
  }
}

async function assertGeneratedDraftLifecycleRoleCapabilities(adapterPool: Pool): Promise<void> {
  const result = await adapterPool.query<{ ready: boolean }>(
    `/* portal.generated-draft-lifecycle-role-readiness */
     SELECT current_user = 'r72_content_adapter'
        AND pg_catalog.has_table_privilege(current_user, 'app.company_content_items', 'SELECT,INSERT')
        AND pg_catalog.has_table_privilege(current_user, 'app.company_content_versions', 'SELECT,INSERT')
        AND pg_catalog.has_table_privilege(current_user, 'app.company_content_source_attestations', 'SELECT,INSERT')
        AND pg_catalog.has_table_privilege(current_user, 'app.command_receipts', 'SELECT,INSERT')
        AND pg_catalog.has_column_privilege(current_user, 'app.command_receipts', 'result', 'UPDATE')
        AND pg_catalog.has_column_privilege(current_user, 'app.command_receipts', 'status', 'UPDATE')
        AND pg_catalog.has_column_privilege(current_user, 'app.command_receipts', 'response_status', 'UPDATE')
        AND pg_catalog.has_column_privilege(current_user, 'app.command_receipts', 'completed_at', 'UPDATE')
        AND pg_catalog.has_function_privilege(
              current_user,
              'app_private.lock_active_portal_session(bytea,uuid,uuid)',
              'EXECUTE'
            )
        AND NOT pg_catalog.has_table_privilege(current_user, 'app.company_content_items', 'UPDATE,DELETE')
        AND NOT pg_catalog.has_table_privilege(current_user, 'app.company_content_approval_requests', 'INSERT')
        AND NOT pg_catalog.has_table_privilege(current_user, 'app.provider_operations', 'INSERT') AS ready`,
  );
  if (result.rows.length !== 1 || result.rows[0]?.ready !== true) {
    throw new Error('Generated draft lifecycle adapter capabilities are incomplete');
  }
}

const mhpEnabledForBounces = (env: NodeJS.ProcessEnv): boolean => env.MHP_ENABLED?.trim() === 'true';

export function postgresPortalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.PORTAL_POSTGRES_ENABLED?.trim().toLowerCase() ?? '';
  if (!raw || raw === '0' || raw === 'false' || raw === 'no') return false;
  if (raw === '1' || raw === 'true' || raw === 'yes') return true;
  throw new Error('PORTAL_POSTGRES_ENABLED must be true or false');
}

export function createPgPortalInboxReadBoundary(
  webPool: Pick<Pool, 'query' | 'connect'>,
): PortalInboxReadBoundary {
  const principalResolver = createPgPortalCrmPrincipalResolver(webPool);
  const readService = createPgInboxReadService(webPool);
  const threadReadService = createPgConversionInboxThreadReadService(webPool);
  async function context(identity: PortalCrmRequestIdentity) {
    const principal = await principalResolver.resolve(identity.sessionToken);
    if (!principal) return null;
    return requestDatabaseContext({
      ...principal,
      requestId: identity.requestId,
      portalSessionTokenHash: createHash('sha256').update(identity.sessionToken).digest(),
    });
  }
  return Object.freeze({
    async listConversations(
      identity: PortalCrmRequestIdentity,
      query?: InboxConversationQuery,
    ) {
      const databaseContext = await context(identity);
      if (!databaseContext) return null;
      return readService.listConversations(databaseContext, query);
    },
    async thread(identity: PortalCrmRequestIdentity, conversationId: string) {
      const databaseContext = await context(identity);
      if (!databaseContext) return null;
      return threadReadService.thread(databaseContext, conversationId);
    },
  });
}

/**
 * Compose the portal only after its four required least-privilege identities connect
 * and the web identity proves the exact bundled migration ledger. Any partial
 * construction is closed before the error escapes. Sensitive provisioning and
 * setup delivery are composed separately by buildPgOnboardingPlatform. Company
 * content is an optional module and is exposed only when its fourth, dedicated
 * command identity independently passes readiness.
 */
export async function buildPgPortalPlatform(
  env: NodeJS.ProcessEnv = process.env,
): Promise<PgPortalPlatform> {
  const pools: Pool[] = [];
  const propertyPredatorGrowthProfile = env.PORTAL_PRODUCT_PROFILE?.trim()
    === 'property_predator_growth';
  const requireCompanyContent = env.NODE_ENV?.trim() === 'production'
    && propertyPredatorGrowthProfile;
  const expectedInstallationId = env.PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID?.trim();
  const companyContentSyncSource = propertyPredatorContentSyncSourceForProfile(env);
  const campaignDraftComposition = composePropertyPredatorCampaignDraftRuntime(env);
  if (requireCompanyContent && !expectedInstallationId) {
    throw new Error('Property Predator production requires its database installation identity');
  }
  try {
    // Even in local development, an enabled cutover must never collapse the
    // three runtime paths onto a generic owner/migrator DATABASE_URL.
    const webConfig = requireCutoverIdentity(
      loadDatabaseConfig('web', env),
      'DATABASE_WEB_URL',
      'r72_web',
    );
    const identityConfig = requireCutoverIdentity(
      loadDatabaseConfig('identityCommand', env),
      'DATABASE_IDENTITY_COMMAND_URL',
      'r72_identity_command',
    );
    const commandConfig = requireCutoverIdentity(
      loadDatabaseConfig('crmCommand', env),
      'DATABASE_CRM_COMMAND_URL',
      'r72_crm_command',
    );
    const abuseConfig = requireCutoverIdentity(
      loadDatabaseConfig('abuseCommand', env),
      'DATABASE_ABUSE_COMMAND_URL',
      'r72_abuse_command',
    );
    if (requireCompanyContent && !env.DATABASE_CONTENT_COMMAND_URL?.trim()) {
      throw new Error('Property Predator production requires DATABASE_CONTENT_COMMAND_URL');
    }
    if (requireCompanyContent && !env.DATABASE_CONTENT_ADAPTER_URL?.trim()) {
      throw new Error('Property Predator production requires DATABASE_CONTENT_ADAPTER_URL');
    }

    const webPool = createDatabasePool(webConfig);
    pools.push(webPool);
    const identityPool = createDatabasePool(identityConfig);
    pools.push(identityPool);
    const commandPool = createDatabasePool(commandConfig);
    pools.push(commandPool);
    const abusePool = createDatabasePool(abuseConfig);
    pools.push(abusePool);
    const abuse = new PgPortalAbuseGuard(abusePool);

    await assertRuntimeSchemaCurrent(webPool);
    if (expectedInstallationId) {
      await Promise.all([
        assertExpectedDatabaseInstallation(webPool, expectedInstallationId),
        assertExpectedDatabaseInstallation(identityPool, expectedInstallationId),
        assertExpectedDatabaseInstallation(commandPool, expectedInstallationId),
        assertExpectedDatabaseInstallation(abusePool, expectedInstallationId),
      ]);
    }
    // Force role verification now instead of on the first customer's request.
    await Promise.all([
      identityPool.query('/* portal.identity-role-readiness */ SELECT 1'),
      commandPool.query('/* portal.crm-command-role-readiness */ SELECT 1'),
      abuse.assertReady(),
    ]);

    let companyContent: PgPortalCompanyContentService | undefined;
    let companyAssets: PgPortalCompanyAssetsService | undefined;
    let companyContentSync: PgPortalCompanyContentSyncService | undefined;
    let companyContentReview: PgPortalCompanyContentReviewService | undefined;
    let brandBrain: PgPortalBrandBrainService | undefined;
    let campaignDrafts: PortalCampaignDraftService | undefined;
    let publicSocial: PgPortalPublicSocialService | undefined;
    let ownedSeedCampaign: PgPortalOwnedSeedCampaignService | undefined;
    let ownedSeedCampaignCore: PropertyPredatorOwnedSeedCampaignService | undefined;
    let ownedSeedMessages: PgPortalOwnedSeedMessageService | undefined;
    let ownedSeedMessageCore: PropertyPredatorOwnedSeedMessageService | undefined;
    let contentReadinessPool: Pool | undefined;
    let contentCommandPool: Pool | undefined;
    let assetReadinessPool: Pool | undefined;
    let contentAdapterPool: Pool | undefined;
    let publicSocialReadinessPool: Pool | undefined;
    let ownedSeedCampaignReadinessPool: Pool | undefined;
    let ownedSeedMessageReadinessPool: Pool | undefined;
    if (env.DATABASE_CONTENT_COMMAND_URL?.trim()) {
      try {
        const contentCommandConfig = requireCutoverIdentity(
          loadDatabaseConfig('contentCommand', env),
          'DATABASE_CONTENT_COMMAND_URL',
          'r72_content_command',
        );
        contentCommandPool = createDatabasePool(contentCommandConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(contentCommandPool, expectedInstallationId);
        }
        await contentCommandPool.query('/* portal.content-command-role-readiness */ SELECT 1');
        companyContent = createPgPortalCompanyContentService({
          webPool,
          commandPool: contentCommandPool,
        });
        contentReadinessPool = contentCommandPool;
        pools.push(contentCommandPool);
      } catch {
        await contentCommandPool?.end().catch(() => undefined);
        if (requireCompanyContent) {
          throw new Error('Property Predator production content controls did not pass readiness');
        }
        // Optional means optional, not permissive: a missing or invalid command
        // identity leaves every content mutation route uncomposed.
        companyContent = undefined;
        contentCommandPool = undefined;
      }
    }

    if (env.DATABASE_CONTENT_ADAPTER_URL?.trim() && contentCommandPool) {
      try {
        const contentAdapterConfig = requireCutoverIdentity(
          loadDatabaseConfig('contentAdapter', env),
          'DATABASE_CONTENT_ADAPTER_URL',
          'r72_content_adapter',
        );
        contentAdapterPool = createDatabasePool(contentAdapterConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(contentAdapterPool, expectedInstallationId);
        }
        await assertCompanyAssetRoleCapabilities(contentAdapterPool, contentCommandPool);
        if (propertyPredatorGrowthProfile) {
          await assertBrandBrainRoleCapabilities(contentAdapterPool);
          if (campaignDraftComposition.generation) {
            await assertGeneratedDraftLifecycleRoleCapabilities(contentAdapterPool);
          }
        }
        companyAssets = createPgPortalCompanyAssetsService({
          webPool,
          adapterPool: contentAdapterPool,
          commandPool: contentCommandPool,
        });
        if (companyContentSyncSource) {
          companyContentSync = createPgPortalCompanyContentSyncService({
            webPool,
            adapterPool: contentAdapterPool,
            source: companyContentSyncSource,
          });
          companyContentReview = createPgPortalCompanyContentReviewService({
            webPool,
            adapterPool: contentAdapterPool,
            source: companyContentSyncSource,
          });
        }
        if (propertyPredatorGrowthProfile) {
          companyContent = createPgPortalCompanyContentService({
            webPool,
            commandPool: contentCommandPool,
            adapterPool: contentAdapterPool,
          });
          brandBrain = createPgPortalBrandBrainService({
            webPool,
            adapterPool: contentAdapterPool,
          });
          if (campaignDraftComposition.generation) {
            const webRunner = createCompanyContentTransactionRunner(webPool);
            const webContent = new CompanyContentService({ transactionRunner: webRunner });
            campaignDrafts = new PgPortalCampaignDraftService({
              principalResolver: createPgPortalCrmPrincipalResolver(webPool),
              accessReader: new PgPortalCompanyContentWorkspaceAccessReader(webRunner),
              lifecycle: new PropertyPredatorGeneratedDraftLifecycle({
                generation: campaignDraftComposition.generation,
                content: new CompanyContentService({
                  transactionRunner: createCompanyContentTransactionRunner(contentAdapterPool),
                }),
                generatedSource: campaignDraftComposition.generatedSource,
                revalidateEvidence: async (context, evidence) => {
                  const current = await webContent.listCatalogWithSnapshot(context, { limit: 100 });
                  return Object.freeze({
                    valid: [...evidence.facts, ...evidence.assets].every((expected) => {
                    const item = current.page.items.find((candidate) => (
                      candidate.contentItemId === expected.contentItemId
                      && candidate.contentVersionId === expected.versionId
                    ));
                    return Boolean(item
                      && item.contentSha256 === expected.contentSha256
                      && item.brandSha256 === expected.brandSha256
                      && item.approvalRequestId === expected.approvalRequestId
                      && item.approvalDecisionId === expected.approvalDecisionId
                      && item.approvalStatus === 'approved'
                      && !item.approvalStale && item.sourceFresh && item.publishable);
                    }),
                    checkedAt: current.snapshotAt,
                  });
                },
              }),
            });
          }
        }
        assetReadinessPool = contentAdapterPool;
        pools.push(contentAdapterPool);
      } catch {
        await contentAdapterPool?.end().catch(() => undefined);
        companyAssets = undefined;
        companyContentSync = undefined;
        companyContentReview = undefined;
        brandBrain = undefined;
        campaignDrafts = undefined;
        if (requireCompanyContent) {
          throw new Error('Property Predator production company-assets controls did not pass readiness');
        }
      }
    }

    if (env.DATABASE_PUBLIC_SOCIAL_COMMAND_URL?.trim()) {
      let publicSocialCommandPool: Pool | undefined;
      try {
        const publicSocialCommandConfig = requireCutoverIdentity(
          loadDatabaseConfig('publicSocialCommand', env),
          'DATABASE_PUBLIC_SOCIAL_COMMAND_URL',
          'r72_public_social_command',
        );
        publicSocialCommandPool = createDatabasePool(publicSocialCommandConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(publicSocialCommandPool, expectedInstallationId);
        }
        const ready = await publicSocialCommandPool.query<{ ready: boolean }>(
          `/* portal.public-social-command-role-readiness */
           SELECT app_private.public_social_campaign_boundary_ready()
             AND has_function_privilege(current_user,
               'app_private.lock_active_portal_session(bytea,uuid,uuid)', 'EXECUTE') AS ready`,
        );
        if (ready.rows.length !== 1 || ready.rows[0]?.ready !== true) {
          throw new Error('Public-social TEST boundary is not ready');
        }
        publicSocial = createPgPortalPublicSocialService({
          webPool,
          publicSocialCommandPool,
        });
        publicSocialReadinessPool = publicSocialCommandPool;
        pools.push(publicSocialCommandPool);
      } catch {
        await publicSocialCommandPool?.end().catch(() => undefined);
        publicSocial = undefined;
        publicSocialReadinessPool = undefined;
      }
    }

    if (env.DATABASE_OWNED_SEED_CAMPAIGN_URL?.trim()) {
      let ownedSeedCommandPool: Pool | undefined;
      try {
        const workspaceId = env.PROPERTY_PREDATOR_PILOT_WORKSPACE_ID?.trim().toLowerCase() ?? '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(workspaceId)) {
          throw new Error('Owned-seed campaign requires the exact pilot workspace id');
        }
        const ownedSeedCommandConfig = requireCutoverIdentity(
          loadDatabaseConfig('ownedSeedCampaignCommand', env),
          'DATABASE_OWNED_SEED_CAMPAIGN_URL',
          'r72_owned_seed_campaign_command',
        );
        ownedSeedCommandPool = createDatabasePool(ownedSeedCommandConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(ownedSeedCommandPool, expectedInstallationId);
        }
        ownedSeedCampaignCore = createPropertyPredatorOwnedSeedCampaignService({
          commandPool: ownedSeedCommandPool,
          workspaceId,
        });
        await ownedSeedCampaignCore.assertReady();
        ownedSeedCampaign = createPgPortalOwnedSeedCampaignService({
          webPool,
          campaign: ownedSeedCampaignCore,
        });
        ownedSeedCampaignReadinessPool = ownedSeedCommandPool;
        pools.push(ownedSeedCommandPool);
      } catch {
        await ownedSeedCommandPool?.end().catch(() => undefined);
        ownedSeedCampaign = undefined;
        ownedSeedCampaignCore = undefined;
        ownedSeedCampaignReadinessPool = undefined;
      }
    }

    if (env.DATABASE_OWNED_SEED_MESSAGE_URL?.trim()) {
      let ownedSeedMessagePool: Pool | undefined;
      try {
        const workspaceId = env.PROPERTY_PREDATOR_PILOT_WORKSPACE_ID?.trim().toLowerCase() ?? '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(workspaceId)) {
          throw new Error('Owned-seed message bridge requires the exact pilot workspace id');
        }
        const ownedSeedMessageConfig = requireCutoverIdentity(
          loadDatabaseConfig('ownedSeedMessageCommand', env),
          'DATABASE_OWNED_SEED_MESSAGE_URL',
          'r72_owned_seed_message_command',
        );
        ownedSeedMessagePool = createDatabasePool(ownedSeedMessageConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(ownedSeedMessagePool, expectedInstallationId);
        }
        ownedSeedMessageCore = createPropertyPredatorOwnedSeedMessageService({
          commandPool: ownedSeedMessagePool,
          workspaceId,
        });
        await ownedSeedMessageCore.assertReady();
        ownedSeedMessages = createPgPortalOwnedSeedMessageService({
          webPool,
          messages: ownedSeedMessageCore,
        });
        ownedSeedMessageReadinessPool = ownedSeedMessagePool;
        pools.push(ownedSeedMessagePool);
      } catch {
        await ownedSeedMessagePool?.end().catch(() => undefined);
        ownedSeedMessages = undefined;
        ownedSeedMessageCore = undefined;
        ownedSeedMessageReadinessPool = undefined;
      }
    }

    // The founder command seam for the owned Ayrshare/X rail. It rides only
    // its own least-privilege identity and never the generic web pool, and it
    // stays undefined unless that identity proves its exact boundary.
    let ownedSocialBinding: PgPortalOwnedSocialBindingService | undefined;
    let ownedSocialReadinessPool: Pool | undefined;
    if (env.DATABASE_OWNED_SOCIAL_COMMAND_URL?.trim()) {
      let ownedSocialPool: Pool | undefined;
      try {
        const workspaceId = env.PROPERTY_PREDATOR_PILOT_WORKSPACE_ID?.trim().toLowerCase() ?? '';
        const connectionId = env.PROPERTY_PREDATOR_PUBLIC_SOCIAL_LIVE_CONNECTION_ID
          ?.trim().toLowerCase() ?? '';
        if (!PORTAL_UUID.test(workspaceId) || !PORTAL_UUID.test(connectionId)) {
          throw new Error(
            'Owned social command seam requires the exact pilot workspace and Ayrshare connection',
          );
        }
        const ownedSocialConfig = requireCutoverIdentity(
          loadDatabaseConfig('ownedSocialCommand', env),
          'DATABASE_OWNED_SOCIAL_COMMAND_URL',
          'r72_owned_social_command',
        );
        ownedSocialPool = createDatabasePool(ownedSocialConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(ownedSocialPool, expectedInstallationId);
        }
        await assertOwnedPublicSocialCommandBoundaryReady(ownedSocialPool);
        const profileEncryption = ownedSocialProfileEncryption(env);
        ownedSocialBinding = createPgPortalOwnedSocialBindingService({
          webPool,
          ownedSocialCommandPool: ownedSocialPool,
          commandService: createPgOwnedPublicSocialLiveCommandService({
            commandPool: ownedSocialPool,
            workspaceId,
            providerConnectionId: connectionId,
          }),
          providerConnectionId: connectionId,
          ...(profileEncryption ? { profileEncryption } : {}),
        });
        ownedSocialReadinessPool = ownedSocialPool;
        pools.push(ownedSocialPool);
      } catch {
        await ownedSocialPool?.end().catch(() => undefined);
        ownedSocialBinding = undefined;
        ownedSocialReadinessPool = undefined;
      }
    }

    // Connection-only Zernio seam. This client may request a hosted OAuth URL
    // and record its one-use callback, but exposes no post, queue or worker API.
    let zernioSocial: PgPortalZernioSocialConnectionService | undefined;
    let zernioMessaging: PortalZernioMessagingService | undefined;
    let zernioCalendar: PgPortalZernioCalendarCommandService | undefined;
    let zernioSocialReadinessPool: Pool | undefined;
    const zernioConfigured = [
      env.DATABASE_ZERNIO_SOCIAL_COMMAND_URL,
      env.PROPERTY_PREDATOR_ZERNIO_LIVE_CONNECTION_ID,
      env.PROPERTY_PREDATOR_ZERNIO_PROVIDER_PROFILE_ID,
      env.PROPERTY_PREDATOR_ZERNIO_PROVIDER_PROFILE_IDS,
      env.ZERNIO_API_KEY,
    ].some((value) => Boolean(value?.trim()));
    if (zernioConfigured) {
      let zernioPool: Pool | undefined;
      try {
        const workspaceId = env.PROPERTY_PREDATOR_PILOT_WORKSPACE_ID?.trim().toLowerCase() ?? '';
        const connectionId = env.PROPERTY_PREDATOR_ZERNIO_LIVE_CONNECTION_ID
          ?.trim().toLowerCase() ?? '';
        const providerProfileIds = propertyPredatorZernioProviderProfileIds(env);
        const providerProfileId = providerProfileIds[0]!;
        const apiKey = env.ZERNIO_API_KEY?.trim() ?? '';
        if (!PORTAL_UUID.test(workspaceId) || !PORTAL_UUID.test(connectionId)
            || apiKey.length < 8) {
          throw new Error('Zernio social connection seam is incomplete');
        }
        const zernioConfig = requireCutoverIdentity(
          loadDatabaseConfig('zernioSocialCommand', env),
          'DATABASE_ZERNIO_SOCIAL_COMMAND_URL',
          'r72_zernio_social_command',
        );
        zernioPool = createDatabasePool(zernioConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(zernioPool, expectedInstallationId);
        }
        await assertZernioSocialCommandBoundaryReady(zernioPool);
        zernioSocial = createPgPortalZernioSocialConnectionService({
          webPool,
          commandPool: zernioPool,
          workspaceId,
          providerConnectionId: connectionId,
          providerProfileId,
          providerProfileIds,
          liveClient: createZernioLiveConnectionClient({
            apiKey,
            providerProfileId,
            fetch: globalThis.fetch,
          }),
        });
        zernioSocialReadinessPool = zernioPool;
        const messagingApiKey = env.ZERNIO_MESSAGING_API_KEY?.trim() || apiKey;
        const messagingAccountIds = (env.PROPERTY_PREDATOR_ZERNIO_MESSAGING_ACCOUNT_IDS ?? '')
          .split(',').map((value) => value.trim()).filter(Boolean);
        const commentBindingSpec = env.PROPERTY_PREDATOR_ZERNIO_COMMENT_ACCOUNT_BINDINGS?.trim() ?? '';
        const commentAccountBindings = commentBindingSpec
          ? commentBindingSpec.split(',').map((entry) => {
            const match = /^(facebook|instagram|linkedin):(.+)$/u.exec(entry.trim());
            if (!match?.[1] || !match[2]) throw new Error('Invalid Zernio comment account binding');
            return Object.freeze({
              platform: match[1] as 'facebook' | 'instagram' | 'linkedin', accountId: match[2],
            });
          })
          : messagingAccountIds.map((accountId) => Object.freeze({
            platform: 'instagram' as const, accountId,
          }));
        const allowedMessagingAccountIds = [...new Set([
          ...messagingAccountIds, ...commentAccountBindings.map((binding) => binding.accountId),
        ])];
        if (messagingApiKey.length >= 8 && allowedMessagingAccountIds.length > 0) {
          const messagingClient = createZernioMessagingClient({
            apiKey: messagingApiKey,
            providerProfileId,
            allowedAccountIds: allowedMessagingAccountIds,
            fetch: globalThis.fetch,
          });
          zernioMessaging = new LivePortalZernioMessagingService({
            accounts: zernioSocial,
            client: messagingClient,
            sender: messagingClient,
            replies: createPgZernioMessagingReplyStore({
              webPool, commandPool: zernioPool, workspaceId,
              providerConnectionId: connectionId, providerProfileId,
            }),
            allowedAccountIds: messagingAccountIds,
            commentAccountBindings,
            providerEffectsEnabled: env.PROPERTY_PREDATOR_PROVIDER_EFFECTS_ENABLED?.trim() === 'true',
            emergencyPaused: env.PROPERTY_PREDATOR_SOCIAL_EMERGENCY_PAUSED?.trim() !== 'false',
          });
        }
        const calendarAccounts: PortalZernioCalendarConfiguredAccount[] = [];
        const instagramAccountId = env.PROPERTY_PREDATOR_ZERNIO_INSTAGRAM_ACCOUNT_ID?.trim();
        const linkedInAccountId = env.PROPERTY_PREDATOR_ZERNIO_LINKEDIN_ACCOUNT_ID?.trim();
        if (instagramAccountId) {
          calendarAccounts.push({ network: 'instagram', providerAccountId: instagramAccountId });
        }
        if (linkedInAccountId) {
          calendarAccounts.push({ network: 'linkedin', providerAccountId: linkedInAccountId });
        }
        if (calendarAccounts.length > 0) {
          zernioCalendar = createPgPortalZernioCalendarCommandService({
            webPool,
            commandPool: zernioPool,
            workspaceId,
            providerConnectionId: connectionId,
            providerProfileId,
            accounts: calendarAccounts,
          });
        }
        pools.push(zernioPool);
      } catch {
        await zernioPool?.end().catch(() => undefined);
        zernioSocial = undefined;
        zernioMessaging = undefined;
        zernioCalendar = undefined;
        zernioSocialReadinessPool = undefined;
      }
    }

    // The founder command seam for the Twilio SMS rail. It rides only its own
    // least-privilege identity and stays undefined unless that identity proves
    // its exact boundary. Both the workspace and the connection id must be
    // pinned: the connection id is chosen before binding and is what the
    // binding command mints.
    let smsBinding: PgPortalSmsBindingService | undefined;
    let smsReadinessPool: Pool | undefined;
    if (env.DATABASE_SMS_COMMAND_URL?.trim()) {
      let smsPool: Pool | undefined;
      try {
        const workspaceId = env.PROPERTY_PREDATOR_SMS_LIVE_WORKSPACE_ID
          ?.trim().toLowerCase() ?? '';
        const connectionId = env.PROPERTY_PREDATOR_SMS_LIVE_CONNECTION_ID
          ?.trim().toLowerCase() ?? '';
        if (!PORTAL_UUID.test(workspaceId) || !PORTAL_UUID.test(connectionId)) {
          throw new Error(
            'Twilio SMS command seam requires the exact live workspace and connection',
          );
        }
        const smsConfig = requireCutoverIdentity(
          loadDatabaseConfig('smsCommand', env),
          'DATABASE_SMS_COMMAND_URL',
          'r72_sms_command',
        );
        smsPool = createDatabasePool(smsConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(smsPool, expectedInstallationId);
        }
        await assertSmsCommandBoundaryReady(smsPool);
        smsBinding = createPgPortalSmsBindingService({
          webPool,
          smsCommandPool: smsPool,
          commandService: createPgTwilioSmsLiveCommandService({
            commandPool: smsPool,
            workspaceId,
            providerConnectionId: connectionId,
          }),
          workspaceId,
          ...(env.PROPERTY_PREDATOR_SMS_VERIFY_TEST_NUMBER?.trim()
            ? { verificationPhone: env.PROPERTY_PREDATOR_SMS_VERIFY_TEST_NUMBER.trim() }
            : {}),
          ...(env.PROPERTY_PREDATOR_SMS_VERIFY_CONTACT_ID?.trim()
            ? { verificationContactId: env.PROPERTY_PREDATOR_SMS_VERIFY_CONTACT_ID.trim() }
            : {}),
          ...(env.PROPERTY_PREDATOR_SMS_VERIFY_OWNER_USER_ID?.trim()
            ? { verificationOwnerUserId: env.PROPERTY_PREDATOR_SMS_VERIFY_OWNER_USER_ID.trim() }
            : {}),
        });
        smsReadinessPool = smsPool;
        pools.push(smsPool);
      } catch {
        await smsPool?.end().catch(() => undefined);
        smsBinding = undefined;
        smsReadinessPool = undefined;
      }
    }

    // Founder customer-email pilot. The readiness and endpoint seams run on the
    // CRM command identity because they are Lead 360 actions; the capped
    // enqueue runs on its own r72_customer_email_command identity and is
    // composed only when that boundary proves ready.
    let founderEmailPilot: PgPortalFounderEmailPilotService | undefined;
    let customerEmailCommand: CustomerEmailLiveCommandService | undefined;
    const emailWorkspaceId = env.PROPERTY_PREDATOR_CUSTOMER_EMAIL_LIVE_WORKSPACE_ID
      ?.trim().toLowerCase() ?? '';
    const emailConnectionId = env.PROPERTY_PREDATOR_CUSTOMER_EMAIL_LIVE_CONNECTION_ID
      ?.trim().toLowerCase() ?? '';
    if (env.DATABASE_CUSTOMER_EMAIL_COMMAND_URL?.trim()
        && PORTAL_UUID.test(emailWorkspaceId) && PORTAL_UUID.test(emailConnectionId)) {
      let emailPool: Pool | undefined;
      try {
        const emailConfig = requireCutoverIdentity(
          loadDatabaseConfig('customerEmailCommand', env),
          'DATABASE_CUSTOMER_EMAIL_COMMAND_URL',
          'r72_customer_email_command',
        );
        emailPool = createDatabasePool(emailConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(emailPool, expectedInstallationId);
        }
        await assertCustomerEmailCommandBoundaryReady(emailPool);
        customerEmailCommand = createPgCustomerEmailLiveCommandService({
          commandPool: emailPool,
          workspaceId: emailWorkspaceId,
          providerConnectionId: emailConnectionId,
        });
        pools.push(emailPool);
      } catch {
        await emailPool?.end().catch(() => undefined);
        customerEmailCommand = undefined;
      }
    }
    // The operator's own permission-use receipt, on the dedicated 0032
    // append-only identity. Never the CRM, web or customer-email credentials:
    // this one may write into a compliance ledger and must be able to do
    // nothing else at all.
    let permissionUseReceipts: PgPortalPermissionUseReceiptService | undefined;
    if (env.DATABASE_AFFILIATE_RECEIPT_COMMAND_URL?.trim()
        && PORTAL_UUID.test(emailWorkspaceId) && PORTAL_UUID.test(emailConnectionId)) {
      let receiptPool: Pool | undefined;
      try {
        const receiptConfig = requireCutoverIdentity(
          loadDatabaseConfig('affiliateReceiptCommand', env),
          'DATABASE_AFFILIATE_RECEIPT_COMMAND_URL',
          'r72_affiliate_receipt_command',
        );
        receiptPool = createDatabasePool(receiptConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(receiptPool, expectedInstallationId);
        }
        permissionUseReceipts = createPgPortalPermissionUseReceiptService({
          webPool,
          receiptPool,
          providerConnectionId: emailConnectionId,
          workspaceId: emailWorkspaceId,
        });
        pools.push(receiptPool);
      } catch {
        await receiptPool?.end().catch(() => undefined);
        permissionUseReceipts = undefined;
      }
    }
    // The 0065 evidence identity records the policy publication and PECR route
    // decisions the founder attests. It is composed on its own URL because it
    // may write into the compliance ledgers and must be able to do nothing
    // else: no enqueue, no content preparation, no provider, no consent.
    let founderPilotEvidencePool: Pool | undefined;
    if (env.DATABASE_FOUNDER_PILOT_EVIDENCE_COMMAND_URL?.trim()
        && PORTAL_UUID.test(emailWorkspaceId) && PORTAL_UUID.test(emailConnectionId)) {
      try {
        const evidenceConfig = requireCutoverIdentity(
          loadDatabaseConfig('founderPilotEvidenceCommand', env),
          'DATABASE_FOUNDER_PILOT_EVIDENCE_COMMAND_URL',
          'r72_founder_pilot_evidence_command',
        );
        founderPilotEvidencePool = createDatabasePool(evidenceConfig);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(
            founderPilotEvidencePool, expectedInstallationId,
          );
        }
        pools.push(founderPilotEvidencePool);
      } catch {
        await founderPilotEvidencePool?.end().catch(() => undefined);
        founderPilotEvidencePool = undefined;
      }
    }
    // Compose the founder-facing preparation seam as soon as the exact
    // connection is known. Endpoint attachment, readiness and preparation use
    // the existing CRM boundary and must not disappear merely because the
    // effectful enqueue/receipt identities are still being installed. The
    // final authorisation remains fail-closed inside the service until both
    // least-privilege send boundaries are present.
    if (PORTAL_UUID.test(emailConnectionId)) {
      founderEmailPilot = createPgPortalFounderEmailPilotService({
        webPool,
        crmCommandPool: commandPool,
        providerConnectionId: emailConnectionId,
        ...(customerEmailCommand ? { commandService: customerEmailCommand } : {}),
        ...(permissionUseReceipts ? { permissionUse: permissionUseReceipts } : {}),
        ...(founderPilotEvidencePool ? { evidencePool: founderPilotEvidencePool } : {}),
      });
    }

    let dailyOutreach: PgPortalDailyOutreachService | undefined;
    let creatorWatch: PgPortalCreatorWatchService | undefined;
    let creatorWatchReadReady = false;
    let creatorWatchCommandReady = false;
    let dailyOutreachReadinessPool: Pool | undefined;
    let dailyOutreachCommandReadinessPool: Pool | undefined;
    const dailyOutreachConfigured = Boolean(
      env.DATABASE_DAILY_OUTREACH_READ_URL?.trim()
      || env.DATABASE_DAILY_OUTREACH_COMMAND_URL?.trim(),
    );
    if (env.DATABASE_DAILY_OUTREACH_COMMAND_URL?.trim()
        && !env.DATABASE_DAILY_OUTREACH_READ_URL?.trim()) {
      throw new Error(
        'DATABASE_DAILY_OUTREACH_COMMAND_URL requires DATABASE_DAILY_OUTREACH_READ_URL',
      );
    }
    if (dailyOutreachConfigured && !propertyPredatorGrowthProfile) {
      throw new Error('Daily Outreach is forbidden outside property_predator_growth');
    }
    if (env.DATABASE_DAILY_OUTREACH_READ_URL?.trim()) {
      let outreachReadPool: Pool | undefined;
      let outreachCommandPool: Pool | undefined;
      try {
        const outreachReadConfig = requireCutoverIdentity(
          loadDatabaseConfig('dailyOutreachRead', env),
          'DATABASE_DAILY_OUTREACH_READ_URL',
          'r72_daily_outreach_read',
        );
        outreachReadPool = createDatabasePool(outreachReadConfig);
        await assertDailyOutreachReadBoundaryReady(outreachReadPool);
        if (expectedInstallationId) {
          await assertExpectedDatabaseInstallation(outreachReadPool, expectedInstallationId);
        }
        if (env.DATABASE_DAILY_OUTREACH_COMMAND_URL?.trim()) {
          const outreachCommandConfig = requireCutoverIdentity(
            loadDatabaseConfig('dailyOutreachCommand', env),
            'DATABASE_DAILY_OUTREACH_COMMAND_URL',
            'r72_daily_outreach_command',
          );
          outreachCommandPool = createDatabasePool(outreachCommandConfig);
          await assertDailyOutreachCommandBoundaryReady(outreachCommandPool);
          if (expectedInstallationId) {
            await assertExpectedDatabaseInstallation(outreachCommandPool, expectedInstallationId);
          }
        }
        dailyOutreach = createPgPortalDailyOutreachService({
          webPool,
          readPool: outreachReadPool,
          ...(outreachCommandPool ? { commandPool: outreachCommandPool } : {}),
          programmeKey: env.PROPERTY_PREDATOR_DAILY_OUTREACH_PROGRAMME_KEY?.trim()
            || 'founder_daily_linkedin',
        });
        try {
          await assertCreatorWatchReadBoundaryReady(outreachReadPool);
          let creatorCommandPool: Pool | undefined;
          if (outreachCommandPool) {
            try {
              await assertCreatorWatchCommandBoundaryReady(outreachCommandPool);
              creatorCommandPool = outreachCommandPool;
              creatorWatchCommandReady = true;
            } catch {
              creatorWatchCommandReady = false;
            }
          }
          creatorWatch = createPgPortalCreatorWatchService({
            webPool,
            readPool: outreachReadPool,
            ...(creatorCommandPool ? { commandPool: creatorCommandPool } : {}),
          });
          creatorWatchReadReady = true;
        } catch {
          creatorWatch = undefined;
          creatorWatchReadReady = false;
          creatorWatchCommandReady = false;
        }
        dailyOutreachReadinessPool = outreachReadPool;
        dailyOutreachCommandReadinessPool = outreachCommandPool;
        pools.push(outreachReadPool);
        if (outreachCommandPool) pools.push(outreachCommandPool);
      } catch {
        await Promise.allSettled([
          outreachReadPool?.end(), outreachCommandPool?.end(),
        ].filter((operation): operation is Promise<void> => Boolean(operation)));
        dailyOutreach = undefined;
        creatorWatch = undefined;
        creatorWatchReadReady = false;
        creatorWatchCommandReady = false;
        dailyOutreachReadinessPool = undefined;
        dailyOutreachCommandReadinessPool = undefined;
        // These identities are an explicit cutover declaration. Silently
        // replacing a failed authoritative boundary with the fictional portal
        // preview would make an operational outage look like a working queue.
        throw new Error('Configured Daily Outreach boundaries did not pass readiness');
      }
    }

    const ppFlowWorkspace = env.PROPERTY_PREDATOR_PILOT_WORKSPACE_ID?.trim().toLowerCase() ?? '';
    // PP follow-up email delivery (0152) composes only for its pinned workspace once the migration is applied.
    // While 0152 is pending the flow authoring below is unchanged and readiness reports email as not connected.
    let ppFollowup: PgPortalPlatform['ppFollowup'];
    // Sender protection (0156) and the stored connection as PP's sender. At 0155 every read answers "not there" and PP's
    // follow-up email is exactly as before.
    const emailProtectionLog = (line: string): void => (line.includes('"level":"warn"') ? console.warn : console.info)(line);
    const emailProtectionStore = new PgEmailProtectionStore(identityPool, { log: emailProtectionLog });
    const emailSendingVault = (() => { try { return EmailConnectionVault.fromEnv(env); } catch { return null; } })();
    // Whether this deployment lets a stored connection send at all: Connect email on and bounce handling on. Otherwise a
    // connection whose row says test or live HOLDS (never sends unguarded, never falls back to the environment sender).
    const storedSendingAllowed = env.EMAIL_CONNECT === 'enabled' && !emailBounceHandlingDisabled(env);
    let emailProtectionRef: EmailProtectionService | undefined;
    let emailConnectEligibilityRef: DatabaseEligibility | undefined;
    // The follow-ups page's view of the sender: decided without opening the saved token.
    // PP-only by design until a later stage (generic follow-up engine); not an email-connect eligibility decision.
    const ppDeliveryNow: NonNullable<PortalFlowDelivery['current']> = async () => {
      let config: Awaited<ReturnType<typeof emailProtectionStore.sendingConfig>>;
      try { config = await emailProtectionStore.sendingConfig(PP_FOLLOWUP_WORKSPACE_ID); }
      catch (error) {
        // 0156 not in this database: today's environment sender, exactly as before. Any other failure: the safe path.
        if (error instanceof EmailProtectionAbsentError) return null;
        return PP_DELIVERY_UNCHECKED;
      }
      const eligible = emailConnectEligibilityRef?.allowed(PP_FOLLOWUP_WORKSPACE_ID);
      const decision = sendingDecision(config, { allowed: storedSendingAllowed, ...(eligible === undefined ? {} : { eligible }) });
      if (decision.kind === 'env' || !config) return null;
      const mode = config.mode === 'test' ? 'test' as const : 'live' as const;
      const banner = bannerFromConfig(config, { mailer: emailProtectionRef?.mailerConfigured ?? false, allowed: storedSendingAllowed, ...(eligible === undefined ? {} : { eligible }) });
      return { status: Object.freeze({ mode, ready: true, problems: Object.freeze([]) }), testRecipients: mode === 'test' ? config.testRecipients : null,
        held: decision.kind === 'hold', banner: banner ?? (decision.kind === 'hold' ? holdBanner(decision.reason, config) : null) };
    };
    // PP-only by design until a later stage (generic follow-up engine); not an email-connect eligibility decision.
    if (ppFlowWorkspace === PP_FOLLOWUP_WORKSPACE_ID) {
      try {
        const probe = await webPool.query<{ ready: boolean }>(`/* portal.pp-followup-schema-readiness */
          SELECT to_regprocedure('app_private.pp_followup_snapshot(bytea,uuid,text)') IS NOT NULL AND to_regprocedure('app_private.pp_followup_claim(integer,integer,text[])') IS NOT NULL AS ready`);
        if (probe.rows[0]?.ready === true) {
          const { status, config } = ppMarketingConfig(env);
          ppFollowup = { queue: new PgPpFollowupQueue(identityPool), unsubscriber: new PgPpFollowupRepository(webPool, identityPool), config, status };
        }
      } catch { ppFollowup = undefined; }
    }
    const followupFlows = assetReadinessPool && contentCommandPool && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(ppFlowWorkspace)
      ? createPortalFollowupFlowService({ webPool, adapterPool: assetReadinessPool, commandPool: contentCommandPool, workspaceId: ppFlowWorkspace,
        ...(ppFollowup ? { delivery: { identityPool, status: ppFollowup.status, testRecipients: ppFollowup.config?.testRecipients ?? null, current: ppDeliveryNow } } : {}) }) : undefined;
    const seoBlog = env.SEO_BLOG_ENABLED?.trim() === 'true' && contentCommandPool
      ? createPortalSeoBlogService(contentCommandPool, env, assetReadinessPool, zernioSocialReadinessPool ? { zernioPool: zernioSocialReadinessPool } : undefined, commandPool)
      : undefined;
    // Native webinars reuse r72_content_command (like the SEO blog) and the CRM command
    // identity for the owner-triggered CRM handoff. Cloudflare Stream is optional inside it:
    // without it the pages show the exact missing settings instead of fake controls.
    const webinarConfig = loadWebinarConfig(env);
    // One bounce handler for every brand, chosen by configuration. EMAIL_BOUNCE_HANDLING=off leaves it with no sources.
    // The durable ledger (0153) runs on the identity command role; before 0153 it answers "unavailable" and nothing
    // changes. The kill switch turns it off too: with handling off nothing is refused, durable rows included.
    const emailBounceLog = (line: string): void => (line.includes('"level":"warn"') ? console.warn : console.info)(line);
    const emailBounces = new EmailBounceService({ log: emailBounceLog,
      ledger: emailBounceHandlingDisabled(env) ? null : new PgEmailBlockLedger(identityPool, { log: emailBounceLog }), config: emailBounceHandlingDisabled(env)
      ? { sources: [], blockers: [] }
      : loadEmailBounceConfig(env, { webinarSenders: webinarConfig.senders.values(),
        // Each brand's own source exists only while that brand's sending is composed: PP's needs delivery switched on and ready.
        defaults: [...(mhpEnabledForBounces(env) ? [mhpEmailBounceSourceDefault(env)] : []), ...[ppEmailBounceSourceDefault(ppFollowup?.config)].filter(source => source !== null)] }) });
    // PP's lasting stop runs for PP's own events whichever server sent the email (the environment's, or the stored
    // connection's from release 2). With neither sending, no PP event arrives and nothing changes.
    // PP-only by design until a later stage (generic follow-up engine); not an email-connect eligibility decision.
    if (ppFollowup) emailBounces.setEffects(PP_FOLLOWUP_WORKSPACE_ID, ppEmailBounceEffects(ppFollowup.unsubscriber));
    // "Connect email" (0155). Bad or missing settings never stop start-up: the page then says it isn't switched on.
    // Stored connections become bounce sources without a restart (loaded at start, about every minute, and on demand).
    const emailBounceHandling = !emailBounceHandlingDisabled(env);
    const emailConnectConfig = loadEmailConnectConfig(env, { portalBaseUrl: env.PORTAL_BASE_URL?.trim(), bounceHandling: emailBounceHandling });
    // Which businesses may connect email: the ONE place it is chosen. The database allow-list (0157), read here BEFORE
    // anything is composed with it, then on the stored-connections tick (about every 60 s; its own timer when bounce
    // handling is off). While 0157 is not applied it is exactly the static list (Property Predator only), and a first
    // read that fails composes with the static list too (never with nothing). Every consumer below takes this value.
    const emailAllowlistStore = new PgEmailConnectAllowlist(identityPool, { log: emailBounceLog });
    const emailConnectEligibility = await databaseEligibility(emailAllowlistStore, { log: emailBounceLog });
    emailConnectEligibilityRef = emailConnectEligibility;
    // The run lock has connections of its own (a fixed maximum: a business allowed after start-up needs no restart; they
    // are opened only while a run holds the lock), so a run never holds one of the shared identity connections and one
    // business's run never queues another's. createDatabasePool gives the pool its own 'error' listener; each lock client
    // gets one too (store.lock).
    const emailConnectionLockPool = createDatabasePool({ ...identityConfig, maxConnections: emailConnectionLockPoolSize() });
    pools.push(emailConnectionLockPool);
    const emailConnectionStore = new PgEmailConnectionStore(identityPool, { log: emailBounceLog, lockPool: emailConnectionLockPool, eligibility: emailConnectEligibility });
    // Loaded whenever bounce handling is on, even without a key: a stored connection that cannot be opened then answers
    // 503 (Postmark retries) instead of 404 (Postmark drops). Each source follows its stored row, not the allow-list.
    const emailConnectionSources = emailBounceHandling
      ? new EmailConnectionBounceSources({ store: emailConnectionStore, vault: emailConnectConfig.vault, service: emailBounces, log: emailBounceLog,
        eligibility: emailConnectEligibility, refreshEligibility: () => emailConnectEligibility.refresh() }) : undefined;
    let stopEmailAllowlistRefresh: (() => void) | undefined;
    if (!emailConnectionSources) {
      const timer = setInterval(() => { void emailConnectEligibility.refresh(); }, 60_000);
      timer.unref?.();
      stopEmailAllowlistRefresh = () => clearInterval(timer);
    }
    if (emailConnectionSources) emailBounces.setSourceLoader(emailConnectionSources);
    if (env.EMAIL_CONNECT !== undefined && !emailConnectConfig.enabled) console.warn(`⚠  Connect email is off: ${emailConnectConfig.problems.join(' ')}`);
    let emailConnections: EmailConnectionService | undefined;
    try {
      emailConnections = new EmailConnectionService({ config: emailConnectConfig, store: emailConnectionStore, log: emailBounceLog, eligibility: emailConnectEligibility,
        // The founder is whoever the SEO limits page lets in (the same database check), and nobody when that is not composed.
        founder: async identity => contentCommandPool ? new PgSeoLimitsService(contentCommandPool, identity, randomUUID()).allowed() : false,
        ...(emailConnectionSources ? { bounces: emailConnectionSources } : {}) });
    } catch { console.warn('⚠  Connect email could not be composed; it stays off.'); }
    // The evaluator counts only stored connections' own streams (the webhook and the hourly read feed it).
    const emailProtection = new EmailProtectionService({ store: emailProtectionStore, log: emailProtectionLog,
      founderEmail: env.EMAIL_PROTECTION_FOUNDER_EMAIL?.trim() || null, portalOrigin: emailConnectWebhookOrigin(env.PORTAL_BASE_URL?.trim()) });
    emailProtectionRef = emailProtection;
    if (env.EMAIL_CONNECT === 'enabled' && !env.EMAIL_PROTECTION_FOUNDER_EMAIL?.trim()) {
      console.warn('⚠  EMAIL_PROTECTION_FOUNDER_EMAIL is not set: email protection alerts for the founder are not emailed; they show on the Group HQ Today line and the founder page.');
    }
    if (env.EMAIL_CONNECT === 'enabled' && !storedSendingAllowed) {
      console.warn('⚠  EMAIL_BOUNCE_HANDLING is off: no stored email connection sends here; any set to test or live is held.');
    }
    if (emailBounceHandling) emailBounces.setCounter(input => emailProtection.count(input));
    const emailSending = emailConnections?.enabled ? new OwnerSendingService({ protection: emailProtectionStore, connections: emailConnectionStore,
      vault: emailConnectConfig.vault, evaluator: emailProtection, bounces: emailBounces, log: emailProtectionLog, portalOrigin: emailConnectWebhookOrigin(env.PORTAL_BASE_URL?.trim()),
      mailer: () => emailProtection.mailerConfigured, allowed: storedSendingAllowed, eligibility: emailConnectEligibility,
      founder: async identity => contentCommandPool ? new PgSeoLimitsService(contentCommandPool, identity, randomUUID()).allowed() : false }) : undefined;
    // The founder's allow-list on the founder's page (the same founder check; the database checks again).
    const emailAllowlist = emailConnections?.enabled ? new EmailConnectAllowlistService({ store: emailAllowlistStore, eligibility: emailConnectEligibility, log: emailBounceLog,
      founder: async identity => contentCommandPool ? new PgSeoLimitsService(contentCommandPool, identity, randomUUID()).allowed() : false }) : undefined;
    let webinars: PgWebinarService | undefined;
    let webinarWorker: WebinarWorker | undefined;
    let webinarStudio: StudioRelay | undefined;
    let groupHqHandoffReady = false;
    let webinarSetup: WebinarSetupInput = { database: false, config: webinarConfig, crmAvailable: true,
      databaseDetail: 'Set DATABASE_CONTENT_COMMAND_URL (the r72_content_command identity) to enable webinars.' };
    if (contentCommandPool) {
      try {
        const probe = await contentCommandPool.query<{ ready: boolean; handoff_ready: boolean }>(
          `/* portal.webinars-schema-readiness */ SELECT to_regprocedure('app_private.webinar_public_event(text)') IS NOT NULL AS ready,
            to_regprocedure('app_private.create_group_hq_delegated_session(uuid,uuid,text,bytea,bytea,bytea,bytea)') IS NOT NULL
            AND to_regprocedure('app_private.webinar_crm_handoff_workspaces()') IS NOT NULL AS handoff_ready`);
        groupHqHandoffReady = probe.rows[0]?.handoff_ready === true;
        if (probe.rows[0]?.ready === true) {
          const stream = webinarConfig.stream ? new CloudflareStreamClient(webinarConfig.stream) : null;
          webinars = new PgWebinarService({ pool: contentCommandPool, config: webinarConfig, stream,
            crm: { commands: new WebinarCrmCommands({ transactionRunner: webinarCrmRunner(commandPool) }), pool: commandPool } });
          webinarWorker = new WebinarWorker({ pool: contentCommandPool, config: webinarConfig, stream, mailer: createPostmarkMailer(),
            recipients: emailBounces.guard,
            ...(groupHqHandoffReady ? { webinars } : {}), log: (line) => console.warn(line) });
          // The studio relay needs ffmpeg with RTMPS; the probe result is shown honestly on the setup panel.
          webinarStudio = new StudioRelay({ ...webinarConfig.studio });
          // Probed even before Cloudflare is configured, so the panel reports ffmpeg from day one.
          const studioProbe = await webinarStudio.probe();
          webinarSetup = { database: true, databaseDetail: '', config: webinarConfig, crmAvailable: true, studio: studioProbe };
        } else {
          webinarSetup = { ...webinarSetup, databaseDetail: 'Migration 0146 (native webinars) is not applied to this database yet.' };
        }
      } catch {
        webinarSetup = { ...webinarSetup, databaseDetail: 'The webinar schema check failed; webinars stay off until it passes.' };
      }
    }
    // Registered brands' signed account-lifecycle receipts route by provider profile; PP's own path is untouched.
    const seoBlogZernioWebhook = seoBlog?.social === 'live' && zernioSocialReadinessPool ? createSeoBlogZernioWebhookBrands(zernioSocialReadinessPool) : undefined;
    let mhp: MhpRuntime | undefined;
    try {
      mhp = await buildMhpRuntime({ env, webPool, identityPool, commandPool,
        contentAdapterPool: assetReadinessPool, contentCommandPool, emailBounces,
        registerPool: pool => pools.push(pool) });
    } catch {
      // A separate brand's missing credentials must not replace the established
      // PP application. Its own host mount remains unavailable and fails /ready.
      console.warn('MHP member application did not compose; its host remains unavailable.');
    }
    let groupHqCrm: ReturnType<typeof createGroupHqCrmReadMount> | undefined;
    let groupHqWebinars: ReturnType<typeof createGroupHqWebinarsReadMount> | undefined;
    try {
      const groupHqConfig = loadGroupHqCrmConfig(env);
      if (groupHqConfig) {
        groupHqCrm = createGroupHqCrmReadMount(webPool, groupHqConfig);
        if (webinars && contentCommandPool) groupHqWebinars = createGroupHqWebinarsReadMount(contentCommandPool, groupHqConfig, webinarConfig);
      }
    } catch {
      // An optional founder read bridge must never unmount the customer portal.
      console.warn('Group HQ CRM read bridge is unavailable; Property Predator portal remains mounted.');
    }
    let groupHqSso: GroupHqHandoff | undefined;
    try {
      const ssoConfig = loadGroupHqSsoConfig(env);
      if (ssoConfig && groupHqHandoffReady) groupHqSso = new GroupHqHandoff(ssoConfig);
    } catch (error) {
      console.warn(`Group HQ sign-in handoff is not configured correctly; password sign-in remains available. ${error instanceof Error ? error.message : ''}`.trim());
    }
    let groupHqInboxCrm: ReturnType<typeof createGroupHqInboxCrmMount> | undefined;
    let stopStaffEmailSweep: (() => void) | undefined;
    let inboxConfig: InboxCrmConfig | undefined, inboxConfigFailed = false;
    try { inboxConfig = loadInboxCrmConfig(env); } catch { inboxConfigFailed = true; }
    // LeadRelay → CRM feed: writes as the brand's Group HQ inbox owner on the CRM command identity, exactly like the
    // inbox bridge. Inert unless LEADRELAY_CRM_FEED=enabled; a bad setting is logged once and never stops start-up.
    const leadrelayFeed = composeLeadRelayCrmFeed({ env, inbox: inboxConfig, runner: createInboxCrmRunner(commandPool),
      log: line => (line.includes('"level":"warn"') || line.startsWith('LeadRelay CRM feed is off') ? console.warn : console.info)(line) });
    try {
      if (inboxConfigFailed) throw new Error('Inbox command configuration is invalid');
      // Named staff (0160): the in-process test transport, when enabled. Staff email (0161): a sender bound to the brand's
      // own email connection goes through StaffEmailTransport, only when GHQ_STAFF_EMAIL is 'stub' or 'live' (default off:
      // such messages stay visibly queued) and only for GHQ_STAFF_EMAIL_BRANDS (default kp).
      const staffTransport: StaffMessageTransport[] = env.GHQ_STAFF_TEST_TRANSPORT === 'enabled' ? [new RecordingTestTransport()] : [];
      if (inboxConfig) {
        const mode = staffEmailMode(env), brands = staffEmailBrands(env);
        const workspaces = Object.fromEntries(Object.entries(inboxConfig.scopes).map(([brand, scope]) => [brand, scope.workspaceId]));
        const staffEmail = new StaffEmailTransport({ pool: commandPool, protection: emailProtectionStore, vault: emailSendingVault,
          provider: mode === 'live' ? new PostmarkStaffEmailProvider() : mode === 'stub' ? new StubStaffEmailProvider() : null,
          brands, workspaces, allowed: storedSendingAllowed, eligible: workspaceId => emailConnectEligibility.allowed(workspaceId),
          log: line => console.info(line) });
        staffTransport.push(staffEmail);
        // 0162: a bounce, complaint or provider unsubscribe on a stored connection's transactional stream, authenticated by
        // that connection's own webhook, reaches the staff message it names (whatever the mode: mail already sent still bounces).
        if (emailBounceHandling) emailBounces.setStaffBounces({ stream: STAFF_EMAIL_STREAM, record: input => staffEmail.recordBounce(input) });
        // 0164: a customer's reply that Postmark's inbound webhook posts to a stored connection's own address (the same
        // authenticated source) reaches the staff timeline when it names one of that brand's staff emails. It sends nothing.
        if (emailBounceHandling) emailBounces.setStaffInbound({ record: input => staffEmail.receive(input.workspaceId, input.payload, input.rawBody) });
        if (mode !== 'off') {
          const sweep = (): void => { for (const brand of brands) if (workspaces[brand]) void staffEmail.sweep(workspaces[brand]!).catch(() => undefined); };
          const timer = setInterval(sweep, 60_000);
          timer.unref?.();
          stopStaffEmailSweep = () => clearInterval(timer);
          console.info(`Group HQ staff email: ${mode} for ${brands.join(', ') || 'no brand'}.`);
        }
        groupHqInboxCrm = createGroupHqInboxCrmMount(webPool, commandPool, inboxConfig, { leadrelayFeed, emailProtection, staffTransport });
      }
    } catch {
      console.warn('Group HQ inbox command bridge is unavailable; customer workspaces remain mounted.');
    }
    const auth = new PgPortalAuthService({ readPool: webPool, commandPool: identityPool });
    const crm = createPgPortalCrmService({
      webPool,
      commandPool,
      cursorSecret: env.SESSION_SECRET?.trim() ?? '',
    });
    let operator: PgPortalPlatform['operator'];
    try {
      const operatorConfig = loadOperatorConfig(env);
      // Delegated sessions need 0147; durable OAuth state needs 0148. Without 0148 only the static token works.
      if (operatorConfig && groupHqHandoffReady) {
        const oauthProbe = operatorConfig.oauthSecret ? await identityPool.query<{ ready: boolean }>(
          `/* operator.oauth-schema-readiness */ SELECT to_regprocedure('app_private.operator_oauth_resolve(bytea,timestamptz)') IS NOT NULL AS ready`) : null;
        const store = oauthProbe?.rows[0]?.ready === true ? new PgOperatorOAuthStore(identityPool) : undefined;
        const sessions = new OperatorSessions(operatorConfig, { pp: auth, mhp: mhp?.auth });
        operator = { config: operatorConfig, ...(store ? { store } : {}),
          tools: createOperatorTools({ sessions, crm, webinars, writes: operatorConfig.writes,
            followups: { sequences: mhp?.sequences, ownerEmails: mhp?.ownerEmail, ppFlows: followupFlows,
              links: { ppOrigin: env.PORTAL_BASE_URL?.trim().replace(/\/+$/, '') || null, mhpOrigin: MHP_AUTH_ORIGIN } },
            log: (line: string) => console.warn(line) }) };
      } else if (operatorConfig) {
        console.warn('Operator API stays off until migration 0147 (delegated sessions) is applied.');
      }
    } catch (error) {
      console.warn(`Operator API is not configured correctly and stays off. ${error instanceof Error ? error.message : ''}`.trim());
    }
    // Module kits: a land kit buyer is registered for its webinar replay (the webinar service sends the access
    // email), and every kit is recorded in the MHP CRM through the operator's own idempotent create-lead tool.
    let mhpKitJobs: PgPortalPlatform['mhpKitJobs'];
    if (mhp?.kits) {
      const service = webinars;
      const tools = operator?.config.writes ? operator.tools : undefined;
      let wonStage: string | null = null;
      mhpKitJobs = {
        ...(service ? { replay: async (publicKey: string, email: string, name: string) => {
          const result = await service.register(publicKey, { email, name: name.slice(0, 120) || email.split('@')[0]!.slice(0, 120), answers: {}, marketing: false,
            consent: { source: 'kit-purchase', serviceNotice: 'Included with the Land Gap Kit: the replay of this masterclass.' }, attribution: { source: 'kit-purchase' } });
          if (result.outcome !== 'created' && result.outcome !== 'existing') throw new Error(`Replay registration ${result.outcome}`);
        } } : {}),
        ...(tools ? { crm: async (input: { key: string; email: string; name: string; title: string; note: string }) => {
          if (!wonStage) {
            const pipeline = await tools.callTool('crm_pipeline', { brand: 'mhp' }) as { stages?: { id: string; name?: string; stageType?: string; isClosed?: boolean }[] } | null;
            const stages = pipeline?.stages ?? [];
            wonStage = stages.find(st => st.stageType === 'won')?.id
              ?? stages.find(st => /\b(won|completed|customer|paid|sale)\b/i.test(st.name ?? ''))?.id ?? null;
            if (!wonStage) throw new Error('The MHP CRM has no won stage');
          }
          await tools.callTool('crm_create_lead', { brand: 'mhp', commandKey: input.key, displayName: input.name.slice(0, 200), email: input.email,
            opportunityTitle: input.title, stageId: wonStage, taskTitle: input.note });
        } } : {}),
      };
    }
    let closed = false;
    return {
      mhpKitJobs,
      groupHqCrm,
      groupHqInboxCrm,
      leadrelayFeed,
      groupHqWebinars,
      groupHqSso,
      operator,
      mhp,
      emailBounces,
      emailBounceHandling,
      emailConnections,
      emailConnectionSources,
      emailProtection,
      emailProtectionStore,
      emailSendingVault,
      storedSendingAllowed,
      ...(emailSending ? { emailSending } : {}),
      emailConnectEligibility,
      ...(emailAllowlist ? { emailAllowlist } : {}),
      ...(stopEmailAllowlistRefresh ? { stopEmailAllowlistRefresh } : {}),
      auth,
      abuse,
      crm,
      financeDrafts: createPgFinanceDraftsService({ webPool, commandPool, secret: env.SESSION_SECRET?.trim() ?? '' }),
      investors: new InvestorService(webPool, identityPool, commandPool),
      investorMail: new InvestorMailService(webPool,identityPool,investorMailVault(env),investorOAuthConfig(env),env.INVESTOR_MAIL_DELIVERY_ENABLED==='true'),
      journeys: createPgPortalJourneyManagerService({ webPool, commandPool }),
      operatorActions: createPgPortalOperatorActionCentreService({
        webPool,
        commandPool,
        environment: env.NODE_ENV?.trim() === 'production' ? 'production' : 'test',
      }),
      companyContent,
      followupFlows,
      ppFollowup,
      seoBlog,
      releasedSeoMedia: new PgSeoBlogReleasedMediaReader(webPool),
      seoBlogZernioWebhook,
      seoBlogVaultReady: Boolean(SeoBlogCredentialVault.fromEnv(env)),
      webinars,
      webinarWorker,
      webinarStudio,
      webinarSetup,
      companyAssets,
      companyContentSync,
      companyContentReview,
      brandBrain,
      campaignDrafts: companyContent && brandBrain ? campaignDrafts : undefined,
      publicSocial,
      zernioSocial,
      zernioMessaging,
      zernioCalendar,
      dailyOutreach,
      creatorWatch,
      inbox: createPgPortalInboxReadBoundary(webPool),
      inboxCommands: createPgPortalConversionInboxCommandService({ webPool, commandPool }),
      inboxOperations: createPgPortalConversionInboxOperationsService({
        webPool,
        crmCommandPool: commandPool,
      }),
      liveChannelTruth: createPgPortalLiveChannelTruthService({ webPool }),
      liveChannelPause: createPgPortalLiveChannelPauseService({
        webPool,
        crmCommandPool: commandPool,
      }),
      // Session-scoped like the other CRM commands: the workspace comes
      // from the resolved principal, and 0063 narrows the act to an active
      // owner or admin of that workspace.
      contactPermission: createPgPortalContactPermissionService({
        webPool,
        crmCommandPool: commandPool,
      }),
      campaignMachine: createPgPortalCampaignMachineService({ webPool }),
      ownedSeedCampaign,
      ownedSeedMessages,
      ownedSocialBinding,
      smsBinding,
      founderEmailPilot,
      customerEmailCommand,
      founderPilotEvidenceBound: founderPilotEvidencePool !== undefined,
      async assertReady(): Promise<void> {
        await Promise.all([
          assertRuntimeSchemaCurrent(webPool),
          ...(expectedInstallationId
            ? [
                assertExpectedDatabaseInstallation(webPool, expectedInstallationId),
                assertExpectedDatabaseInstallation(identityPool, expectedInstallationId),
                assertExpectedDatabaseInstallation(commandPool, expectedInstallationId),
                assertExpectedDatabaseInstallation(abusePool, expectedInstallationId),
                ...(contentReadinessPool
                  ? [assertExpectedDatabaseInstallation(contentReadinessPool, expectedInstallationId)]
                  : []),
                ...(assetReadinessPool
                  ? [assertExpectedDatabaseInstallation(assetReadinessPool, expectedInstallationId)]
                  : []),
                ...(publicSocialReadinessPool
                  ? [assertExpectedDatabaseInstallation(publicSocialReadinessPool, expectedInstallationId)]
                  : []),
                ...(ownedSeedCampaignReadinessPool
                  ? [assertExpectedDatabaseInstallation(ownedSeedCampaignReadinessPool, expectedInstallationId)]
                  : []),
                ...(ownedSeedMessageReadinessPool
                  ? [assertExpectedDatabaseInstallation(ownedSeedMessageReadinessPool, expectedInstallationId)]
                  : []),
                ...(dailyOutreachReadinessPool
                  ? [assertExpectedDatabaseInstallation(dailyOutreachReadinessPool, expectedInstallationId)]
                  : []),
                ...(dailyOutreachCommandReadinessPool
                  ? [assertExpectedDatabaseInstallation(dailyOutreachCommandReadinessPool, expectedInstallationId)]
                  : []),
              ]
            : []),
          identityPool.query('/* portal.identity-runtime-readiness */ SELECT 1'),
          commandPool.query('/* portal.crm-runtime-readiness */ SELECT 1'),
          abuse.assertReady(),
          ...(contentReadinessPool
            ? [contentReadinessPool.query('/* portal.content-runtime-readiness */ SELECT 1')]
            : []),
          ...(assetReadinessPool && contentCommandPool
            ? [
                assertCompanyAssetRoleCapabilities(assetReadinessPool, contentCommandPool),
                ...(brandBrain ? [assertBrandBrainRoleCapabilities(assetReadinessPool)] : []),
              ]
            : []),
          ...(publicSocialReadinessPool
            ? [publicSocialReadinessPool.query(
                `/* portal.public-social-runtime-readiness */
                 SELECT app_private.public_social_campaign_boundary_ready() AS ready`,
              ).then((result) => {
                if (result.rows.length !== 1 || result.rows[0]?.ready !== true) {
                  throw new Error('Public-social TEST boundary is not ready');
                }
              })]
            : []),
          ...(ownedSeedCampaignCore ? [ownedSeedCampaignCore.assertReady()] : []),
          ...(ownedSeedMessageCore ? [ownedSeedMessageCore.assertReady()] : []),
          ...(ownedSocialReadinessPool
            ? [assertOwnedPublicSocialCommandBoundaryReady(ownedSocialReadinessPool)]
            : []),
          ...(zernioSocialReadinessPool
            ? [assertZernioSocialCommandBoundaryReady(zernioSocialReadinessPool)]
            : []),
          ...(smsReadinessPool ? [assertSmsCommandBoundaryReady(smsReadinessPool)] : []),
          ...(dailyOutreachReadinessPool
            ? [assertDailyOutreachReadBoundaryReady(dailyOutreachReadinessPool)] : []),
          ...(dailyOutreachCommandReadinessPool
            ? [assertDailyOutreachCommandBoundaryReady(dailyOutreachCommandReadinessPool)] : []),
          ...(creatorWatchReadReady && dailyOutreachReadinessPool
            ? [assertCreatorWatchReadBoundaryReady(dailyOutreachReadinessPool)] : []),
          ...(creatorWatchCommandReady && dailyOutreachCommandReadinessPool
            ? [assertCreatorWatchCommandBoundaryReady(dailyOutreachCommandReadinessPool)] : []),
        ]);
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        stopStaffEmailSweep?.();
        await Promise.all(pools.map((pool) => pool.end()));
      },
    };
  } catch (error) {
    await Promise.allSettled(pools.map((pool) => pool.end()));
    throw error;
  }
}
