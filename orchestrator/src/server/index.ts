/**
 * Boot the Stripe backend. The ONLY module that imports the real `stripe` SDK
 * and touches the filesystem/process — everything else is injected + tested.
 *
 *   npm run serve            # needs STRIPE_SECRET_KEY (test key) in .env
 *
 * On an accepted intake it spawns the pipeline detached (`tsx cli.ts --input …`),
 * so the HTTP response returns immediately while the 72-hour build runs.
 */

import { createOperatorMount } from '../operator/mount.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Intake } from '../types.js';
import {
  loadPortalAbuseRuntimeConfig,
  loadStripeConfig,
  portalProvisioningEnabled,
  type PortalAbuseRuntimeConfig,
} from './config.js';
import { fileOrderStore, type Order } from './orders.js';
import { fileSubscriptionStore } from './subscriptions.js';
import { createApp, type AppDeps, type MarketingHooks } from './app.js';
import { createMhpMount, unavailableMhpMount } from '../mhp/mount.js';
import { centralContentOrigin, composeCentralContentMount } from '../portal/central-content-mount.js';
import { createMhpAuthMount } from '../mhp/auth-router.js';
import { MHP_AUTH_ORIGIN, MHP_SESSION_COOKIE } from '../mhp/auth-service.js';
import { MARTIN_HOWARD_PROPERTY_PROFILE } from '../portal/product-profile.js';
import { authorizeMhpMemberRoute } from '../mhp/member-service.js';
import { startMhpScheduleReconciler } from '../mhp/schedule-reconciler.js';
import { startMhpWindowCloser } from '../mhp/window-closer.js';
import { startMhpPurchaseWelcomes } from '../mhp/purchase-welcome.js';
import { startMhpKitJobs } from '../mhp/kit-service.js';
import { createMhpMarketingSender, startMhpMarketingDispatcher } from '../mhp/marketing-mail.js';
import { createPostmarkBounceWebhook } from '../email-bounces/webhook.js';
import { createPpPostmarkSender } from '../pp-followup/mail.js';
import { startPpFollowupDelivery } from '../pp-followup/delivery.js';
import { resolveSendingPlan } from '../email-protection/sending.js';
import { PP_MARKETING_DEFAULT_LINK } from '../pp-followup/config.js';
import { PP_FOLLOWUP_WORKSPACE_ID } from '../pp-followup/repository.js';
import { makeStripe } from './stripe-client.js';
import { createSubscriptionCheckout, createBillingPortalUrl, type StripeLike } from './stripe.js';
import { ensureCatalogPrices, ensurePlanPrices, type StripeCatalogLike } from './catalog.js';
import type { StripeConfig } from './config.js';
import { makeBrevo } from '../email/brevo.js';
import { buildPortalDeps, buildPostgresPortalDeps, type PortalBundle } from '../portal/provision.js';
import type { PortalDeps } from '../portal/router.js';
import { loginEmail } from '../portal/emails.js';
import { makePostmark } from '../email/postmark.js';
import type { BuildEntitlement } from './entitlements.js';
import { customerOutboundMessagingEnabled, runtimeSafetyPolicy, subscriptionCheckoutBlockers } from './readiness.js';
import { canonicalIntake } from '../intake/canonical.js';
import { buildPgPortalPlatform, postgresPortalEnabled, type PgPortalPlatform } from '../portal/postgres-platform.js';
import { resolvePortalProductProfile } from '../portal/product-profile.js';
import {
  composePropertyPredatorSso,
} from '../portal/property-predator-sso.js';
import {
  createCustomerEmailWebhookCommandDatabasePool,
  createExternalEventCommandDatabasePool,
  createMailgunWebhookCommandDatabasePool,
  createWebhookDatabasePool,
  createZernioInboundWebhookCommandDatabasePool,
} from '../db/pool.js';
import { assertExpectedDatabaseInstallation } from '../db/installation-identity.js';
import { assertRuntimeSchemaCurrent } from '../db/runtime-readiness.js';
import {
  PgPropertyPredatorGrowthEventProjector,
  PgPropertyPredatorJourneyRuntime,
  PgPropertyPredatorExternalEventShadowService,
  PropertyPredatorRuntimeEventStore,
  assertPgPropertyPredatorGrowthEventProjectorReady,
  assertPgPropertyPredatorJourneyRuntimeReady,
  assertPgPropertyPredatorExternalEventShadowStoreReady,
  createPropertyPredatorExternalEventHandler,
  loadPropertyPredatorExternalEventConfig,
  type PropertyPredatorExternalEventBridgeMount,
} from '../integrations/external-events/index.js';
import {
  MailgunWebhookIngressService,
  PgMailgunWebhookRepository,
} from '../mailgun-webhook-pg/index.js';
import { assertPgMailgunWebhookIngressReady } from '../integrations/mailgun-webhook/readiness.js';
import { loadCustomerEmailSignedReceiptConfig } from '../integrations/mailgun-webhook/customer-email-receipts.js';
import {
  createPropertyPredatorMailgunWebhookHandler,
  loadPropertyPredatorMailgunWebhookConfig,
  type PropertyPredatorMailgunWebhookMount,
} from '../integrations/mailgun-webhook/router.js';
import {
  assertCustomerEmailWebhookBoundaryReady,
  PgCustomerEmailSignedReceiptProjector,
} from '../customer-email-live-pg/index.js';
import {
  PropertyPredatorMailgunInboundIngressService,
  PgPropertyPredatorMailgunInboundRepository,
} from '../property-predator-mailgun-inbound-pg/index.js';
import {
  assertPgPropertyPredatorMailgunInboundReady,
  createPropertyPredatorMailgunInboundHandler,
  loadPropertyPredatorMailgunInboundConfig,
  type PropertyPredatorMailgunInboundMount,
} from '../integrations/mailgun-inbound/index.js';
import { propertyPredatorDarkProductionBlockers } from '../ops/property-predator-dark-production.js';
import { createCachedRuntimeReadinessProbe } from '../ops/runtime-readiness-cache.js';
import { createPortalRequestContextResolver } from '../portal/request-context.js';
import { createSafeTelemetryLogger } from '../ops/safe-telemetry.js';
import { composePropertyPredatorSimulatedInbound } from '../integrations/simulated-inbound/composition.js';
import { composePropertyPredatorProviderIngress } from '../integrations/provider-ingress/index.js';
import {
  composePropertyPredatorZernioAccountWebhook,
} from '../integrations/zernio-account-webhook/router.js';
import {
  PROPERTY_PREDATOR_ZERNIO_INBOUND_PATH,
  PropertyPredatorZernioInboundIngress,
  createPropertyPredatorZernioInboundHandler,
  loadPropertyPredatorZernioInboundConfig,
  type PropertyPredatorZernioInboundMount,
} from '../integrations/zernio-inbound/index.js';
import {
  PgZernioInboundRepository,
  assertZernioInboundCommandBoundaryReady,
  createZernioInboundWebhookCredential,
} from '../zernio-inbound-pg/index.js';
import {
  createPropertyPredatorApprovedResourceTransport,
} from '../company-content-adapter/property-predator-resources.js';
import {
  loadPropertyPredatorContentSyncSourceConfig,
} from '../portal/company-content-sync-pg-service.js';
import {
  createPropertyPredatorApprovedSocialMediaGateway,
  loadApprovedSocialMediaSigningConfig,
} from '../public-social-outbound/approved-social-media-gateway.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORCH_ROOT = path.resolve(HERE, '../..');
const CLI = path.join(ORCH_ROOT, 'src', 'cli.ts');
const SERVICE_TELEMETRY = createSafeTelemetryLogger({ service: 'relaunch72-server' });

