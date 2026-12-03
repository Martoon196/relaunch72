import assert from 'node:assert/strict';
import test from 'node:test';
import type { DatabaseRequestContext } from '../src/db/rls.js';
import {
  PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE,
  PROPERTY_PREDATOR_ADMIN_PDF_BASELINE,
  planPropertyPredatorImport,
  previewPropertyPredatorImportPlan,
  propertyPredatorImportLookups,
  propertyPredatorSnapshotContentSha256,
  propertyPredatorSnapshotPageSha256,
  propertyPredatorTestReason,
  verifyPropertyPredatorAccountSnapshotV2,
  type IdentityCandidate,
  type PropertyPredatorAccountSnapshotEnvelopeV2,
  type PropertyPredatorImportEvidence,
  type PropertyPredatorImportEvidenceReader,
  type PropertyPredatorSnapshotRecordV2,
} from '../src/legacy-import/index.js';
import { importPlanArguments } from '../src/legacy-import/property-predator-import-plan-cli.js';

const NOW = new Date('2026-12-03T10:10:00.000Z');
const GENERATED_AT = '2026-12-03T10:09:00.000Z';
const WATERMARK = '2026-12-03T10:08:30.000Z';
const SNAPSHOT_ID = '0198f20f-6ac0-7000-8000-0000000000a1';
const SYNTHETIC = { reservedDomainsAreTests: false } as const;
const context: DatabaseRequestContext = {
  actorKind: 'user',
  workspaceId: '20000000-0000-4000-8000-000000000001',
  userId: '20000000-0000-4000-8000-000000000002',
  requestId: 'import-plan-unit',
};

function accountId(n: number): string {
  return `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}
function affiliateId(n: number): string {
  return `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}
