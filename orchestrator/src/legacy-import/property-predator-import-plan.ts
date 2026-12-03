import { createHash } from 'node:crypto';
import type { DatabaseRequestContext } from '../db/rls.js';
import { validateDatabaseContext } from '../db/rls.js';
import { PROPERTY_PREDATOR_LEGACY_SOURCE_V1 } from './property-predator-adapter.js';
import {
  PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE,
  type PropertyPredatorAccountSnapshotExportV2,
  type PropertyPredatorSnapshotRecordIssueCode,
  type VerifiedPropertyPredatorAccountSnapshotV2,
  verifyPropertyPredatorAccountSnapshotV2,
} from './property-predator-snapshot-v2.js';
import type { IdentityCandidate } from './repository.js';
import { LegacyLeadImportRepository } from './repository.js';
import { LegacyImportConflictError, type LegacyImportTransactionRunner } from './types.js';

/**
 * Zero-write import plan for Property Predator sign-ups into the Property
 * Predator Growth HQ workspace.
 *
 * Match order, per account:
 *   1. source ID: a live-event link (app.contact_source_identities, written by
 *      the identity.account.created projector) or an earlier import receipt;
 *   2. verified email: only a Google-verified account email is allowed to match
 *      an existing contact. A password account's email is unverified, so a
 *      collision with an existing contact is flagged for review, never merged.
 *
 * Affiliate accounts, tracking links, commissions and payouts stay in Property
 * Predator: the plan carries only the referral source (affiliate ID, referral
 * ID and when it was attached). Snapshot v2 carries no contact preferences, so
 * every account's marketing permission is "unknown".
 *
 * The report holds no email address, name, company or affiliate code. It is
 * safe to paste into a pull request, a ticket or a log.
 */

export type PropertyPredatorImportCategory = 'new_lead' | 'existing_match' | 'test' | 'needs_review';
export type PropertyPredatorImportMatchedBy =
  | 'source_id_live_event'
  | 'source_id_import_receipt'
  | 'verified_email'
  | null;
export type PropertyPredatorContactState = 'active' | 'archived' | 'deleted';

export interface PropertyPredatorSourceLink {
  readonly accountId: string;
  readonly contactId: string;
  readonly contactState: PropertyPredatorContactState;
  readonly via: 'live_event' | 'import_receipt';
}

export interface PropertyPredatorImportEvidence {
  readonly sourceLinks: readonly PropertyPredatorSourceLink[];
  readonly emailCandidates: readonly IdentityCandidate[];
}

export interface PropertyPredatorImportEvidenceReader {
  read(
    context: DatabaseRequestContext,
    input: Readonly<{ accountIds: readonly string[]; emails: readonly string[] }>,
  ): Promise<PropertyPredatorImportEvidence>;
}

export interface PropertyPredatorImportBaseline {
  readonly accounts: number;
  readonly alreadyLinked: number;
  readonly tests: number;
  readonly candidates: number;
  readonly affiliateReferred: number;
  readonly affiliateReferredCandidates: number;
}

/**
 * The founder's reconciliation of the Property Predator admin PDF against the
 * live account records: 74 accounts, one already linked in Growth HQ, one
 * obvious test account, 72 import candidates, all nine affiliate-referred
 * sign-ups among them. The plan reports every difference from it.
 */
export const PROPERTY_PREDATOR_ADMIN_PDF_BASELINE: PropertyPredatorImportBaseline = Object.freeze({
  accounts: 74,
  alreadyLinked: 1,
  tests: 1,
  candidates: 72,
  affiliateReferred: 9,
  affiliateReferredCandidates: 9,
});

export interface PropertyPredatorImportPlanOptions {
  /** Account IDs the operator has confirmed are tests (or otherwise must not be imported). */
  readonly holdBackAccountIds?: readonly string[];
  /** Extra email domains whose accounts are internal tests, such as a staff domain. */
  readonly internalEmailDomains?: readonly string[];
  /**
   * Treat reserved test domains (example.*, *.test, *.invalid, *.localhost) as tests. Default true;
   * only synthetic test suites, whose addresses all use those domains, switch it off.
   */
  readonly reservedDomainsAreTests?: boolean;
  /** Counts to compare against; null skips the comparison. */
  readonly baseline?: PropertyPredatorImportBaseline | null;
}