/** Persist the accepted intake + immutable paid scope, then spawn the build. */
function createKick(intakeDir: string, opts: { mockOnly: boolean; maxConcurrent: number }) {
  let activeBuilds = 0;
  return function kickPipeline(intake: Intake, order: Order, entitlement: BuildEntitlement): string {
    if (activeBuilds >= opts.maxConcurrent) throw new Error('test build concurrency limit reached; try again after a current build finishes');
    const safeIntake = canonicalIntake(intake);
    fs.mkdirSync(intakeDir, { recursive: true });
    const ref = `${order.session_id}-${Date.now()}`;
    const file = path.join(intakeDir, `${ref}.json`);
    fs.writeFileSync(file, JSON.stringify(safeIntake, null, 2), 'utf8');
    const jobFile = path.join(intakeDir, `${ref}.job.json`);
    fs.writeFileSync(jobFile, JSON.stringify({
      version: 1,
      created_at: new Date().toISOString(),
      stripe_session_id: order.session_id,
      product: entitlement.product,
      through: entitlement.through,
      portal_access: entitlement.portalAccess,
      manual_fulfilment: entitlement.manualFulfilment,
      execution_mode: opts.mockOnly ? 'mock' : 'live',
      intake_file: file,
    }, null, 2), 'utf8');
    // This id is generated independently of the Stripe session and filesystem
    // reference, so service logs can correlate the child lifecycle without
    // exposing payment/customer identifiers.
    const correlationId = SERVICE_TELEMETRY.nextCorrelationId();
    SERVICE_TELEMETRY.emit('info', 'pipeline.accepted', { correlationId });
    // Pipeline output can contain intake/customer content and provider-authored
    // error text. The service log records only the safe correlated lifecycle;
    // detailed build evidence remains in the protected run artifacts.
    activeBuilds += 1;
    const args = ['tsx', CLI, '--input', file, '--through', entitlement.through, ...(opts.mockOnly ? ['--mock'] : [])];
    const child = spawn('npx', args, { cwd: ORCH_ROOT, detached: true, stdio: 'ignore' });
    let released = false;
    const release = (): void => { if (!released) { released = true; activeBuilds -= 1; } };
    child.on('error', (error) => {
      release();
      SERVICE_TELEMETRY.emit('error', 'pipeline.start_failed', { correlationId, error });
    });
    child.on('exit', () => {
      release();
      SERVICE_TELEMETRY.emit('info', 'pipeline.exited', { correlationId });
    });
    child.unref();
    return file;
  };
}

/** A never-called Stripe stand-in for when no key is set — routes 503 before touching it. */
function unconfiguredStripe(): StripeLike {
  const nope = (): never => { throw new Error('Stripe not configured'); };
  return { checkout: { sessions: { create: nope } }, webhooks: { constructEvent: nope } };
}

/**
 * Fill any unset price IDs by provisioning the catalog from the key — so the
 * founder sets only STRIPE_SECRET_KEY, no STRIPE_PRICE_* vars. Runs after the
 * server is already listening so a slow/failed Stripe call never blocks /health.
 */
async function ensurePrices(stripe: StripeLike, cfg: StripeConfig): Promise<void> {
  try {
    const { priceIds, provisioned, created, reused } = await ensureCatalogPrices(
      stripe as unknown as StripeCatalogLike, cfg.priceIds, 'usd');
    if (provisioned) {
      Object.assign(cfg.priceIds, priceIds);
      console.log(`Catalog ready — ${created.length} created, ${reused.length} reused.`);
    }
  } catch (e) {
    SERVICE_TELEMETRY.emit('warn', 'stripe.catalog.provision_failed', { error: e });
  }
  if (cfg.platformSubscriptionsEnabled) {
    try {
      const { priceIds, provisioned, created, reused } = await ensurePlanPrices(
        stripe as unknown as StripeCatalogLike, cfg.planIds, 'usd');
      if (provisioned) {
        Object.assign(cfg.planIds, priceIds);
        console.log(`Preview plans ready — ${created.length} created, ${reused.length} reused.`);
      }
    } catch (e) {
      SERVICE_TELEMETRY.emit('warn', 'stripe.plan_catalog.provision_failed', { error: e });
    }
  }
}

/**
 * Build the Brevo marketing hooks from env, or undefined if Brevo isn't set.
 * BREVO_LIST_LEADS / BREVO_LIST_CUSTOMERS are the numeric Brevo list IDs whose
 * automations run the nurture / onboarding sequences.
 */
function makeMarketing(): MarketingHooks | undefined {
  const key = process.env.BREVO_API_KEY?.trim();
  if (!key) return undefined;
  const brevo = makeBrevo(key);
  const leads = Number(process.env.BREVO_LIST_LEADS) || undefined;
  const customers = Number(process.env.BREVO_LIST_CUSTOMERS) || undefined;
  return {
    onLead: (email, firstName) => brevo.upsertContact({ email, firstName, listIds: leads ? [leads] : [], attributes: { SOURCE: 'scorecard' } }),
    onCustomer: (order) => brevo.upsertContact({ email: order.email!, listIds: customers ? [customers] : [], attributes: { TIER: order.tier, R72_STATUS: order.status } }),
  };
}