function referralId(n: number): string {
  return `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}
function contactId(n: number): string {
  return `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

interface AccountSpec {
  readonly n: number;
  readonly email?: string;
  readonly google?: boolean;
  readonly ownsAffiliate?: number;
  readonly referredBy?: number;
  readonly referralAffiliateCode?: string;
  readonly displayName?: string;
  readonly companyName?: string;
}

function record(spec: AccountSpec): PropertyPredatorSnapshotRecordV2 {
  const day = String((spec.n % 28) + 1).padStart(2, '0');
  return {
    account: {
      id: accountId(spec.n),
      email: spec.email ?? `member-${spec.n}@example.test`,
      createdAt: `2026-03-${day}T09:00:00.000Z`,
      ...(spec.displayName ? { displayName: spec.displayName } : {}),
      ...(spec.companyName ? { companyName: spec.companyName } : {}),
      verifiedIdentity: spec.google
        ? { provider: 'google', emailVerified: true, verifiedAt: `2026-03-${day}T09:01:00.000Z` }
        : null,
    },
    ownAffiliate: spec.ownsAffiliate === undefined ? null : {
      id: affiliateId(spec.ownsAffiliate),
      code: `PARTNER${spec.ownsAffiliate}`,
      codeStatus: 'active',
      createdAt: `2026-03-${day}T09:02:00.000Z`,
    },
    originalAttribution: spec.referredBy === undefined ? null : {
      referralId: referralId(spec.n),
      affiliateId: affiliateId(spec.referredBy),
      affiliateCode: spec.referralAffiliateCode ?? `PARTNER${spec.referredBy}`,
      attachedAt: `2026-03-${day}T08:59:00.000Z`,
    },
  };
}

function snapshot(records: readonly PropertyPredatorSnapshotRecordV2[], pageSize = 500): PropertyPredatorAccountSnapshotEnvelopeV2[] {
  const chunks: PropertyPredatorSnapshotRecordV2[][] = [];
  for (let index = 0; index < records.length; index += pageSize) chunks.push(records.slice(index, index + pageSize));
  if (chunks.length === 0) chunks.push([]);
  const pages: PropertyPredatorAccountSnapshotEnvelopeV2['pages'][0][] = [];
  let previousPageSha256: string | null = null;
  for (const [index, pageRecords] of chunks.entries()) {
    const pageNumber = index + 1;
    const cursor = pageNumber === 1 ? null : `cursor-${pageNumber}`;
    const nextCursor = pageNumber === chunks.length ? null : `cursor-${pageNumber + 1}`;
    const pageSha256 = propertyPredatorSnapshotPageSha256({
      snapshotId: SNAPSHOT_ID, pageNumber, cursor, nextCursor, previousPageSha256, records: pageRecords,
    });
    pages.push({ pageNumber, cursor, nextCursor, previousPageSha256, records: pageRecords, pageSha256 });
    previousPageSha256 = pageSha256;
  }
  const manifest = {
    pageCount: pages.length,
    recordCount: records.length,
    eventHighWatermark: '1200',
    contentSha256: propertyPredatorSnapshotContentSha256({
      schemaVersion: 2,
      sourceSystem: PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE,
      snapshotId: SNAPSHOT_ID,
      generatedAt: GENERATED_AT,
      watermark: WATERMARK,
      complete: true,
      pageCount: pages.length,
      recordCount: records.length,
      eventHighWatermark: '1200',
      pageSha256: pages.map((page) => page.pageSha256),
    }),
  };
  return pages.map((page) => ({
    schemaVersion: 2,
    sourceSystem: PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE,
    snapshotId: SNAPSHOT_ID,
    generatedAt: GENERATED_AT,
    watermark: WATERMARK,
    complete: true,
    manifest,
    pages: [page],
  }));
}

function verified(records: readonly PropertyPredatorSnapshotRecordV2[], pageSize?: number) {
  return verifyPropertyPredatorAccountSnapshotV2(snapshot(records, pageSize), NOW);
}

function emailPoint(
  email: string,
  contact: string,
  overrides: Partial<IdentityCandidate> = {},
): IdentityCandidate {
  return {
    kind: 'email', normalizedValue: email, contactId: contact,
    dedupeState: 'normal', contactState: 'active', isVerified: false, ...overrides,
  };
}

const NO_EVIDENCE: PropertyPredatorImportEvidence = { sourceLinks: [], emailCandidates: [] };

/**
 * The founder's admin-PDF shape: 74 accounts; account 1 owns the affiliate
 * account that referred nine sign-ups; account 2 is already linked by the live
 * event path; account 74 is the one test account, held back by the operator.
 */
function baselineRecords(): PropertyPredatorSnapshotRecordV2[] {
  const records: PropertyPredatorSnapshotRecordV2[] = [];
  for (let n = 1; n <= 74; n += 1) {
    records.push(record({
      n,
      google: n % 3 === 0,
      ...(n === 1 ? { ownsAffiliate: 1, displayName: 'Synthetic Partner', companyName: 'Synthetic Partner Ltd' } : {}),
      ...(n >= 10 && n < 19 ? { referredBy: 1 } : {}),
    }));
  }
  return records;
}

test('the admin-PDF shape gives 72 new leads, 1 existing match and 1 test, matching the baseline', () => {
  const report = planPropertyPredatorImport(verified(baselineRecords(), 250), {
    sourceLinks: [{ accountId: accountId(2), contactId: contactId(2), contactState: 'active', via: 'live_event' }],
    emailCandidates: [emailPoint('member-2@example.test', contactId(2))],
  }, { ...SYNTHETIC, holdBackAccountIds: [accountId(74)] });

  assert.equal(report.mode, 'dry_run');
  assert.equal(report.writes, 0);
  assert.equal(report.accounts, 74);
  assert.deepEqual(report.counts, { new_lead: 72, existing_match: 1, test: 1, needs_review: 0 });
  assert.deepEqual(report.existingMatchesBy, { source_id_live_event: 1, source_id_import_receipt: 0, verified_email: 0 });
  assert.deepEqual(report.affiliateReferred, { new_lead: 9, existing_match: 0, test: 0, needs_review: 0, total: 9 });
  assert.deepEqual(report.testReasons, { held_back_by_operator: 1 });
  assert.equal(report.signupMethods.google + report.signupMethods.password, 74);
  assert.equal(report.contactPreferences.carriedBySnapshot, false);
  assert.equal(report.contactPreferences.marketingPermissionUnknown, 73);
  assert.ok(report.rows.every((row) => row.marketingPermission === 'unknown'));
  assert.deepEqual(report.baseline?.actual, PROPERTY_PREDATOR_ADMIN_PDF_BASELINE);
  assert.equal(report.baseline?.matches, true);
  assert.deepEqual(report.baseline?.differences, []);

  const linked = report.rows.find((row) => row.sourceAccountId === accountId(2))!;
  assert.equal(linked.category, 'existing_match');
  assert.equal(linked.matchedBy, 'source_id_live_event');
  assert.equal(linked.contactId, contactId(2));

  const referred = report.rows.find((row) => row.sourceAccountId === accountId(10))!;
  assert.equal(referred.category, 'new_lead');
  assert.deepEqual(referred.referral, {
    referralId: referralId(10), affiliateId: affiliateId(1),
    attachedAt: '2026-03-11T08:59:00.000Z', status: 'carried',
  });
  assert.equal(referred.signedUpAt, '2026-03-11T09:00:00.000Z');
  assert.equal(report.rows.find((row) => row.sourceAccountId === accountId(1))!.ownsAffiliateAccount, true);
});

test('live-data drift from the baseline is reported field by field', () => {
  const records = baselineRecords().slice(0, 73);
  records.push(record({ n: 75, referredBy: 1 }), record({ n: 76 }));
  const report = planPropertyPredatorImport(verified(records), NO_EVIDENCE, SYNTHETIC);
  assert.equal(report.baseline?.matches, false);
  assert.deepEqual(report.baseline?.differences, [
    'accounts: expected 74, found 75',
    'alreadyLinked: expected 1, found 0',
    'tests: expected 1, found 0',
    'candidates: expected 72, found 75',
    'affiliateReferred: expected 9, found 10',
    'affiliateReferredCandidates: expected 9, found 10',
  ]);
  assert.equal(planPropertyPredatorImport(verified(records), NO_EVIDENCE, { ...SYNTHETIC, baseline: null }).baseline, null);
});

test('source ID wins first, then a verified email; an unverified email never merges', () => {
  const records = [
    record({ n: 1, email: 'receipt@example.test' }),
    record({ n: 2, email: 'google-match@example.test', google: true }),
    record({ n: 3, email: 'password-match@example.test' }),
    record({ n: 4, email: 'fresh-google@example.test', google: true }),
    record({ n: 5, email: 'fresh-password@example.test' }),
  ];
  const report = planPropertyPredatorImport(verified(records), {
    sourceLinks: [{ accountId: accountId(1), contactId: contactId(1), contactState: 'active', via: 'import_receipt' }],
    emailCandidates: [
      emailPoint('receipt@example.test', contactId(1)),
      emailPoint('google-match@example.test', contactId(2)),
      emailPoint('password-match@example.test', contactId(3)),
    ],
  }, { ...SYNTHETIC, baseline: null });
  const byAccount = new Map(report.rows.map((row) => [row.sourceAccountId, row]));
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((n) => {
      const row = byAccount.get(accountId(n))!;
      return [row.category, row.matchedBy, row.contactId, row.reasons[0]];
    }),
    [
      ['existing_match', 'source_id_import_receipt', contactId(1), 'source_id_match'],
      ['existing_match', 'verified_email', contactId(2), 'verified_email_match'],
      ['needs_review', null, null, 'unverified_email_matches_existing_contact'],
      ['new_lead', null, null, 'no_existing_contact_for_verified_email'],
      ['new_lead', null, null, 'no_existing_contact_for_unverified_email'],
    ],
  );
  assert.deepEqual(byAccount.get(accountId(2))!.notices, ['verification_evidence_not_promoted']);
  assert.deepEqual(report.existingMatchesBy, { source_id_live_event: 0, source_id_import_receipt: 1, verified_email: 1 });
});