export interface PropertyPredatorImportReferral {
  readonly referralId: string;
  readonly affiliateId: string;
  readonly attachedAt: string;
  readonly status: 'carried' | 'unresolved';
}

export interface PropertyPredatorImportPlanRow {
  readonly ordinal: number;
  readonly sourceAccountId: string;
  readonly signedUpAt: string;
  readonly signupMethod: 'google' | 'password';
  readonly emailVerified: boolean;
  readonly category: PropertyPredatorImportCategory;
  readonly matchedBy: PropertyPredatorImportMatchedBy;
  readonly contactId: string | null;
  readonly reasons: readonly string[];
  readonly notices: readonly string[];
  readonly referral: PropertyPredatorImportReferral | null;
  readonly ownsAffiliateAccount: boolean;
  readonly marketingPermission: 'unknown';
}

export interface PropertyPredatorImportBaselineCheck {
  readonly expected: PropertyPredatorImportBaseline;
  readonly actual: PropertyPredatorImportBaseline;
  readonly matches: boolean;
  readonly differences: readonly string[];
}

export interface PropertyPredatorImportPlanReport {
  readonly mode: 'dry_run';
  readonly writes: 0;
  readonly sourceSystem: typeof PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE;
  readonly snapshotId: string;
  readonly envelopeSha256: string;
  readonly watermark: string;
  readonly eventHighWatermark: string;
  readonly accounts: number;
  readonly counts: Readonly<Record<PropertyPredatorImportCategory, number>>;
  readonly existingMatchesBy: Readonly<Record<Exclude<PropertyPredatorImportMatchedBy, null>, number>>;
  readonly signupMethods: Readonly<{ google: number; password: number }>;
  readonly affiliateReferred: Readonly<Record<PropertyPredatorImportCategory | 'total', number>>;
  readonly reviewReasons: Readonly<Record<string, number>>;
  readonly testReasons: Readonly<Record<string, number>>;
  readonly contactPreferences: Readonly<{
    carriedBySnapshot: false;
    marketingPermissionUnknown: number;
    note: string;
  }>;
  readonly baseline: PropertyPredatorImportBaselineCheck | null;
  /** SHA-256 of the canonical rows: two runs over unchanged data give the same digest. */
  readonly planSha256: string;
  readonly rows: readonly PropertyPredatorImportPlanRow[];
}

const RESERVED_TEST_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/;
const TEST_LOCAL_PART = /(^|[._+-])test/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const ATTRIBUTION_ISSUES = new Set<PropertyPredatorSnapshotRecordIssueCode>([
  'missing_attribution_affiliate',
  'invalid_attribution_affiliate',
  'attribution_affiliate_code_mismatch',
  'duplicate_referral_id',
]);
const OWN_AFFILIATE_ISSUES = new Set<PropertyPredatorSnapshotRecordIssueCode>([
  'duplicate_affiliate_id',
  'duplicate_affiliate_code',
  'missing_parent_affiliate',
  'self_parent_affiliate',
  'affiliate_parent_cycle',
]);

export const PROPERTY_PREDATOR_CONTACT_PREFERENCES_NOTE =
  'Snapshot v2 carries no contact preferences. Property Predator records email marketing consent, '
  + 'partner consent and unsubscribes on the account, and phone with call and text consent in '
  + 'contact_preferences; until the export carries them every imported email is "unknown", never '
  + '"opted in" and never "opted out".';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizedEmail(value: string): string {
  return value.trim().toLowerCase();
}

function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1);
}

