import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import type { DatabaseRequestContext } from '../../src/db/rls.js';
import type { SqlExecutor } from '../../src/crm-pg/types.js';
import {
  PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE,
  createPgPropertyPredatorImportEvidenceReader,
  previewPropertyPredatorImportPlan,
  propertyPredatorSnapshotContentSha256,
  propertyPredatorSnapshotPageSha256,
  type LegacyImportTransactionRunner,
  type PropertyPredatorAccountSnapshotEnvelopeV2,
  type PropertyPredatorSnapshotRecordV2,
} from '../../src/legacy-import/index.js';
import {
  expectPostgresError,
  openTestDatabase,
  ownerQuery,
  scopedQuery,
  testDatabaseSkipReason,
} from './database-helper.js';

const skip = testDatabaseSkipReason();

function roleRunner(pool: Pool, role: 'r72_import_command' | 'r72_web'): LegacyImportTransactionRunner {
  return {
    async run<T>(
      context: DatabaseRequestContext,
      operation: (transaction: SqlExecutor) => Promise<T>,
      options: Readonly<{ readOnly: boolean; serializable?: boolean }>,
    ): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query(`BEGIN ISOLATION LEVEL REPEATABLE READ ${options.readOnly ? 'READ ONLY' : 'READ WRITE'}`);
        await client.query(`SET LOCAL ROLE ${role}`);
        await client.query(
          `SELECT set_config('app.user_id', $1, true),
                  set_config('app.workspace_id', $2, true),
                  set_config('app.actor_kind', 'user', true),
                  set_config('app.request_id', $3, true)`,
          [context.userId, context.workspaceId, context.requestId],
        );
        const value = await operation({
          async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
            sql: string,
            values?: readonly unknown[],
          ) {
            const result = await client.query<TRow>(sql, values ? [...values] : undefined);
            return { rows: result.rows, rowCount: result.rowCount };
          },
        });
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

/** Drive the real live-event path: shadow receipt, then the Growth projector. */
async function projectAccountCreated(
  pool: Pool,
  workspaceId: string,
  subjectId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const event = {
    id: randomUUID(),
    type: 'identity.account.created',
    version: 1,
    occurredAt: '2026-03-02T09:00:00.000Z',
    correlationId: randomUUID(),
    subject: { kind: 'account', id: subjectId },
    data,
  };
  const raw = Buffer.from(JSON.stringify(event), 'utf8');
  await scopedQuery(
    pool,
    'r72_external_event_command',
    { workspaceId, requestId: `property-predator:${event.id}` },
    `SELECT disposition, replayed
     FROM app_private.record_external_event_shadow_receipt(
       $1::uuid, 'property_predator', $2::uuid, $3::text, 1::smallint,
       $4::timestamptz, $5::uuid, 'account', $6::uuid, $7::bytea,
       $8::jsonb, 'import-plan-integration-v1', $9::timestamptz
     )`,
    [
      workspaceId, event.id, event.type, event.occurredAt, event.correlationId, subjectId,
      createHash('sha256').update(raw).digest(), JSON.stringify(event), '2026-03-02T09:00:01.000Z',
    ],
  );
  const projected = await scopedQuery<{ disposition: string }>(
    pool,
    'r72_webhook',
    { workspaceId, requestId: `property-predator-projector:${event.id}` },
    'SELECT disposition FROM app_private.project_property_predator_growth_event($1::uuid)',
    [event.id],
  );
  assert.equal(projected.length, 1);
}

function buildSnapshot(snapshotId: string, records: readonly PropertyPredatorSnapshotRecordV2[], now: Date) {
  const generatedAt = new Date(now.getTime() - 60_000).toISOString();
  const watermark = new Date(now.getTime() - 90_000).toISOString();
  const pageSha256 = propertyPredatorSnapshotPageSha256({
    snapshotId, pageNumber: 1, cursor: null, nextCursor: null, previousPageSha256: null, records,
  });
  const manifest = {
    pageCount: 1,
    recordCount: records.length,
    eventHighWatermark: '7',
    contentSha256: propertyPredatorSnapshotContentSha256({
      schemaVersion: 2, sourceSystem: PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE, snapshotId,
      generatedAt, watermark, complete: true, pageCount: 1, recordCount: records.length,
      eventHighWatermark: '7', pageSha256: [pageSha256],
    }),
  };
  const envelope: PropertyPredatorAccountSnapshotEnvelopeV2 = {
    schemaVersion: 2, sourceSystem: PROPERTY_PREDATOR_ACCOUNT_SNAPSHOT_SOURCE, snapshotId,
    generatedAt, watermark, complete: true, manifest,
    pages: [{ pageNumber: 1, cursor: null, nextCursor: null, previousPageSha256: null, records, pageSha256 }],
  };
  return [envelope];
}

async function footprint(pool: Pool, workspaceId: string): Promise<Record<string, number>> {
  const [row] = await ownerQuery<Record<string, number>>(
    pool,
    `SELECT
       (SELECT count(*)::int FROM app.contacts WHERE workspace_id = $1) AS contacts,
       (SELECT count(*)::int FROM app.contact_points WHERE workspace_id = $1) AS points,
       (SELECT count(*)::int FROM app.contact_source_identities WHERE workspace_id = $1) AS links,
       (SELECT count(*)::int FROM app_private.legacy_lead_import_receipts WHERE workspace_id = $1) AS receipts,
       (SELECT count(*)::int FROM app_private.legacy_lead_import_batches WHERE workspace_id = $1) AS batches`,
    [workspaceId],
  );
  return row!;
}

test('disposable PostgreSQL: the import plan matches by source ID, then verified email, under read-only roles', {
  skip,
  timeout: 90_000,
}, async () => {
  const pool = await openTestDatabase();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const organizationA = randomUUID();
  const organizationB = randomUUID();
  const workspaceA = randomUUID();
  const workspaceB = randomUUID();
  const owner = randomUUID();
  const ownerB = randomUUID();
  const contextA: DatabaseRequestContext = {
    actorKind: 'user', workspaceId: workspaceA, userId: owner, requestId: 'import-plan-integration',
  };
  // Seven synthetic accounts, ordered by ID as the snapshot requires.
  const ids = Array.from({ length: 7 }, () => randomUUID()).sort();
  const [linked, googleMatch, passwordMatch, passwordFresh, affiliateOwner, referred, heldBack] = ids as [
    string, string, string, string, string, string, string,
  ];
  const affiliateId = randomUUID();
  const email = (label: string) => `${label}-${suffix}@example.test`;
  const records: PropertyPredatorSnapshotRecordV2[] = [
    { account: { id: linked, email: email('linked'), createdAt: '2026-03-01T09:00:00.000Z',
      verifiedIdentity: { provider: 'google', emailVerified: true, verifiedAt: '2026-03-01T09:01:00.000Z' } },
    ownAffiliate: null, originalAttribution: null },
    { account: { id: googleMatch, email: email('google-match'), createdAt: '2026-03-02T09:00:00.000Z',
      verifiedIdentity: { provider: 'google', emailVerified: true, verifiedAt: '2026-03-02T09:01:00.000Z' } },
    ownAffiliate: null, originalAttribution: null },
    { account: { id: passwordMatch, email: email('password-match'), createdAt: '2026-03-03T09:00:00.000Z',
      verifiedIdentity: null }, ownAffiliate: null, originalAttribution: null },
    { account: { id: passwordFresh, email: email('password-fresh'), createdAt: '2026-03-04T09:00:00.000Z',
      verifiedIdentity: null }, ownAffiliate: null, originalAttribution: null },
    { account: { id: affiliateOwner, email: email('partner'), createdAt: '2026-03-05T09:00:00.000Z',
      displayName: 'Synthetic Partner', verifiedIdentity: null },
    ownAffiliate: { id: affiliateId, code: `P${suffix}`, codeStatus: 'active', createdAt: '2026-03-05T09:01:00.000Z' },
    originalAttribution: null },
    { account: { id: referred, email: email('referred'), createdAt: '2026-03-06T09:00:00.000Z', verifiedIdentity: null },
      ownAffiliate: null,
      originalAttribution: { referralId: randomUUID(), affiliateId, affiliateCode: `P${suffix}`,
        attachedAt: '2026-03-06T08:59:00.000Z' } },
    { account: { id: heldBack, email: email('held-back'), createdAt: '2026-03-07T09:00:00.000Z', verifiedIdentity: null },
      ownAffiliate: null, originalAttribution: null },
  ];

  try {
    await ownerQuery(pool,
      `INSERT INTO app.organizations (id, name, slug, kind)
       VALUES ($1, 'Import plan A', $2, 'agency'), ($3, 'Import plan B', $4, 'agency')`,
      [organizationA, `import-plan-a-${suffix}`, organizationB, `import-plan-b-${suffix}`]);
    await ownerQuery(pool,
      `INSERT INTO app.users (id, email, status, email_verified_at)
       VALUES ($1, $2, 'active', statement_timestamp()), ($3, $4, 'active', statement_timestamp())`,
      [owner, email('owner-a'), ownerB, email('owner-b')]);
    await ownerQuery(pool,
      `INSERT INTO app.workspaces (id, organization_id, legacy_tenant_key, name, slug)
       VALUES ($1, $2, NULL, 'Import plan A', $3), ($4, $5, NULL, 'Import plan B', $6)`,
      [workspaceA, organizationA, `import-plan-ws-a-${suffix}`, workspaceB, organizationB, `import-plan-ws-b-${suffix}`]);
    await ownerQuery(pool,
      `INSERT INTO app.organization_memberships (organization_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active'), ($3, $4, 'owner', 'active')`,
      [organizationA, owner, organizationB, ownerB]);
    await ownerQuery(pool,
      `INSERT INTO app.workspace_memberships
         (workspace_id, organization_id, user_id, role, status, source_organization_id, granted_at)
       VALUES ($1, $2, $3, 'owner', 'active', $2, statement_timestamp()),
              ($4, $5, $6, 'owner', 'active', $5, statement_timestamp())`,
      [workspaceA, organizationA, owner, workspaceB, organizationB, ownerB]);

    // The account the live event path already linked.
    await projectAccountCreated(pool, workspaceA, linked, { email: email('linked'), signupMethod: 'google' });
    // Existing contacts that hold two of the sign-up emails in workspace A, and the fresh
    // password account's email in workspace B only (it must not match across workspaces).
    for (const [workspace, label] of [
      [workspaceA, 'google-match'], [workspaceA, 'password-match'], [workspaceB, 'password-fresh'],
    ] as const) {
      const contact = randomUUID();
      await ownerQuery(pool,
        `INSERT INTO app.contacts (id, workspace_id, display_name, source) VALUES ($1, $2, 'Existing', 'manual')`,
        [contact, workspace]);
      await ownerQuery(pool,
        `INSERT INTO app.contact_points
           (id, workspace_id, contact_id, kind, label, value, normalized_value, is_primary, is_verified, consent_status)
         VALUES ($1, $2, $3, 'email', 'Existing email', $4, $4, true, false, 'unknown')`,
        [randomUUID(), workspace, contact, email(label)]);
    }
    const [linkedContact] = await ownerQuery<{ contact_id: string }>(pool,
      `SELECT contact_id FROM app.contact_source_identities
       WHERE workspace_id = $1 AND source_system = 'property_predator' AND source_subject_id = $2`,
      [workspaceA, linked]);
    assert.ok(linkedContact, 'the live projector linked the account');

    // The import role is deliberately blind to live-event links; the plan reads them as a member.
    await expectPostgresError(
      roleRunner(pool, 'r72_import_command').run(contextA, (transaction) => transaction.query(
        'SELECT 1 FROM app.contact_source_identities LIMIT 1',
      ), { readOnly: true }),
      '42501',
    );

    const before = await footprint(pool, workspaceA);
    const reader = createPgPropertyPredatorImportEvidenceReader({
      importCommand: roleRunner(pool, 'r72_import_command'),
      web: roleRunner(pool, 'r72_web'),
    });
    const report = await previewPropertyPredatorImportPlan(
      contextA, buildSnapshot(randomUUID(), records, new Date()), reader,
      { reservedDomainsAreTests: false, holdBackAccountIds: [heldBack], baseline: null },
    );
    assert.deepEqual(await footprint(pool, workspaceA), before, 'the plan wrote nothing');

    const outcome = Object.fromEntries(report.rows.map((row) => [row.sourceAccountId, [
      row.category, row.matchedBy, row.reasons[0],
    ]]));
    assert.deepEqual(outcome, {
      [linked]: ['existing_match', 'source_id_live_event', 'source_id_match'],
      [googleMatch]: ['existing_match', 'verified_email', 'verified_email_match'],
      [passwordMatch]: ['needs_review', null, 'unverified_email_matches_existing_contact'],
      [passwordFresh]: ['new_lead', null, 'no_existing_contact_for_unverified_email'],
      [affiliateOwner]: ['new_lead', null, 'no_existing_contact_for_unverified_email'],
      [referred]: ['new_lead', null, 'no_existing_contact_for_unverified_email'],
      [heldBack]: ['test', null, 'held_back_by_operator'],
    });
    assert.equal(report.rows.find((row) => row.sourceAccountId === linked)!.contactId, linkedContact.contact_id);
    assert.deepEqual(report.counts, { new_lead: 3, existing_match: 2, test: 1, needs_review: 1 });
    assert.equal(report.rows.find((row) => row.sourceAccountId === referred)!.referral?.affiliateId, affiliateId);
    assert.doesNotMatch(JSON.stringify(report), /@|Synthetic Partner|P[0-9a-f]{12}/);

    // Workspace B sees none of workspace A's links or contacts.
    const reportB = await previewPropertyPredatorImportPlan(
      { actorKind: 'user', workspaceId: workspaceB, userId: ownerB, requestId: 'import-plan-integration-b' },
      buildSnapshot(randomUUID(), records, new Date()), reader,
      { reservedDomainsAreTests: false, holdBackAccountIds: [heldBack], baseline: null },
    );
    assert.deepEqual(reportB.counts, { new_lead: 5, existing_match: 0, test: 1, needs_review: 1 });
    assert.equal(
      reportB.rows.find((row) => row.sourceAccountId === passwordFresh)!.reasons[0],
      'unverified_email_matches_existing_contact',
    );
    // A user outside the workspace reads nothing at all.
    const outsider = await previewPropertyPredatorImportPlan(
      { actorKind: 'user', workspaceId: workspaceA, userId: ownerB, requestId: 'import-plan-integration-outsider' },
      buildSnapshot(randomUUID(), records, new Date()), reader,
      { reservedDomainsAreTests: false, baseline: null },
    );
    assert.equal(outsider.counts.existing_match, 0);
  } finally {
    await pool.end();
  }
});