test('every ambiguous match is flagged for review, never guessed', () => {
  const records = [
    record({ n: 1, email: 'two-contacts@example.test', google: true }),
    record({ n: 2, email: 'archived@example.test', google: true }),
    record({ n: 3, email: 'shared@example.test', google: true }),
    record({ n: 4, email: 'split@example.test', google: true }),
    record({ n: 5, email: 'linked-archived@example.test' }),
    record({ n: 6, email: 'twice@example.test', google: true }),
    record({ n: 7, email: 'twice@example.test' }),
    record({ n: 8, email: 'linked-twice@example.test' }),
    record({ n: 9, ownsAffiliate: 9 }),
    record({ n: 10, referredBy: 9, referralAffiliateCode: 'MISMATCH' }),
  ];
  const report = planPropertyPredatorImport(verified(records), {
    sourceLinks: [
      { accountId: accountId(4), contactId: contactId(40), contactState: 'active', via: 'live_event' },
      { accountId: accountId(5), contactId: contactId(5), contactState: 'archived', via: 'live_event' },
      { accountId: accountId(8), contactId: contactId(80), contactState: 'active', via: 'live_event' },
      { accountId: accountId(8), contactId: contactId(81), contactState: 'active', via: 'import_receipt' },
    ],
    emailCandidates: [
      emailPoint('two-contacts@example.test', contactId(1)),
      emailPoint('two-contacts@example.test', contactId(11)),
      emailPoint('archived@example.test', contactId(2), { contactState: 'archived' }),
      emailPoint('shared@example.test', contactId(3), { dedupeState: 'shared' }),
      emailPoint('split@example.test', contactId(41)),
    ],
  }, { ...SYNTHETIC, baseline: null });
  const reasons = Object.fromEntries(report.rows.map((row) => [row.ordinal, [row.category, ...row.reasons]]));
  assert.deepEqual(reasons, {
    1: ['needs_review', 'email_on_several_contacts'],
    2: ['needs_review', 'email_on_archived_or_deleted_contact'],
    3: ['needs_review', 'email_is_shared_or_quarantined_in_growth_hq'],
    4: ['needs_review', 'source_id_and_email_point_to_different_contacts'],
    5: ['needs_review', 'source_id_contact_not_active'],
    6: ['needs_review', 'email_shared_by_several_accounts'],
    7: ['needs_review', 'email_shared_by_several_accounts'],
    8: ['needs_review', 'source_id_linked_to_several_contacts'],
    9: ['new_lead', 'no_existing_contact_for_unverified_email'],
    10: ['needs_review', 'referral_attribution_unresolved'],
  });
  assert.equal(report.counts.needs_review, 9);
  assert.equal(report.rows[9]!.referral?.status, 'unresolved');
  assert.deepEqual(report.affiliateReferred, { new_lead: 0, existing_match: 0, test: 0, needs_review: 1, total: 1 });
});