async function main(): Promise<void> {
  const cfg = loadStripeConfig();
  const serviceReadinessBlockers = propertyPredatorDarkProductionBlockers(process.env);
  if (serviceReadinessBlockers.length > 0) {
    // For the controlled production profile, an injected effect credential or
    // loosened switch must stop the process before any SDK/client can perform
    // startup work. Readiness alone is too late for an irreversible rail.
    throw new Error('Property Predator production safety policy did not pass');
  }
  // Start regardless of config so the host's health check passes; checkout/webhook
  // return 503 until a key is added. Crash-on-missing-secret breaks cloud deploys.
  if (!cfg.secretKey) {
    console.warn('⚠  STRIPE_SECRET_KEY not set — starting UNCONFIGURED: /health is up, but checkout & webhook 503 until you add a key (see docs/deploy-render.md).');
  }
  const stripe = cfg.secretKey ? (makeStripe(cfg.secretKey) as unknown as StripeLike) : unconfiguredStripe();
  const externalEventConfig = loadPropertyPredatorExternalEventConfig(process.env);
  if ((process.env.PROPERTY_PREDATOR_SIGNUP_EVENTS_KEY_ID || process.env.PROPERTY_PREDATOR_SIGNUP_EVENTS_HMAC_SECRET_BASE64URL)
      && !externalEventConfig.signupBinding) console.warn('Property Predator signup-event credential did not compose.');
  let externalEventCommandPool:
    ReturnType<typeof createExternalEventCommandDatabasePool> | undefined;
  let externalEventWebhookPool:
    ReturnType<typeof createWebhookDatabasePool> | undefined;
  let propertyPredatorExternalEvents: PropertyPredatorExternalEventBridgeMount = Object.freeze({
    enabled: externalEventConfig.enabled,
    ready: false,
    blockers: externalEventConfig.blockers,
  });
  if (externalEventConfig.enabled
      && externalEventConfig.configurationReady
      && externalEventConfig.binding) {
    try {
      // An explicitly enabled bridge may never fall back to a generic local or
      // owner database credential. The pool itself verifies current_user on
      // every new physical connection before it can be checked out.
      if (!process.env.DATABASE_EXTERNAL_EVENT_COMMAND_URL?.trim()) {
        throw new Error('dedicated external-event command database identity is required');
      }
      if (!process.env.DATABASE_WEBHOOK_URL?.trim()) {
        throw new Error('dedicated webhook projection database identity is required');
      }
      externalEventCommandPool = createExternalEventCommandDatabasePool(process.env);
      externalEventWebhookPool = createWebhookDatabasePool(process.env);
      await Promise.all([
        assertPgPropertyPredatorExternalEventShadowStoreReady(externalEventCommandPool),
        assertPgPropertyPredatorGrowthEventProjectorReady(externalEventWebhookPool),
        assertPgPropertyPredatorJourneyRuntimeReady(
          externalEventWebhookPool,
          externalEventConfig.binding.workspaceId,
        ),
      ]);
      const receiptStore = new PgPropertyPredatorExternalEventShadowService({
        commandPool: externalEventCommandPool,
        workspaceId: externalEventConfig.binding.workspaceId,
      });
      const growthProjector = new PgPropertyPredatorGrowthEventProjector({
        webhookPool: externalEventWebhookPool,
        workspaceId: externalEventConfig.binding.workspaceId,
      });
      const journeyRuntime = new PgPropertyPredatorJourneyRuntime({
        webhookPool: externalEventWebhookPool,
        workspaceId: externalEventConfig.binding.workspaceId,
      });
      const store = new PropertyPredatorRuntimeEventStore({
        receiptStore,
        growthProjector,
        journeyRuntime,
      });
      const runtimeHealth: {
        ready: boolean;
        blockers: readonly string[];
      } = {
        ready: true,
        blockers: Object.freeze([]),
      };
      const handle = createPropertyPredatorExternalEventHandler({
        production: externalEventConfig.production,
        trustedProxyAddresses: externalEventConfig.trustedProxyAddresses,
        trustRenderProxy: externalEventConfig.renderProxyTrusted,
        bindings: [{
          keyId: externalEventConfig.binding.keyId,
          sharedSecret: externalEventConfig.binding.sharedSecret,
          store,
        }, ...(externalEventConfig.signupBinding ? [{
          keyId: externalEventConfig.signupBinding.keyId,
          sharedSecret: externalEventConfig.signupBinding.sharedSecret,
          store,
          allowedTypes: ['identity.account.created', 'affiliate.referral.attributed'] as const,
        }] : [])],
        onRuntimeAvailable: () => {
          runtimeHealth.ready = true;
          runtimeHealth.blockers = Object.freeze([]);
        },
        onRuntimeUnavailable: () => {
          runtimeHealth.ready = false;
          runtimeHealth.blockers = Object.freeze([
            'Property Predator external-event runtime failed its latest projection',
          ]);
        },
      });
      propertyPredatorExternalEvents = Object.freeze({
        enabled: true,
        get ready() { return runtimeHealth.ready; },
        get blockers() { return runtimeHealth.blockers; },
        handle,
      });
      console.log('Property Predator external-event journey runtime is ready.');
    } catch {
      await Promise.allSettled([
        externalEventCommandPool?.end(),
        externalEventWebhookPool?.end(),
      ]);
      externalEventCommandPool = undefined;
      externalEventWebhookPool = undefined;
      propertyPredatorExternalEvents = Object.freeze({
        enabled: true,
        ready: false,
        blockers: Object.freeze([
          'Property Predator external-event runtime did not pass protected readiness',
        ]),
      });
      console.warn('⚠  Property Predator external-event runtime unavailable; protected readiness failed.');
    }
  } else if (externalEventConfig.enabled) {
    console.warn(`⚠  Property Predator external-event bridge unavailable: ${externalEventConfig.blockers.join('; ')}`);
  }

  const mailgunWebhookConfig = loadPropertyPredatorMailgunWebhookConfig(process.env);
  const customerEmailReceiptConfig = loadCustomerEmailSignedReceiptConfig(process.env);
  const mailgunWebhookEnabled = mailgunWebhookConfig.enabled
    || customerEmailReceiptConfig.enabled;
  const mailgunWebhookBlockers = Object.freeze([
    ...mailgunWebhookConfig.blockers,
    ...customerEmailReceiptConfig.blockers,
  ]);
  let mailgunWebhookPool:
    ReturnType<typeof createMailgunWebhookCommandDatabasePool> | undefined;
  let customerEmailWebhookPool:
    ReturnType<typeof createCustomerEmailWebhookCommandDatabasePool> | undefined;
  let propertyPredatorMailgunWebhook: PropertyPredatorMailgunWebhookMount = Object.freeze({
    enabled: mailgunWebhookEnabled,
    ready: false,
    blockers: mailgunWebhookBlockers,
  });
  if (mailgunWebhookConfig.enabled
      && mailgunWebhookConfig.configurationReady
      && mailgunWebhookConfig.workspaceId
      && mailgunWebhookConfig.providerConnectionId
      && mailgunWebhookConfig.signingKey
      && (!customerEmailReceiptConfig.enabled
        || (customerEmailReceiptConfig.configurationReady
          && customerEmailReceiptConfig.workspaceId
          && customerEmailReceiptConfig.providerConnectionId))) {
    try {
      mailgunWebhookPool = createMailgunWebhookCommandDatabasePool(process.env);
      await assertPgMailgunWebhookIngressReady(
        mailgunWebhookPool,
        mailgunWebhookConfig.workspaceId,
        mailgunWebhookConfig.providerConnectionId,
        process.env.PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID?.trim() ?? '',
      );
      const repository = new PgMailgunWebhookRepository({
        commandPool: mailgunWebhookPool,
        workspaceId: mailgunWebhookConfig.workspaceId,
        providerConnectionId: mailgunWebhookConfig.providerConnectionId,
      });
      let signedReceiptProjector: PgCustomerEmailSignedReceiptProjector | undefined;
      if (customerEmailReceiptConfig.enabled
          && customerEmailReceiptConfig.workspaceId
          && customerEmailReceiptConfig.providerConnectionId) {
        customerEmailWebhookPool = createCustomerEmailWebhookCommandDatabasePool(process.env);
        await assertRuntimeSchemaCurrent(customerEmailWebhookPool);
        await assertExpectedDatabaseInstallation(
          customerEmailWebhookPool,
          process.env.PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID?.trim(),
        );
        await assertCustomerEmailWebhookBoundaryReady(customerEmailWebhookPool);
        signedReceiptProjector = new PgCustomerEmailSignedReceiptProjector({
          commandPool: customerEmailWebhookPool,
          workspaceId: customerEmailReceiptConfig.workspaceId,
          providerConnectionId: customerEmailReceiptConfig.providerConnectionId,
        });
      }
      const ingress = new MailgunWebhookIngressService({
        repository,
        signingKey: mailgunWebhookConfig.signingKey,
        ...(signedReceiptProjector ? { signedReceiptProjector } : {}),
      });
      propertyPredatorMailgunWebhook = Object.freeze({
        enabled: true,
        ready: true,
        blockers: Object.freeze([]),
        handle: createPropertyPredatorMailgunWebhookHandler(ingress),
      });
      console.log(customerEmailReceiptConfig.enabled
        ? 'Signed Mailgun delivery-evidence and customer-email receipt ingress is ready.'
        : 'Signed Mailgun delivery-evidence ingress is ready.');
    } catch {
      await Promise.all([
        mailgunWebhookPool?.end(),
        customerEmailWebhookPool?.end(),
      ]);
      mailgunWebhookPool = undefined;
      customerEmailWebhookPool = undefined;
      propertyPredatorMailgunWebhook = Object.freeze({
        enabled: true,
        ready: false,
        blockers: Object.freeze([
          'Mailgun webhook did not pass protected database readiness',
        ]),
      });
      console.warn('⚠  Mailgun webhook unavailable; protected readiness failed.');
    }
  } else if (mailgunWebhookEnabled) {
    console.warn(`⚠  Mailgun webhook unavailable: ${mailgunWebhookBlockers.join('; ')}`);
  }
  const mailgunInboundConfig = loadPropertyPredatorMailgunInboundConfig(process.env);
  let mailgunInboundPool:
    ReturnType<typeof createMailgunWebhookCommandDatabasePool> | undefined;
  let propertyPredatorMailgunInbound: PropertyPredatorMailgunInboundMount = Object.freeze({
    enabled: mailgunInboundConfig.enabled,
    ready: false,
    blockers: mailgunInboundConfig.blockers,
  });
  if (mailgunInboundConfig.enabled
      && mailgunInboundConfig.configurationReady
      && mailgunInboundConfig.workspaceId
      && mailgunInboundConfig.providerConnectionId
      && mailgunInboundConfig.signingKey) {
    try {
      mailgunInboundPool = createMailgunWebhookCommandDatabasePool(process.env);
      await assertPgPropertyPredatorMailgunInboundReady(
        mailgunInboundPool,
        mailgunInboundConfig.workspaceId,
        mailgunInboundConfig.providerConnectionId,
        process.env.PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID?.trim() ?? '',
      );
      const repository = new PgPropertyPredatorMailgunInboundRepository({
        commandPool: mailgunInboundPool,
        workspaceId: mailgunInboundConfig.workspaceId,
        providerConnectionId: mailgunInboundConfig.providerConnectionId,
      });
      const ingress = new PropertyPredatorMailgunInboundIngressService({
        repository,
        signingKey: mailgunInboundConfig.signingKey,
      });
      propertyPredatorMailgunInbound = Object.freeze({
        enabled: true,
        ready: true,
        blockers: Object.freeze([]),
        handle: createPropertyPredatorMailgunInboundHandler(ingress),
      });
      console.log('Signed owned-office Mailgun inbound reply ingress is ready.');
    } catch {
      await mailgunInboundPool?.end();
      mailgunInboundPool = undefined;
      propertyPredatorMailgunInbound = Object.freeze({
        enabled: true,
        ready: false,
        blockers: Object.freeze([
          'Mailgun inbound did not pass protected database readiness',
        ]),
      });
      console.warn('⚠  Mailgun inbound unavailable; protected readiness failed.');
    }
  } else if (mailgunInboundConfig.enabled) {
    console.warn(`⚠  Mailgun inbound unavailable: ${mailgunInboundConfig.blockers.join('; ')}`);
  }
  const orders = fileOrderStore(cfg.ordersFile);
  const subscriptions = fileSubscriptionStore(cfg.subscriptionsFile);
  const runtimePolicy = runtimeSafetyPolicy(cfg);
  const forceMockBuilds = runtimePolicy.forceMockBuilds;
  const maxConcurrent = runtimePolicy.maxConcurrentBuilds;
  const kickPipeline = createKick(path.join(cfg.dataDir, 'intakes'), { mockOnly: forceMockBuilds, maxConcurrent });
  // Stripe test-mode addresses are arbitrary input, not verified customers.
  // Keep every real outbound rail locked until live checkout provenance is
  // durable; this currently disables Brevo and Postmark in the sandbox.
  const allowCustomerOutbound = customerOutboundMessagingEnabled(cfg);
  const marketing = allowCustomerOutbound ? makeMarketing() : undefined;
  if (!allowCustomerOutbound && (process.env.BREVO_API_KEY?.trim() || process.env.POSTMARK_SERVER_TOKEN?.trim())) {
    console.warn('⚠  Customer outbound messaging is locked in this payment mode; configured Brevo/Postmark credentials will not be used.');
  }

  // Email a one-time account setup link on a new signup. Setup credentials are
  // never written to logs, including when Postmark is not configured.
  const postmarkToken = allowCustomerOutbound ? process.env.POSTMARK_SERVER_TOKEN?.trim() : undefined;
  // PUBLIC_BASE_URL is the separately hosted funnel/Stripe return origin. The
  // setup link must instead point at the service/domain that actually mounts /portal.
  const portalBaseUrl = process.env.PORTAL_BASE_URL?.trim() || (!cfg.production ? cfg.publicBaseUrl : undefined);
  let canonicalHost: string | undefined;
  if (cfg.production && portalBaseUrl) {
    try {
      const parsedPortalBaseUrl = new URL(portalBaseUrl);
      if (parsedPortalBaseUrl.protocol === 'https:') {
        canonicalHost = parsedPortalBaseUrl.hostname.toLowerCase();
      }
    } catch {
      canonicalHost = undefined;
    }
  }
  const canAutoProvisionPortal = portalProvisioningEnabled(Boolean(cfg.production), postmarkToken, portalBaseUrl);
  if (!canAutoProvisionPortal) {
    console.warn('⚠  Portal auto-provisioning disabled: POSTMARK_SERVER_TOKEN and PORTAL_BASE_URL are required to deliver valid one-time setup links in production.');
  }
  const onProvisioned = postmarkToken && portalBaseUrl
    ? async (r: import('../portal/provision.js').ProvisionResult): Promise<void> => {
        const setupUrl = new URL('/portal/setup', portalBaseUrl!);
        setupUrl.searchParams.set('token', r.setupToken);
        const msg = loginEmail({ to: r.email, tenantName: r.name, setupUrl: setupUrl.toString(), generated: r.generated, from: process.env.EMAIL_FROM?.trim() });
        await makePostmark(postmarkToken).send(msg);
        // Provider acceptance is useful operational evidence; the recipient and
        // provider message id are deliberately not service-log fields.
        SERVICE_TELEMETRY.emit('info', 'portal.setup_email.accepted');
      }
    : undefined;

  // Billing UI uses exactly the same readiness gate as /api/subscription. The
  // default is a non-purchasable plan preview while the platform is unfinished.
  const subscriptionBlockers = subscriptionCheckoutBlockers(cfg);
  const subscribeUrl = subscriptionBlockers.length === 0
    ? async (plan: string, email: string | null): Promise<string> => (await createSubscriptionCheckout(stripe, cfg, { plan, email: email ?? undefined })).url
    : undefined;
  if (subscriptionBlockers.length) console.warn(`⚠  Platform subscription checkout disabled: ${subscriptionBlockers.join('; ')}`);
  const manageUrl = cfg.keyMode === 'test'
    ? async (customerId: string): Promise<string> => createBillingPortalUrl(stripe, cfg, customerId)
    : undefined;
  // Enforce an active subscription before "Run this week" only if explicitly turned on.
  const billingEnforced = /^(1|true|yes)$/i.test(process.env.BILLING_ENFORCED?.trim() ?? '');

  const requirePostgresPortal = postgresPortalEnabled(process.env);
  const portalProductProfile = resolvePortalProductProfile(process.env.PORTAL_PRODUCT_PROFILE);
  const approvedMediaSigning = loadApprovedSocialMediaSigningConfig(process.env);
  let propertyPredatorApprovedSocialMediaGateway:
    ReturnType<typeof createPropertyPredatorApprovedSocialMediaGateway> | undefined;
  if (approvedMediaSigning) {
    if (process.env.PORTAL_PRODUCT_PROFILE?.trim() !== 'property_predator_growth') {
      throw new Error('Property Predator approved-media gateway requires the exact product profile');
    }
    const source = loadPropertyPredatorContentSyncSourceConfig(process.env);
    if (!source) {
      throw new Error('Property Predator approved-media gateway requires the exact source adapter');
    }
    propertyPredatorApprovedSocialMediaGateway =
      createPropertyPredatorApprovedSocialMediaGateway({
        signingKey: approvedMediaSigning.key,
        resources: createPropertyPredatorApprovedResourceTransport({
          baseUrl: source.sourceOrigin,
          clientId: source.sourceClientId,
          readToken: source.sourceReadToken,
          timeoutMs: source.sourceTimeoutMs,
          allowLocalHttp: source.allowLocalHttp,
        }),
      });
    console.log('Signed exact-byte social media gateway is ready; the source bearer remains private.');
  }
  let postgresPortal: PgPortalPlatform | undefined;
  let portalAbuseRuntime: PortalAbuseRuntimeConfig | undefined;
  if (requirePostgresPortal) {
    try {
      portalAbuseRuntime = loadPortalAbuseRuntimeConfig(Boolean(cfg.production), process.env);
      postgresPortal = await buildPgPortalPlatform(process.env);
      console.log('PostgreSQL portal identity and CRM contracts are current and ready.');
      if (postgresPortal.companyContent) {
        console.log('Company content catalogue and protected approval commands are ready.');
      } else {
        console.warn('⚠  Company content controls remain unavailable; the dedicated content command identity is absent or did not pass readiness.');
      }
      if (postgresPortal.companyAssets) {
        console.log('Company asset metadata and founder quarantine-only controls are ready.');
      } else {
        console.warn('⚠  Company asset controls remain unavailable; adapter/command role readiness did not pass.');
      }
      if (postgresPortal.brandBrain) {
        console.log('PostgreSQL Brand Brain metadata is ready with provider effects off.');
      }
      if (postgresPortal.campaignDrafts) {
        console.log('Review-only campaign generation is ready; source-owned durable quota remains authoritative and outbound effects are absent.');
      } else {
        console.warn('⚠  Review-only campaign generation remains disabled; the Campaign Wizard will not offer a provider action.');
      }
      console.log('Authoritative Operator Action Centre and protected assignment/snooze commands are ready.');
    } catch (error) {
      // No legacy-cookie fallback in requested database mode. Payments may stay
      // live for liveness, but the customer portal is deliberately not mounted.
      SERVICE_TELEMETRY.emit('warn', 'portal.readiness_failed', { error });
    }
  }

  // Client portal — optional; a failure here must never stop the payments server.
  const allowDemoSeed = runtimePolicy.allowDemoSeed;
  let bundle: PortalBundle | undefined;
  let portal: PortalDeps | undefined;
  try {
    if (requirePostgresPortal && !postgresPortal) {
      throw new Error('required PostgreSQL portal services did not pass readiness');
    }
    const securePortalCookie = Boolean(cfg.production) || Boolean(portalBaseUrl?.startsWith('https://'));
    const propertyPredatorSsoComposition = postgresPortal
      ? composePropertyPredatorSso(process.env, cfg.sessionSecret, securePortalCookie)
      : { state: 'disabled' as const };
    const propertyPredatorSso = propertyPredatorSsoComposition.client;
    if (propertyPredatorSsoComposition.state === 'invalid') {
      console.warn('⚠  Property Predator SSO configuration is invalid; shared-login routes remain disabled and native Growth HQ password access remains mounted.');
    }
    if (postgresPortal) {
      if (!portalAbuseRuntime) {
        throw new Error('production portal abuse boundary did not compose');
      }
      portal = buildPostgresPortalDeps({
        sessionSecret: cfg.sessionSecret,
        secure: securePortalCookie,
        telemetry: SERVICE_TELEMETRY,
        auth: postgresPortal.auth,
        abuse: postgresPortal.abuse,
        abuseHashSecret: portalAbuseRuntime.hashSecret,
        requestContext: createPortalRequestContextResolver({
          hashSecret: portalAbuseRuntime.hashSecret,
          proxyMode: portalAbuseRuntime.proxyMode,
          directClientAddress: (req) => req.socket.remoteAddress,
        }),
        propertyPredatorSso,
        groupHqSso: postgresPortal.groupHqSso,
        crm: postgresPortal.crm,
        financeDrafts: postgresPortal.financeDrafts,
        investors: postgresPortal.investors,
        investorMail: postgresPortal.investorMail,
        portalBaseUrl,
        journeys: postgresPortal.journeys,
        operatorActions: postgresPortal.operatorActions,
        companyContent: postgresPortal.companyContent,
        followupFlows: postgresPortal.followupFlows,
        seoBlog: postgresPortal.seoBlog,
        emailConnections: postgresPortal.emailConnections,
        emailSending: postgresPortal.emailSending,
        ...(postgresPortal.emailAllowlist ? { emailAllowlist: postgresPortal.emailAllowlist } : {}),
        releasedSeoMedia: postgresPortal.releasedSeoMedia,
        seoBlogVaultReady: postgresPortal.seoBlogVaultReady,
        webinars: postgresPortal.webinars,
        webinarSetup: postgresPortal.webinarSetup,
        webinarStudio: postgresPortal.webinarStudio,
        companyAssets: postgresPortal.companyAssets,
        companyContentSync: postgresPortal.companyContentSync,
        companyContentReview: postgresPortal.companyContentReview,
        brandBrain: postgresPortal.brandBrain,
        campaignDrafts: postgresPortal.campaignDrafts,
        publicSocial: postgresPortal.publicSocial,
        inbox: postgresPortal.inbox,
        inboxCommands: postgresPortal.inboxCommands,
        inboxOperations: postgresPortal.inboxOperations,
        liveChannelTruth: postgresPortal.liveChannelTruth,
        liveChannelPause: postgresPortal.liveChannelPause,
        ownedSocialBinding: postgresPortal.ownedSocialBinding,
        zernioSocial: postgresPortal.zernioSocial,
        zernioMessaging: postgresPortal.zernioMessaging,
        zernioCalendar: postgresPortal.zernioCalendar,
        smsBinding: postgresPortal.smsBinding,
        contactPermission: postgresPortal.contactPermission,
        founderEmailPilot: postgresPortal.founderEmailPilot,
        campaignMachine: postgresPortal.campaignMachine,
        ownedSeedCampaign: postgresPortal.ownedSeedCampaign,
        ownedSeedMessages: postgresPortal.ownedSeedMessages,
        dailyOutreach: postgresPortal.dailyOutreach,
        creatorWatch: postgresPortal.creatorWatch,
        productProfile: portalProductProfile,
      });
      console.log(`Canonical PostgreSQL client portal mounted at /portal; JSON portal stores are not composed; Property Predator SSO ${propertyPredatorSso ? 'ready' : 'disabled'}.`);
    } else {
      if (cfg.production) {
        throw new Error('production portal requires PostgreSQL mode; the legacy JSON portal is local-development only');
      }
      bundle = await buildPortalDeps({
        dataDir: cfg.dataDir,
        sessionSecret: cfg.sessionSecret,
        secure: securePortalCookie,
        demoEmail: process.env.PORTAL_DEMO_EMAIL?.trim(),
        demoPassword: process.env.PORTAL_DEMO_PASSWORD?.trim(),
        demoRunDir: process.env.PORTAL_DEMO_RUNDIR?.trim(),
        allowDemoSeed,
        onProvisioned,
        requireSetupDelivery: Boolean(cfg.production),
        subscriptions,
        subscribeUrl,
        manageUrl,
        billingEnforced,
      });
      portal = bundle.portal;
      console.log(cfg.production
        ? 'Legacy JSON client portal mounted at /portal — production demo seeding disabled.'
        : allowDemoSeed
          ? 'Legacy JSON client portal mounted at /portal — explicit development demo enabled.'
          : 'Legacy JSON client portal mounted at /portal — development demo seeding disabled.');
    }
  } catch (e) {
    if (postgresPortal) {
      await postgresPortal.close();
      postgresPortal = undefined;
    }
    SERVICE_TELEMETRY.emit('warn', 'portal.mount_failed', { error: e });
  }

  // On an accepted intake, provision that customer's portal login in the background.
  if (requirePostgresPortal && canAutoProvisionPortal) {
    console.warn('⚠  Automatic PostgreSQL onboarding remains locked pending exact runtime-role credentials/URLs, paid-checkout provenance, an operated setup-email dispatcher, edge token-log redaction and shared abuse controls.');
  }
  const onIntakeAccepted = bundle && canAutoProvisionPortal && !requirePostgresPortal
    ? (intake: Intake, order: Order): void => {
        const email = order.email;
        if (!email) return;
        void bundle!.provision({ email, name: String(intake.A1 ?? 'Your business'), intake })
          .then(() => SERVICE_TELEMETRY.emit('info', 'portal.provision.accepted'))
          .catch((error) => SERVICE_TELEMETRY.emit('warn', 'portal.provision.failed', { error }));
      }
    : undefined;

  const simulatedInbound = await composePropertyPredatorSimulatedInbound(process.env);
  if (simulatedInbound.enabled) {
    console.log(simulatedInbound.ready
      ? 'Signed non-routable simulated TEST ingress is ready.'
      : '⚠  Simulated inbound TEST ingress unavailable; protected readiness failed.');
  }

  // Real provider callback paths stay dark until both an exact inbound-only
  // capability grant and reviewed credential/durable-store endpoints compose.
  // This slice contains no outbound Meta or Whereby client.
  const providerIngress = composePropertyPredatorProviderIngress(process.env);
  if (providerIngress.enabled) {
    console.log(providerIngress.ready
      ? 'Signed Meta/Whereby inbound callbacks are ready; provider effects remain off.'
      : '⚠  Meta/Whereby inbound callbacks unavailable; protected endpoints did not pass readiness.');
  }

  const zernioAccountWebhook = composePropertyPredatorZernioAccountWebhook(
    process.env,
    postgresPortal?.zernioSocial,
    postgresPortal?.seoBlogZernioWebhook,
  );
  if (zernioAccountWebhook.enabled) {
    console.log(zernioAccountWebhook.ready
      ? 'Signed Zernio account lifecycle ingress is ready; publication remains governed by the separate worker gates.'
      : '⚠  Zernio account lifecycle ingress unavailable; protected binding did not compose.');
  }

  const zernioInboundConfig = loadPropertyPredatorZernioInboundConfig(process.env);
  let zernioInboundPool:
    ReturnType<typeof createZernioInboundWebhookCommandDatabasePool> | undefined;
  let zernioInbound: PropertyPredatorZernioInboundMount = Object.freeze({
    enabled: zernioInboundConfig.enabled,
    ready: false,
    blockers: zernioInboundConfig.blockers,
  });
  if (zernioInboundConfig.enabled && zernioInboundConfig.configurationReady
      && zernioInboundConfig.workspaceId && zernioInboundConfig.providerConnectionId
      && zernioInboundConfig.providerProfileId && zernioInboundConfig.credentialVersion
      && zernioInboundConfig.webhookSecret) {
    try {
      zernioInboundPool = createZernioInboundWebhookCommandDatabasePool(process.env);
      await assertRuntimeSchemaCurrent(zernioInboundPool);
      await assertExpectedDatabaseInstallation(
        zernioInboundPool,
        process.env.PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID?.trim(),
      );
      await assertZernioInboundCommandBoundaryReady(zernioInboundPool);
      const credential = createZernioInboundWebhookCredential({
        workspaceId: zernioInboundConfig.workspaceId,
        providerConnectionId: zernioInboundConfig.providerConnectionId,
        providerProfileId: zernioInboundConfig.providerProfileId,
        credentialVersion: zernioInboundConfig.credentialVersion,
        webhookSecret: zernioInboundConfig.webhookSecret,
      });
      const ingress = new PropertyPredatorZernioInboundIngress({
        credential,
        repository: new PgZernioInboundRepository(zernioInboundPool),
      });
      zernioInbound = Object.freeze({
        enabled: true,
        ready: true,
        blockers: Object.freeze([]),
        handle: createPropertyPredatorZernioInboundHandler(ingress),
      });
      console.log(`Signed Zernio DM/comment ingress is ready at ${PROPERTY_PREDATOR_ZERNIO_INBOUND_PATH}; provider effects remain off.`);
    } catch {
      await zernioInboundPool?.end().catch(() => undefined);
      zernioInboundPool = undefined;
      zernioInbound = Object.freeze({
        enabled: true,
        ready: false,
        blockers: Object.freeze([
          'Zernio inbound did not pass protected database readiness',
        ]),
      });
    }
  }

  const buildBlockers = forceMockBuilds || process.env.ANTHROPIC_API_KEY?.trim() ? [] : ['Anthropic build key is not configured'];
  const runtimeReadinessProbe = (postgresPortal || mailgunWebhookEnabled
      || mailgunInboundConfig.enabled
      || simulatedInbound.enabled || providerIngress.enabled || zernioAccountWebhook.enabled
      || zernioInbound.enabled)
    ? createCachedRuntimeReadinessProbe({
        probe: async () => {
          const blockers: string[] = [];
          if (postgresPortal) {
            try { await postgresPortal.assertReady(); }
            catch { blockers.push('Protected PostgreSQL portal runtime is unavailable'); }
          } else if (requirePostgresPortal) {
            blockers.push('Protected PostgreSQL portal runtime is unavailable');
          }
          if (mailgunWebhookConfig.enabled) {
            if (!mailgunWebhookPool || !mailgunWebhookConfig.workspaceId
                || !mailgunWebhookConfig.providerConnectionId) {
              blockers.push('Protected Mailgun webhook runtime is unavailable');
            } else {
              try {
                await assertPgMailgunWebhookIngressReady(
                  mailgunWebhookPool,
                  mailgunWebhookConfig.workspaceId,
                  mailgunWebhookConfig.providerConnectionId,
                  process.env.PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID?.trim() ?? '',
                );
              } catch {
                blockers.push('Protected Mailgun webhook runtime is unavailable');
              }
            }
          }
          if (customerEmailReceiptConfig.enabled) {
            if (!customerEmailWebhookPool) {
              blockers.push('Protected customer-email receipt runtime is unavailable');
            } else {
              try {
                await assertRuntimeSchemaCurrent(customerEmailWebhookPool);
                await assertExpectedDatabaseInstallation(
                  customerEmailWebhookPool,
                  process.env.PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID?.trim(),
                );
                await assertCustomerEmailWebhookBoundaryReady(customerEmailWebhookPool);
              } catch {
                blockers.push('Protected customer-email receipt runtime is unavailable');
              }
            }
          }
          if (mailgunInboundConfig.enabled) {
            if (!mailgunInboundPool || !mailgunInboundConfig.workspaceId
                || !mailgunInboundConfig.providerConnectionId) {
              blockers.push('Protected Mailgun inbound runtime is unavailable');
            } else {
              try {
                await assertPgPropertyPredatorMailgunInboundReady(
                  mailgunInboundPool,
                  mailgunInboundConfig.workspaceId,
                  mailgunInboundConfig.providerConnectionId,
                  process.env.PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID?.trim() ?? '',
                );
              } catch {
                blockers.push('Protected Mailgun inbound runtime is unavailable');
              }
            }
          }
          if (simulatedInbound.enabled) {
            try {
              await simulatedInbound.assertReady();
            } catch {
              blockers.push('Protected simulated inbound TEST runtime is unavailable');
            }
          }
          if (providerIngress.enabled && !providerIngress.ready) {
            blockers.push('Protected Meta/Whereby provider ingress is unavailable');
          }
          if (zernioAccountWebhook.enabled && !zernioAccountWebhook.ready) {
            blockers.push('Protected Zernio account webhook runtime is unavailable');
          }
          if (zernioInbound.enabled) {
            if (!zernioInbound.ready || !zernioInboundPool) {
              blockers.push('Protected Zernio inbound runtime is unavailable');
            } else {
              try {
                await assertZernioInboundCommandBoundaryReady(zernioInboundPool);
              } catch {
                blockers.push('Protected Zernio inbound runtime is unavailable');
              }
            }
          }
          return Object.freeze(blockers);
        },
      })
    : undefined;
  let mhp: AppDeps['mhp'];
  if (process.env.MHP_ENABLED === 'true') {
    mhp = unavailableMhpMount();
    const runtime = postgresPortal?.mhp;
    if (runtime && postgresPortal && portal?.kind === 'postgres' && portalAbuseRuntime) {
      try {
        // Compose only the member tools. PP SSO, company marketing, webhook
        // ingress and legacy billing objects are intentionally not copied.
        const mhpPortal = buildPostgresPortalDeps({
          sessionSecret: cfg.sessionSecret, secure: true, telemetry: SERVICE_TELEMETRY,
          auth: runtime.auth, abuse: postgresPortal.abuse,
          abuseHashSecret: portalAbuseRuntime.hashSecret, requestContext: portal.requestContext!,
          crm: postgresPortal.crm, investors: runtime.investors, investorMail: runtime.investorMail,
          portalBaseUrl: MHP_AUTH_ORIGIN, productProfile: MARTIN_HOWARD_PROPERTY_PROFILE,
          // MHP-brand webinars are managed on the MHP host by the MHP marketing owner; the
          // same service enforces workspace RLS, so the PP host never sees them.
          webinars: postgresPortal.webinars, webinarSetup: postgresPortal.webinarSetup, webinarStudio: postgresPortal.webinarStudio,
          groupHqSso: postgresPortal.groupHqSso,
        });
        mhpPortal.sessionCookieName = MHP_SESSION_COOKIE;
        mhpPortal.authorizeMemberRequest = async ({ sessionToken, identity, path, method }) => {
          const access = await runtime.members.snapshot(sessionToken);
          if (access.userId !== identity.userId || access.workspaceId !== identity.workspaceId) {
            return { allowed: false, status: 403, message: 'Sign in to your member workspace again.' };
          }
          if (path === '/portal' && method === 'GET' && !access.crm) {
            return { allowed: false, status: 403, message: 'Open your membership account.', redirect: '/app/account' };
          }
          return authorizeMhpMemberRoute(access, { path, method });
        };
        mhp = createMhpMount({
          portal: mhpPortal, commerce: runtime.commerce, hq: runtime.hq, mail: runtime.mail, desk: runtime.desk,
          marketingWorkspace: runtime.marketingWorkspace,
          webinarLeads: runtime.webinarLeads,
          ...(runtime.bookLeads ? { bookLeads: runtime.bookLeads } : {}),
          ...(runtime.applicationLeads ? { applicationLeads: runtime.applicationLeads } : {}),
          emailHealth: runtime.emailHealth,
          ownerEmail: runtime.ownerEmail,
          sequences: runtime.sequences,
          ownedSms: runtime.ownedSms,
          eventPhone: runtime.eventPhone,
          growth: { growth: runtime.growth, learning: runtime.learning, unsubscribeSecret: cfg.sessionSecret,
            marketingMode: runtime.marketing?.mode ?? 'off', offers: runtime.commerce, ...(runtime.kits ? { kits: runtime.kits } : {}) },
          ...(runtime.kits ? { kits: runtime.kits } : {}),
          authMount: createMhpAuthMount({
            auth: runtime.auth, mail: runtime.mail, sessionSecret: cfg.sessionSecret,
            abuse: postgresPortal.abuse, abuseHashSecret: portalAbuseRuntime.hashSecret,
            requestContext: portal.requestContext!,
          }),
          readiness: () => runtime.readiness(),
        });
      } catch { console.warn('MHP host composition is unavailable; Property Predator remains mounted.'); }
    }
  }
  const contentOrigin = centralContentOrigin(process.env);
  const centralContent = composeCentralContentMount({
    origin: contentOrigin, portal: portal?.kind === 'postgres' ? portal : undefined, releasedMedia: postgresPortal?.releasedSeoMedia,
    authorize: async (identity, requestId) => {
      if (!postgresPortal?.companyContent) return false;
      const access = await postgresPortal.companyContent.snapshot({ sessionToken: identity.sessionToken, requestId });
      return access.ok && access.snapshot.workspace.workspaceId === identity.workspaceId && access.snapshot.workspace.canManage;
    },
  });
  // Bounce, complaint and unsubscribe handling: the webhook is mounted below and the catch-up sweep starts with the server.
  const emailBounces = postgresPortal?.emailBounces;
  for (const blocker of emailBounces?.blockers ?? []) console.warn(`⚠  Email bounce handling: ${blocker}`);
  const app = createApp({
    stripe,
    cfg,
    orders,
    subscriptions,
    kickPipeline,
    buildBlockers,
    serviceReadinessBlockers,
    runtimeReadinessProbe,
    canonicalHost,
    mhp,
    centralContent,
    buildMode: forceMockBuilds ? 'mock' : 'live',
    now: () => new Date().toISOString(),
    marketing,
    portal,
    groupHqCrm: postgresPortal?.groupHqCrm,
    groupHqInboxCrm: postgresPortal?.groupHqInboxCrm,
    kpukBriefIntake: postgresPortal?.kpukBriefIntake,
    wordPressLeadIntake: postgresPortal?.wordPressLeadIntake,
    hnhLeadIntake: postgresPortal?.hnhLeadIntake,
    htoIntake: postgresPortal?.htoIntake,
    groupHqWebinars: postgresPortal?.groupHqWebinars,
    ppFollowupUnsubscribe: postgresPortal?.ppFollowup ? { secret: cfg.sessionSecret, unsubscriber: postgresPortal.ppFollowup.unsubscriber } : undefined,
    operator: postgresPortal?.operator && portal?.kind === 'postgres'
      ? createOperatorMount({ config: postgresPortal.operator.config, tools: postgresPortal.operator.tools, auth: postgresPortal.auth,
          ...(postgresPortal.operator.store ? { store: postgresPortal.operator.store } : {}),
          origin: portalBaseUrl?.replace(/\/+$/, '') || `https://${canonicalHost ?? 'localhost'}`, sessionSecret: cfg.sessionSecret, log: (line) => console.warn(line) })
      : undefined,
    portalMaxConcurrentRequests: 32,
    portalBlockers: portal
      ? undefined
      : [requirePostgresPortal
          ? 'required PostgreSQL portal services did not pass readiness'
          : 'client portal dependencies did not compose'],
    onIntakeAccepted,
    propertyPredatorExternalEvents,
    // Always mounted while bounce handling is on: a stored email connection (0155) can add a source at any time.
    postmarkBounceWebhook: emailBounces && postgresPortal?.emailBounceHandling
      ? createPostmarkBounceWebhook({ service: emailBounces, log: line => console.info(line) }) : undefined,
    propertyPredatorMailgunWebhook,
    propertyPredatorMailgunInbound,
    propertyPredatorSimulatedWhatsAppInbound: simulatedInbound.whatsapp,
    propertyPredatorSimulatedMetaDmInbound: simulatedInbound.metaDm,
    propertyPredatorProviderIngress: providerIngress,
    propertyPredatorZernioAccountWebhook: zernioAccountWebhook,
    propertyPredatorZernioInbound: zernioInbound,
    propertyPredatorApprovedSocialMediaGateway,
  });
  const server = http.createServer((req, res) => { void app(req, res); });
  // The only upgrade this server accepts: the webinar browser-studio channel (ticket-authenticated).
  server.on('upgrade', (req, socket, head) => {
    if (!postgresPortal?.webinarStudio?.handleUpgrade(req, socket, head)) socket.destroy();
  });
  const stopMhpSchedules = postgresPortal?.mhp?.commerce.billingEnabled
    ? startMhpScheduleReconciler(postgresPortal.mhp.commerce, {
        onResult: result => {
          if (result.failures > 0) console.warn(`MHP instalment reconciliation needs attention: ${result.failures} checks failed.`);
        },
      })
    : () => {};
  const stopMhpWindow = postgresPortal?.mhp?.commerce.billingEnabled
    ? startMhpWindowCloser(postgresPortal.mhp.commerce, {
        onResult: result => {
          if (result.expired > 0 || result.stillOpen > 0 || result.failed) console.info(JSON.stringify({ event: 'mhp.window.close', ...result }));
        },
      })
    : () => {};
  const stopMhpPurchaseWelcomes = postgresPortal?.mhp?.commerce.billingEnabled && process.env.MHP_ENABLED === 'true'
    ? startMhpPurchaseWelcomes(postgresPortal.mhp.commerce, postgresPortal.mhp.mail,
      () => console.warn(JSON.stringify({ event: 'mhp.purchase.welcome.attention' }))) : () => {};
  const stopMhpKitJobs = postgresPortal?.mhp?.kits?.billingEnabled && process.env.MHP_ENABLED === 'true'
    ? startMhpKitJobs(postgresPortal.mhp.kits, { mail: postgresPortal.mhp.mail, ...postgresPortal.mhpKitJobs },
      () => console.warn(JSON.stringify({ event: 'mhp.kit.jobs.attention' }))) : () => {};
  const mhpMarketing = postgresPortal?.mhp?.marketing;
  const mhpEmailHealth = postgresPortal?.mhp?.emailHealth;
  // Every MHP marketing, sequence and sign-up email passes this one sender, which refuses blocked addresses.
  const mhpMarketingSender = mhpMarketing ? createMhpMarketingSender(mhpMarketing, cfg.sessionSecret, fetch,
    emailBounces && mhpEmailHealth ? { guard: emailBounces.guard, workspaceId: mhpEmailHealth.workspaceId } : undefined) : undefined;
  // Stored email connections (0155) are read now and then about every minute; each newly loaded one is swept as soon
  // as it is loaded (not at the first hourly sweep below, which may start before that read has finished).
  const stopEmailConnectionSources = postgresPortal?.emailConnectionSources?.start() ?? (() => {});
  const stopEmailBounces = emailBounces && postgresPortal?.emailBounceHandling ? emailBounces.start() : () => {};
  // LeadRelay enquiries and call results into the brand CRM: reads and acknowledges only, sends nothing.
  // Does nothing unless LEADRELAY_CRM_FEED=enabled with complete settings.
  const stopLeadRelayFeed = postgresPortal?.leadrelayFeed?.start() ?? (() => {});
  const stopMhpMarketing = mhpMarketing && postgresPortal?.mhp && process.env.MHP_ENABLED === 'true'
    ? startMhpMarketingDispatcher(postgresPortal.mhp.growth, mhpMarketingSender!, mhpMarketing, {
        owner: postgresPortal.mhp.ownerEmailDispatch ? { queue: postgresPortal.mhp.ownerEmailDispatch,
          sender: mhpMarketingSender!, unsubscribeSecret: cfg.sessionSecret } : undefined,
        sequences: postgresPortal.mhp.sequenceDispatch ? { queue: postgresPortal.mhp.sequenceDispatch,
          sender: mhpMarketingSender!, unsubscribeSecret: cfg.sessionSecret,
          onEntryResult: result => { if (result.processed) console.info(JSON.stringify({ event: 'mhp.sequence.entry.sweep', ...result })); },
          onEntryError: () => console.warn('MHP future signup entry is unavailable; existing sequence delivery continues.'),
        } : undefined,
        onResult: result => { if (result.failed > 0) console.warn(`MHP sign-up emails: ${result.sent} sent, ${result.failed} need a retry.`); },
        onBlocked: mhpEmailHealth?.onBlocked,
      })
    : () => {};
  // PP follow-up emails (0152), the same way as MHP's sequences: one-minute sweeps in this process, sending only
  // when PP_MARKETING_MODE is test or live with a complete Postmark sender. Off composes the run store and the
  // unsubscribe route but never claims or sends.
  const ppFollowup = postgresPortal?.ppFollowup;
  if (ppFollowup) console.info(JSON.stringify({ event: 'pp.followup.readiness', mode: ppFollowup.status.mode, ready: ppFollowup.status.ready, problems: ppFollowup.status.problems }));
  // PP follow-ups use the same bounce handler: blocked addresses are refused before a proof and again at the sender.
  // PP-only by design until a later stage (generic follow-up engine); not an email-connect eligibility decision.
  const ppRecipients = emailBounces?.hasWorkspace(PP_FOLLOWUP_WORKSPACE_ID) ? { guard: emailBounces.guard, workspaceId: PP_FOLLOWUP_WORKSPACE_ID } : undefined;
  // Release 2 of "Connect email": PP's stored connection, when it is in charge, is read every sweep (its own server token,
  // sender and stream; every send reserved against the caps and holds first). Otherwise the environment sender runs
  // exactly as before; with neither, nothing is sent.
  const ppConnectionLink = (() => { try { const u = new URL(process.env.PP_MARKETING_LINK?.trim() || PP_MARKETING_DEFAULT_LINK); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch { return null; } })();
  const ppConnectionOrigin = (() => { try { const u = new URL(process.env.PORTAL_BASE_URL?.trim() ?? ''); return u.protocol === 'https:' ? u.origin : null; } catch { return null; } })();
  const emailProtection = postgresPortal?.emailProtection;
  let ppHold: string | null = null;
  const stopPpFollowup = ppFollowup && (ppFollowup.config || (emailProtection && postgresPortal?.emailProtectionStore && ppConnectionLink && ppConnectionOrigin))
    ? startPpFollowupDelivery({ queue: ppFollowup.queue, unsubscribeSecret: cfg.sessionSecret,
        ...(ppFollowup.config ? { env: { sender: createPpPostmarkSender(ppFollowup.config, fetch, ppRecipients), config: ppFollowup.config,
          ...(ppRecipients ? { recipients: ppRecipients } : {}),
          onSenderRefused: () => console.warn('PP follow-up emails: Postmark refused the sender (check the server token, sender signature and rate limit). Nothing was sent; runs will be tried again.') } } : {}),
        ...(postgresPortal?.emailProtectionStore && ppConnectionLink && ppConnectionOrigin ? { connection: {
          plan: () => resolveSendingPlan(postgresPortal.emailProtectionStore!, postgresPortal.emailSendingVault ?? null, PP_FOLLOWUP_WORKSPACE_ID,
            { allowed: postgresPortal.storedSendingAllowed === true,
              // 0157: a business the founder switched off holds ('not_allowed'); the database's reservation says the same.
              ...(postgresPortal.emailConnectEligibility ? { eligible: postgresPortal.emailConnectEligibility.allowed(PP_FOLLOWUP_WORKSPACE_ID) } : {}) }),
          store: postgresPortal.emailProtectionStore, link: ppConnectionLink, unsubscribeOrigin: ppConnectionOrigin,
          ...(emailBounces && postgresPortal.emailBounceHandling ? { recipients: { guard: emailBounces.guard, workspaceId: PP_FOLLOWUP_WORKSPACE_ID } } : {}),
          afterSend: (workspaceId: string) => emailProtection?.soon(workspaceId) } } : {}) }, {
        onResult: result => {
          const hold = result.sender === 'hold' ? result.hold ?? 'hold' : null;
          if (hold !== ppHold) {
            ppHold = hold;
            console.info(JSON.stringify({ event: 'pp.followup.sender', sender: result.sender, ...(hold ? { hold } : {}) }));
            if (hold === 'switched_off_here') console.warn('PP follow-up emails are held: the stored email connection is set to test or live, but EMAIL_CONNECT is not enabled or EMAIL_BOUNCE_HANDLING is off here.');
          }
          if (result.failed || result.unknown) console.warn(`PP follow-up emails: ${result.sent} sent, ${result.failed} not sent (retried or failed by rule), ${result.unknown} held for an owner decision.`);
        },
        onError: () => console.warn('PP follow-up email dispatch is temporarily unavailable; runs wait.'),
      })
    : () => {};
  // Sender protection: judged every 5 minutes (and after each counted event), alert emails through the platform's own
  // transactional sender (POSTMARK_SERVER_TOKEN, EMAIL_FROM) to the business owners and EMAIL_PROTECTION_FOUNDER_EMAIL.
  if (emailProtection && postmarkToken) {
    const from = process.env.EMAIL_FROM?.trim() || 'Relaunch72 <hello@relaunch72.com>';
    emailProtection.setMailer({ send: async message => { await makePostmark(postmarkToken).send({ from, to: message.to, subject: message.subject, textBody: message.text, htmlBody: message.html, messageStream: 'outbound' }); } });
  }
  const stopEmailProtection = emailProtection?.start() ?? (() => {});
  // Webinar messages and Cloudflare reconciliation. Job claims are lease-based, so
  // several web instances can run this safely; WEBINAR_WORKER_ENABLED=false turns it off.
  const webinarWorker = process.env.WEBINAR_WORKER_ENABLED?.trim() === 'false' ? undefined : postgresPortal?.webinarWorker;
  webinarWorker?.start();
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.timeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 100;
  server.maxHeadersCount = 100;
  server.listen(cfg.port, cfg.host, () => {
    const mode = cfg.keyMode === 'live' ? 'LIVE LOCKED ⚠️' : cfg.keyMode.toUpperCase();
    console.log(`Relaunch72 payments server on ${cfg.host}:${cfg.port} — ${mode} mode`);
    // Automatic catalog writes are test-mode only. Live Stripe remains entirely
    // untouched until the durable platform is ready and the founder explicitly
    // runs the catalog setup workflow.
    if (cfg.keyMode === 'test') void ensurePrices(stripe, cfg);
    else if (cfg.keyMode === 'live') console.warn('⚠  Live Stripe catalog provisioning is locked; no products or prices were changed.');
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopMhpSchedules();
    stopMhpWindow();
    stopMhpPurchaseWelcomes();
    stopMhpKitJobs();
    stopMhpMarketing();
    stopEmailBounces();
    stopEmailConnectionSources();
    stopLeadRelayFeed();
    stopPpFollowup();
    stopEmailProtection();
    webinarWorker?.stop();
    postgresPortal?.webinarStudio?.stopAll();
    console.log(`Received ${signal}; draining HTTP requests and closing database pools.`);
    try {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
      await Promise.all([
        postgresPortal?.close(),
        externalEventCommandPool?.end(),
        externalEventWebhookPool?.end(),
        mailgunWebhookPool?.end(),
        customerEmailWebhookPool?.end(),
        mailgunInboundPool?.end(),
        zernioInboundPool?.end(),
        simulatedInbound.close(),
      ]);
    } catch (error) {
      process.exitCode = 1;
      SERVICE_TELEMETRY.emit('error', 'server.shutdown_failed', { error });
    }
  };
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
}

main().catch((error) => {
  SERVICE_TELEMETRY.emit('error', 'server.fatal', { error });
  process.exit(1);
});