/** Why an account is a test, or null. Never echoes the address. */
export function propertyPredatorTestReason(
  email: string,
  accountId: string,
  options: Pick<
    PropertyPredatorImportPlanOptions,
    'holdBackAccountIds' | 'internalEmailDomains' | 'reservedDomainsAreTests'
  > = {},
): string | null {
  if ((options.holdBackAccountIds ?? []).includes(accountId)) return 'held_back_by_operator';
  const normalized = normalizedEmail(email);
  const domain = emailDomain(normalized);
  if (options.reservedDomainsAreTests !== false && RESERVED_TEST_DOMAIN.test(domain)) return 'reserved_test_domain';
  if ((options.internalEmailDomains ?? []).some((internal) => (
    domain === internal || domain.endsWith(`.${internal}`)
  ))) return 'internal_domain';
  if (TEST_LOCAL_PART.test(normalized.slice(0, normalized.lastIndexOf('@')))) return 'test_address';
  return null;
}

function validatedOptions(options: PropertyPredatorImportPlanOptions): PropertyPredatorImportPlanOptions {
  for (const id of options.holdBackAccountIds ?? []) {
    if (!UUID.test(id)) throw new LegacyImportConflictError('Held-back account IDs must be canonical lowercase UUIDs');
  }
  for (const domain of options.internalEmailDomains ?? []) {
    if (!DOMAIN.test(domain)) throw new LegacyImportConflictError('Internal email domains must be lowercase domain names');
  }
  return options;
}

function tally<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

function bump(record: Record<string, number>, key: string): void {
  record[key] = (record[key] ?? 0) + 1;
}