test('test accounts: reserved domains, test addresses, internal domains and the operator list', () => {
  assert.equal(propertyPredatorTestReason('someone@example.test', accountId(1)), 'reserved_test_domain');
  assert.equal(propertyPredatorTestReason('someone@sub.example.com', accountId(1)), 'reserved_test_domain');
  assert.equal(propertyPredatorTestReason('someone@example.test', accountId(1), SYNTHETIC), null);
  assert.equal(propertyPredatorTestReason('qa.test1@example.test', accountId(1), SYNTHETIC), 'test_address');
  assert.equal(propertyPredatorTestReason('contest@example.test', accountId(1), SYNTHETIC), null);
  assert.equal(
    propertyPredatorTestReason('staff@team.internal.test', accountId(1), { ...SYNTHETIC, internalEmailDomains: ['internal.test'] }),
    'internal_domain',
  );
  assert.equal(
    propertyPredatorTestReason('real@example.test', accountId(2), { ...SYNTHETIC, holdBackAccountIds: [accountId(2)] }),
    'held_back_by_operator',
  );
  // A test account is never imported, even when the live path already linked it.
  const report = planPropertyPredatorImport(verified([record({ n: 1 })]), {
    sourceLinks: [{ accountId: accountId(1), contactId: contactId(1), contactState: 'active', via: 'live_event' }],
    emailCandidates: [],
  }, { baseline: null });
  assert.deepEqual([report.rows[0]!.category, ...report.rows[0]!.reasons], ['test', 'reserved_test_domain']);
  assert.throws(() => planPropertyPredatorImport(verified([]), NO_EVIDENCE, { holdBackAccountIds: ['not-a-uuid'] }));
  assert.throws(() => planPropertyPredatorImport(verified([]), NO_EVIDENCE, { internalEmailDomains: ['Bad Domain'] }));
});

test('the report holds no email, name, company or affiliate code, and its digest is repeatable', () => {
  const records = baselineRecords();
  const evidence: PropertyPredatorImportEvidence = {
    sourceLinks: [{ accountId: accountId(2), contactId: contactId(2), contactState: 'active', via: 'live_event' }],
    emailCandidates: [emailPoint('member-3@example.test', contactId(3))],
  };
  const first = planPropertyPredatorImport(verified(records), evidence, SYNTHETIC);
  const text = JSON.stringify(first);
  assert.doesNotMatch(text, /@/);
  assert.doesNotMatch(text, /Synthetic Partner/);
  assert.doesNotMatch(text, /PARTNER1/);
  const second = planPropertyPredatorImport(verified(records), evidence, SYNTHETIC);
  assert.equal(second.planSha256, first.planSha256);
  const changed = planPropertyPredatorImport(verified(records), NO_EVIDENCE, SYNTHETIC);
  assert.notEqual(changed.planSha256, first.planSha256);
});

test('the preview verifies first, asks for sorted lookups once, and needs a signed-in manager', async () => {
  const records = [record({ n: 1, email: 'zed@example.test', google: true }), record({ n: 2 })];
  const calls: Array<{ accountIds: readonly string[]; emails: readonly string[] }> = [];
  const reader: PropertyPredatorImportEvidenceReader = {
    async read(_context, input) {
      calls.push(input);
      return NO_EVIDENCE;
    },
  };
  const report = await previewPropertyPredatorImportPlan(context, snapshot(records), reader, {
    ...SYNTHETIC, baseline: null, now: NOW,
  });
  assert.equal(report.counts.new_lead, 2);
  assert.deepEqual(calls, [{
    accountIds: [accountId(1), accountId(2)],
    emails: ['member-2@example.test', 'zed@example.test'],
  }]);
  assert.deepEqual(propertyPredatorImportLookups(verified(records)), calls[0]);
  await assert.rejects(
    previewPropertyPredatorImportPlan(
      { actorKind: 'worker', workspaceId: context.workspaceId, requestId: 'worker' }, snapshot(records), reader, { now: NOW },
    ),
    /workspace manager/,
  );
  // A mixed-case, stale or tampered snapshot fails before any read.
  await assert.rejects(previewPropertyPredatorImportPlan(
    context, snapshot([record({ n: 1, email: 'Upper@example.test' })]), reader, { now: NOW },
  ), /canonical lowercase/);
  const tampered = snapshot(records);
  (tampered[0]!.pages[0]!.records as PropertyPredatorSnapshotRecordV2[]).pop();
  await assert.rejects(previewPropertyPredatorImportPlan(context, tampered, reader, { now: NOW }));
  await assert.rejects(previewPropertyPredatorImportPlan(context, snapshot(records), reader, {
    now: new Date('2026-12-03T11:00:00.000Z'),
  }));
  assert.equal(calls.length, 1);
});

test('the command line needs the zero-write confirmation and parses its lists', () => {
  assert.throws(() => importPlanArguments(['--fixture', 'x.json', '--workspace', 'w', '--user', 'u']), /Usage/);
  const parsed = importPlanArguments([
    '--fixture', 'x.json', '--workspace', 'w', '--user', 'u', '--confirm', 'zero-write-preview',
    '--hold-back', `${accountId(1)}, ${accountId(2)}`, '--internal-domain', 'Internal.test',
    '--no-baseline', '--summary',
  ]);
  assert.deepEqual(parsed.holdBack, [accountId(1), accountId(2)]);
  assert.deepEqual(parsed.internalDomains, ['internal.test']);
  assert.equal(parsed.baseline, false);
  assert.equal(parsed.summary, true);
});