function sorted(record: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

interface Decision {
  readonly category: PropertyPredatorImportCategory;
  readonly matchedBy: PropertyPredatorImportMatchedBy;
  readonly contactId: string | null;
  readonly reasons: readonly string[];
}

function review(...reasons: string[]): Decision {
  return { category: 'needs_review', matchedBy: null, contactId: null, reasons };
}

function decideBySourceId(
  links: readonly PropertyPredatorSourceLink[],
  emailContacts: ReadonlySet<string>,
): Decision | null {
  if (links.length === 0) return null;
  const contacts = [...new Set(links.map((link) => link.contactId))];
  if (contacts.length > 1) return review('source_id_linked_to_several_contacts');
  const [contactId] = contacts as [string];
  if (links.some((link) => link.contactState !== 'active')) return review('source_id_contact_not_active');
  if ([...emailContacts].some((other) => other !== contactId)) {
    return review('source_id_and_email_point_to_different_contacts');
  }
  return {
    category: 'existing_match',
    matchedBy: links.some((link) => link.via === 'live_event') ? 'source_id_live_event' : 'source_id_import_receipt',
    contactId,
    reasons: ['source_id_match'],
  };
}

function decideByEmail(candidates: readonly IdentityCandidate[], verified: boolean): Decision {
  if (candidates.length === 0) {
    return {
      category: 'new_lead', matchedBy: null, contactId: null,
      reasons: [verified ? 'no_existing_contact_for_verified_email' : 'no_existing_contact_for_unverified_email'],
    };
  }
  if (candidates.some((candidate) => candidate.dedupeState !== 'normal')) {
    return review('email_is_shared_or_quarantined_in_growth_hq');
  }
  const contacts = [...new Set(candidates.map((candidate) => candidate.contactId))];
  if (contacts.length > 1) return review('email_on_several_contacts');
  if (candidates.some((candidate) => candidate.contactState !== 'active')) {
    return review('email_on_archived_or_deleted_contact');
  }
  if (!verified) return review('unverified_email_matches_existing_contact');
  return {
    category: 'existing_match', matchedBy: 'verified_email', contactId: contacts[0]!,
    reasons: ['verified_email_match'],
  };
}

/**
 * Pure planner: classify every verified snapshot record against read-only CRM
 * evidence. Deterministic for the same snapshot, evidence and options.
 */
export function planPropertyPredatorImport(
  snapshot: VerifiedPropertyPredatorAccountSnapshotV2,
  evidence: PropertyPredatorImportEvidence,
  rawOptions: PropertyPredatorImportPlanOptions = {},
): PropertyPredatorImportPlanReport {
  const options = validatedOptions(rawOptions);
  const linksByAccount = new Map<string, PropertyPredatorSourceLink[]>();
  for (const link of evidence.sourceLinks) {
    const list = linksByAccount.get(link.accountId) ?? [];
    list.push(link);
    linksByAccount.set(link.accountId, list);
  }
  const candidatesByEmail = new Map<string, IdentityCandidate[]>();
  for (const candidate of evidence.emailCandidates) {
    if (candidate.kind !== 'email') continue;
    const list = candidatesByEmail.get(candidate.normalizedValue) ?? [];
    list.push(candidate);
    candidatesByEmail.set(candidate.normalizedValue, list);
  }
  const issuesByPosition = new Map<number, Set<PropertyPredatorSnapshotRecordIssueCode>>();
  let position = 0;
  const positions = new Map<string, number>();
  for (const page of snapshot.pages) {
    for (const [recordIndex] of page.records.entries()) {
      positions.set(`${page.pageNumber}:${recordIndex}`, position);
      position += 1;
    }
  }
  for (const issue of snapshot.recordIssues) {
    const at = positions.get(`${issue.pageNumber}:${issue.recordIndex}`);
    if (at === undefined) continue;
    const set = issuesByPosition.get(at) ?? new Set();
    set.add(issue.code);
    issuesByPosition.set(at, set);
  }
  const accountsPerEmail = new Map<string, Set<string>>();
  for (const record of snapshot.records) {
    const email = normalizedEmail(record.account.email);
    const set = accountsPerEmail.get(email) ?? new Set();
    set.add(record.account.id);
    accountsPerEmail.set(email, set);
  }

  const rows: PropertyPredatorImportPlanRow[] = [];
  for (const [index, record] of snapshot.records.entries()) {
    const { account } = record;
    const email = normalizedEmail(account.email);
    const verified = account.verifiedIdentity !== null;
    const issues = issuesByPosition.get(index) ?? new Set();
    const links = linksByAccount.get(account.id) ?? [];
    const candidates = candidatesByEmail.get(email) ?? [];
    const notices: string[] = [];

    const attributionIssue = [...issues].some((code) => ATTRIBUTION_ISSUES.has(code));
    const referral: PropertyPredatorImportReferral | null = record.originalAttribution
      ? {
        referralId: record.originalAttribution.referralId,
        affiliateId: record.originalAttribution.affiliateId,
        attachedAt: record.originalAttribution.attachedAt,
        status: attributionIssue ? 'unresolved' : 'carried',
      }
      : null;
    if ([...issues].some((code) => OWN_AFFILIATE_ISSUES.has(code))) {
      notices.push('own_affiliate_issue_stays_in_property_predator');
    }

    let decision: Decision;
    const testReason = propertyPredatorTestReason(account.email, account.id, options);
    if (testReason) {
      decision = { category: 'test', matchedBy: null, contactId: null, reasons: [testReason] };
    } else if (issues.has('duplicate_account_id')) {
      decision = review('duplicate_account_id_in_snapshot');
    } else {
      const emailContacts = new Set(candidates.map((candidate) => candidate.contactId));
      decision = decideBySourceId(links, emailContacts)
        ?? ((accountsPerEmail.get(email)?.size ?? 0) > 1
          ? review('email_shared_by_several_accounts')
          : decideByEmail(candidates, verified));
      if (decision.category !== 'needs_review' && referral?.status === 'unresolved') {
        decision = review('referral_attribution_unresolved');
      }
    }
    if (decision.category === 'existing_match' && candidates.some((candidate) => candidate.isVerified === false)) {
      notices.push('verification_evidence_not_promoted');
    }
    rows.push(Object.freeze({
      ordinal: index + 1,
      sourceAccountId: account.id,
      signedUpAt: account.createdAt,
      signupMethod: verified ? 'google' : 'password',
      emailVerified: verified,
      category: decision.category,
      matchedBy: decision.matchedBy,
      contactId: decision.contactId,
      reasons: Object.freeze([...decision.reasons]),
      notices: Object.freeze(notices),
      referral: referral ? Object.freeze(referral) : null,
      ownsAffiliateAccount: record.ownAffiliate !== null,
      marketingPermission: 'unknown',
    }));
  }

  const categories: PropertyPredatorImportCategory[] = ['new_lead', 'existing_match', 'test', 'needs_review'];
  const counts = tally(categories);
  const existingMatchesBy = tally(['source_id_live_event', 'source_id_import_receipt', 'verified_email'] as const);
  const affiliateReferred = tally([...categories, 'total'] as const);
  const signupMethods = { google: 0, password: 0 };
  const reviewReasons: Record<string, number> = {};
  const testReasons: Record<string, number> = {};
  for (const row of rows) {
    counts[row.category] += 1;
    signupMethods[row.signupMethod] += 1;
    if (row.matchedBy) existingMatchesBy[row.matchedBy] += 1;
    if (row.referral) {
      affiliateReferred.total += 1;
      affiliateReferred[row.category] += 1;
    }
    if (row.category === 'needs_review') for (const reason of row.reasons) bump(reviewReasons, reason);
    if (row.category === 'test') for (const reason of row.reasons) bump(testReasons, reason);
  }

  const uniqueAccounts = new Set(rows.map((row) => row.sourceAccountId)).size;
  const alreadyLinked = existingMatchesBy.source_id_live_event + existingMatchesBy.source_id_import_receipt;
  const actual: PropertyPredatorImportBaseline = {
    accounts: uniqueAccounts,
    alreadyLinked,
    tests: counts.test,
    candidates: rows.length - counts.test - alreadyLinked,
    affiliateReferred: affiliateReferred.total,
    affiliateReferredCandidates: rows.filter((row) => (
      row.referral && row.category !== 'test' && row.matchedBy !== 'source_id_live_event'
      && row.matchedBy !== 'source_id_import_receipt'
    )).length,
  };
  const expected = options.baseline === undefined ? PROPERTY_PREDATOR_ADMIN_PDF_BASELINE : options.baseline;
  const baseline = expected
    ? (() => {
      const differences = (Object.keys(expected) as (keyof PropertyPredatorImportBaseline)[])
        .filter((key) => expected[key] !== actual[key])
        .map((key) => `${key}: expected ${expected[key]}, found ${actual[key]}`);
      return Object.freeze({
        expected, actual: Object.freeze(actual), matches: differences.length === 0,
        differences: Object.freeze(differences),
      });
    })()
    : null;

  return Object.freeze({
    mode: 'dry_run',
    writes: 0,
    sourceSystem: PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE,
    snapshotId: snapshot.snapshotId,
    envelopeSha256: snapshot.envelopeSha256,
    watermark: snapshot.watermark,
    eventHighWatermark: snapshot.manifest.eventHighWatermark,
    accounts: rows.length,
    counts: Object.freeze(counts),
    existingMatchesBy: Object.freeze(existingMatchesBy),
    signupMethods: Object.freeze(signupMethods),
    affiliateReferred: Object.freeze(affiliateReferred),
    reviewReasons: Object.freeze(sorted(reviewReasons)),
    testReasons: Object.freeze(sorted(testReasons)),
    contactPreferences: Object.freeze({
      carriedBySnapshot: false,
      marketingPermissionUnknown: rows.filter((row) => row.category !== 'test').length,
      note: PROPERTY_PREDATOR_CONTACT_PREFERENCES_NOTE,
    }),
    baseline,
    planSha256: sha256(JSON.stringify(rows)),
    rows: Object.freeze(rows),
  });
}

/** The account IDs and normalised emails a plan needs evidence for. */
export function propertyPredatorImportLookups(
  snapshot: VerifiedPropertyPredatorAccountSnapshotV2,
): { accountIds: string[]; emails: string[] } {
  return {
    accountIds: [...new Set(snapshot.records.map((record) => record.account.id))].sort(),
    emails: [...new Set(snapshot.records.map((record) => normalizedEmail(record.account.email)))].sort(),
  };
}

interface SourceLinkRow {
  accountId: string;
  contactId: string;
  contactState: PropertyPredatorContactState;
  [key: string]: unknown;
}

/**
 * Pg evidence reader: two read-only transactions under least-privilege roles.
 * Import receipts and email points through r72_import_command; live-event
 * account links through r72_web (workspace-member select, migration 0016),
 * because r72_import_command is deliberately given no read of
 * app.contact_source_identities.
 */
export function createPgPropertyPredatorImportEvidenceReader(runners: Readonly<{
  importCommand: LegacyImportTransactionRunner;
  web: LegacyImportTransactionRunner;
}>): PropertyPredatorImportEvidenceReader {
  return {
    async read(context, input) {
      const [imported, live] = await Promise.all([
        runners.importCommand.run(context, async (transaction) => {
          const receipts = await transaction.query<SourceLinkRow>(
            `/* property-predator-import-plan.receipts */
             SELECT receipt.source_record_id AS "accountId", receipt.contact_id AS "contactId",
                    CASE
                      WHEN contact.deleted_at IS NOT NULL THEN 'deleted'
                      WHEN contact.lifecycle_status = 'archived' THEN 'archived'
                      ELSE 'active'
                    END AS "contactState"
             FROM app_private.legacy_lead_import_receipts AS receipt
             JOIN app.contacts AS contact
               ON contact.workspace_id = receipt.workspace_id
              AND contact.id = receipt.contact_id
             WHERE receipt.source_system = ANY($1::text[])
               AND receipt.source_record_id = ANY($2::text[])
             ORDER BY receipt.source_record_id, receipt.contact_id`,
            [[PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE, PROPERTY_PREDATOR_LEGACY_SOURCE_V1], [...input.accountIds]],
          );
          const candidates = await new LegacyLeadImportRepository(transaction).findIdentityCandidates(
            input.emails.map((email) => ({ kind: 'email' as const, normalizedValue: email })),
          );
          return { receipts: receipts.rows, candidates };
        }, { readOnly: true }),
        runners.web.run(context, async (transaction) => (await transaction.query<SourceLinkRow>(
          `/* property-predator-import-plan.source-links */
           SELECT identity.source_subject_id::text AS "accountId", identity.contact_id AS "contactId",
                  CASE
                    WHEN contact.deleted_at IS NOT NULL THEN 'deleted'
                    WHEN contact.lifecycle_status = 'archived' THEN 'archived'
                    ELSE 'active'
                  END AS "contactState"
           FROM app.contact_source_identities AS identity
           JOIN app.contacts AS contact
             ON contact.workspace_id = identity.workspace_id
            AND contact.id = identity.contact_id
           WHERE identity.source_system = 'property_predator'
             AND identity.source_subject_kind = 'account'
             AND identity.source_subject_id = ANY($1::uuid[])
           ORDER BY identity.source_subject_id, identity.contact_id`,
          [[...input.accountIds]],
        )).rows, { readOnly: true }),
      ]);
      return {
        sourceLinks: [
          ...live.map((row) => ({ ...row, via: 'live_event' as const })),
          ...imported.receipts.map((row) => ({ ...row, via: 'import_receipt' as const })),
        ],
        emailCandidates: imported.candidates,
      };
    },
  };
}

function managerContext(context: DatabaseRequestContext): void {
  validateDatabaseContext(context);
  if (context.actorKind !== 'user' || !context.userId) {
    throw new LegacyImportConflictError('A Property Predator import plan requires a workspace manager');
  }
}

/** Verify the complete snapshot, read evidence, and plan. Writes nothing. */
export async function previewPropertyPredatorImportPlan(
  context: DatabaseRequestContext,
  input: PropertyPredatorAccountSnapshotExportV2,
  reader: PropertyPredatorImportEvidenceReader,
  options: PropertyPredatorImportPlanOptions & { readonly now?: Date } = {},
): Promise<PropertyPredatorImportPlanReport> {
  managerContext(context);
  const snapshot = verifyPropertyPredatorAccountSnapshotV2(input, options.now ?? new Date());
  const evidence = await reader.read(context, propertyPredatorImportLookups(snapshot));
  return planPropertyPredatorImport(snapshot, evidence, options);
}
