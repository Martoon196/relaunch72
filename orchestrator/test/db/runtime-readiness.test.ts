import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CREATIVE_STUDIO_CHECKSUM, CREATIVE_STUDIO_MIGRATION } from '../../src/db/creative-studio-schema.js';
import { DIRECT_WA_CHECKSUM, DIRECT_WA_MIGRATION } from '../../src/db/mhp-wa-direct-schema.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Pool, QueryResult } from 'pg';
import { discoverMigrations } from '../../src/db/migrate.js';
import { assertRuntimeSchemaCurrent } from '../../src/db/runtime-readiness.js';
import { WEBINARS_CHECKSUM, WEBINARS_MIGRATION } from '../../src/db/webinar-schema.js';
import { GROUP_HQ_SSO_CHECKSUM, GROUP_HQ_SSO_MIGRATION } from '../../src/db/group-hq-sso-schema.js';
import { OPERATOR_OAUTH_CHECKSUM, OPERATOR_OAUTH_MIGRATION } from '../../src/db/operator-oauth-schema.js';
import { MHP_KITS_CHECKSUM, MHP_KITS_MIGRATION, MHP_KIT_CREDIT_CHECKSUM, MHP_KIT_CREDIT_MIGRATION } from '../../src/db/mhp-kits-schema.js';
import { MHP_WA_OWNER_CHECKSUM, MHP_WA_OWNER_MIGRATION } from '../../src/db/mhp-wa-owner-schema.js';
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

async function fixtureDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-ledger-'));
  await writeFile(path.join(directory, '0001_first.sql'), 'SELECT 1;\n', 'utf8');
  await writeFile(path.join(directory, '0002_second.sql'), 'SELECT 2;\n', 'utf8');
  return directory;
}

function runtimePool(rows: Array<{ filename: string; checksum: string }>): Pick<Pool, 'query'> {
  return {
    query: (async (sql: string) => {
      assert.equal(sql.trim(), '/* database.runtime-schema-readiness */\n     SELECT filename, checksum\n     FROM app_private.runtime_schema_migrations()');
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as QueryResult;
    }) as Pool['query'],
  };
}

test('least-privilege runtime readiness accepts only the exact bundled migration ledger', async () => {
  const directory = await fixtureDirectory();
  const migrations = await discoverMigrations(directory);
  const exact = migrations.map(({ filename, checksum }) => ({ filename, checksum }));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(exact), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(exact.slice(0, 1)), directory), /schema is behind by 1 migration/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    { ...exact[0]!, checksum: '0'.repeat(64) }, exact[1]!,
  ]), directory), /checksum changed/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...exact, exact[0]!]), directory), /invalid runtime migration ledger/);
});

const approvedFinance = {
  filename: '0106_finance_planning_drafts.sql',
  checksum: '422d1766390910417b397bb34607f74a56c8d7744c3f88a84c4ae46e39ae40ba',
};

async function compatibilityFixture(includeFinance = false, lastFilename = '0105_public_social_planner_session_lock.sql') {
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-finance-compat-'));
  const existing = (await discoverMigrations()).slice(0, 105);
  assert.equal(existing.length, 105);
  assert.equal(existing[104]?.filename, '0105_public_social_planner_session_lock.sql');
  await Promise.all(existing.map((migration) =>
    writeFile(path.join(directory, migration.version === 105 ? lastFilename : migration.filename), migration.sql, 'utf8')));
  if (includeFinance) {
    // The known-migration path must use the bundled checksum, never the bridge
    // exception. This fixture is read as source only; no SQL is executed.
    await writeFile(path.join(directory, approvedFinance.filename), 'SELECT 106;\n', 'utf8');
  }
  const migrations = await discoverMigrations(directory);
  return { directory, rows: migrations.map(({ filename, checksum }) => ({ filename, checksum })) };
}

let bridgeFixture: ReturnType<typeof compatibilityFixture> | undefined;
function bridge() { return bridgeFixture ??= compatibilityFixture(); }

test('105 bridge is ready before finance migration with its exact existing ledger', async () => {
  const { directory, rows } = await bridge();
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
});

test('105 bridge is ready after only the exact approved finance migration', async () => {
  const { directory, rows } = await bridge();
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedFinance]), directory));
});

test('105 bridge rejects a different finance checksum', async () => {
  const { directory, rows } = await bridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows, { ...approvedFinance, checksum: '0'.repeat(64) },
  ]), directory), /migration not present in this release/);
});

test('approved finance does not excuse a missing earlier migration', async () => {
  const { directory, rows } = await bridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows.slice(0, -1), approvedFinance,
  ]), directory), /schema is behind by 1 migration/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows.slice(1), approvedFinance,
  ]), directory), /not a contiguous prefix/);
});

test('approved finance does not excuse a changed earlier checksum', async () => {
  const { directory, rows } = await bridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    { ...rows[0]!, checksum: '0'.repeat(64) }, ...rows.slice(1), approvedFinance,
  ]), directory), /checksum changed/);
});

test('105 bridge rejects unknown migration 107 even alongside approved finance', async () => {
  const { directory, rows } = await bridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows, approvedFinance, { filename: '0107_unknown.sql', checksum: 'a'.repeat(64) },
  ]), directory), /migration not present in this release/);
});

test('105 bridge rejects duplicate finance ledger rows before compatibility handling', async () => {
  const { directory, rows } = await bridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows, approvedFinance, approvedFinance,
  ]), directory), /invalid runtime migration ledger/);
});

test('finance compatibility is unavailable to a different bundled prefix', async () => {
  const directory = await fixtureDirectory();
  const rows = (await discoverMigrations(directory)).map(({ filename, checksum }) => ({ filename, checksum }));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows, approvedFinance,
  ]), directory), /migration not present in this release/);
});

test('105 bridge requires the exact approved final bundled migration name', async () => {
  const { directory, rows } = await compatibilityFixture(false, '0105_other.sql');
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows, approvedFinance,
  ]), directory), /migration not present in this release/);
});

test('full 106 application still requires its exact bundled finance migration', async () => {
  const { directory, rows } = await compatibilityFixture(true);
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, -1)), directory), /schema is behind by 1 migration/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows.slice(0, -1), approvedFinance,
  ]), directory), /checksum changed/);
});

const approvedMhpGrowth = {
  filename: '0121_mhp_prospects_learning.sql',
  checksum: 'a39051a348303ffc752ed449322ffee2df5d8dbd2b1a0c49673c7c918500362f',
};

let mhpGrowthFixture: Promise<{ directory: string; rows: Array<{ filename: string; checksum: string }> }> | undefined;
function mhpGrowthBridge() {
  return mhpGrowthFixture ??= (async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-growth-compat-'));
    const bundled = await discoverMigrations();
    const existing = bundled.slice(0, 120);
    assert.equal(existing.length, 120);
    assert.equal(existing[119]?.filename, '0120_mhp_deal_desk_credit.sql');
    await Promise.all(existing.map((migration) => writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
    const migrations = await discoverMigrations(directory);
    return { directory, rows: migrations.map(({ filename, checksum }) => ({ filename, checksum })) };
  })();
}

test('120 bridge accepts the exact 0120 ledger and approved 0121', async () => {
  const { directory, rows } = await mhpGrowthBridge();
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedMhpGrowth]), directory));
});

test('120 bridge rejects a wrong 0121 checksum and an unknown 0122', async () => {
  const { directory, rows } = await mhpGrowthBridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows, { ...approvedMhpGrowth, checksum: '0'.repeat(64) },
  ]), directory), /migration not present in this release/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows, approvedMhpGrowth, { filename: '0122_unknown.sql', checksum: 'a'.repeat(64) },
  ]), directory), /migration not present in this release/);
});

test('approved 0121 cannot hide a missing or changed 0120 ledger row', async () => {
  const { directory, rows } = await mhpGrowthBridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows.slice(0, -1), approvedMhpGrowth,
  ]), directory), /schema is behind by 1 migration/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows.slice(0, -1), { ...rows[119]!, checksum: '0'.repeat(64) }, approvedMhpGrowth,
  ]), directory), /checksum changed/);
});

test('121 release takes the strict bundled migration path', async () => {
  const allMigrations = await discoverMigrations();
  const migrations = allMigrations.slice(0, 122);
  assert.equal(migrations.length, 122);
  assert.equal(migrations[120]?.filename, approvedMhpGrowth.filename);
  assert.equal(migrations[120]?.checksum, approvedMhpGrowth.checksum);
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-121-compat-'));
  await Promise.all(migrations.slice(0, 121).map((migration) =>
    writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
  const rows = migrations.slice(0, 121).map(({ filename, checksum }) => ({ filename, checksum }));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, -1)), directory), /schema is behind by 1 migration/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows.slice(0, -1), { ...approvedMhpGrowth, checksum: '0'.repeat(64) },
  ]), directory), /checksum changed/);
  const approvedSmsPhone = {
    filename: '0122_property_predator_sms_phone_verification.sql',
    checksum: '52904bc9e50db657c537f6033814455db185e30877091196b47ea586aed60e8d',
  };
  await assert.doesNotReject(assertRuntimeSchemaCurrent(
    runtimePool([...rows, approvedSmsPhone]), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows, { ...approvedSmsPhone, checksum: '0'.repeat(64) },
  ]), directory), /migration not present in this release/);
  const previousRelease = await marketingBridge();
  await assert.doesNotReject(assertRuntimeSchemaCurrent(
    runtimePool(migrations.map(({ filename, checksum }) => ({ filename, checksum }))), previousRelease.directory));
  await assert.rejects(assertRuntimeSchemaCurrent(
    runtimePool(rows), previousRelease.directory), /schema is behind by 2 migration/);
});

test('123 ACL repair accepts exact 122 cutover and requires the eventual exact ledger', async () => {
  const { rows, directory } = await marketingBridge();
  assert.equal(rows.length, 123);
  assert.deepEqual(rows[122], {
    filename: '0123_sms_phone_receipt_trigger_acl.sql',
    checksum: '094d3118a85131c099749ecd000c4c4b9141ea6ba00e8c643190fa5cf5a1554d',
  });
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, 122)), directory));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows.slice(0, 122), { ...rows[122]!, checksum: '0'.repeat(64) },
  ]), directory), /checksum changed/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, 121)), directory),
    /schema is behind by 2 migration/);
});

const approvedMarketing = {
  filename: '0124_mhp_brand_marketing_workspace.sql',
  checksum: '6d17547dc37070b736f23e2a7906dc40739b66c50de262eacdbe9ace7e011209',
};
let marketingFixture: Promise<{ directory: string; rows: Array<{ filename: string; checksum: string }> }> | undefined;
function marketingBridge() {
  return marketingFixture ??= (async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-marketing-compat-'));
    const prefix = (await discoverMigrations()).slice(0, 123);
    assert.equal(prefix.length, 123);
    await Promise.all(prefix.map(migration => writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
    return { directory, rows: prefix.map(({ filename, checksum }) => ({ filename, checksum })) };
  })();
}

test('123 marketing bridge accepts exact123 and only the approved124 ledger', async () => {
  const { directory, rows } = await marketingBridge();
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedMarketing]), directory));
});

test('123 marketing bridge rejects wrong124 checksum, duplicate124 and unknown125', async () => {
  const { directory, rows } = await marketingBridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows,
    { ...approvedMarketing, checksum: '0'.repeat(64) }]), directory), /migration not present in this release/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedMarketing, approvedMarketing]), directory), /invalid runtime migration ledger/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedMarketing,
    { filename: '0125_unknown.sql', checksum: 'a'.repeat(64) }]), directory), /migration not present in this release/);
});

test('marketing124 cannot hide a missing123, changed prefix or non-contiguous ledger', async () => {
  const { directory, rows } = await marketingBridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows.slice(0, 122), approvedMarketing]), directory), /migration not present in this release/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    { ...rows[0]!, checksum: '0'.repeat(64) }, ...rows.slice(1), approvedMarketing]), directory), /checksum changed/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows.slice(1), approvedMarketing]), directory), /not a contiguous prefix/);
});

test('marketing bridge requires the exact bundled123 tail and is unavailable to other releases', async () => {
  const { rows } = await marketingBridge();
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-marketing-wrong-tail-'));
  const prefix = (await discoverMigrations()).slice(0, 123);
  await Promise.all(prefix.map(migration => writeFile(path.join(directory, migration.filename),
    migration.version === 123 ? 'SELECT 123;\n' : migration.sql, 'utf8')));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedMarketing]), directory), /checksum changed|migration not present/);
  const unrelated = await fixtureDirectory();
  const unrelatedRows = (await discoverMigrations(unrelated)).map(({ filename, checksum }) => ({ filename, checksum }));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...unrelatedRows, approvedMarketing]), unrelated), /migration not present/);
});

test('final124 application strictly requires its exact bundled124 and all earlier migrations', async () => {
  const { directory, rows } = await webinarBridge();
  assert.equal(rows.length, 124);
  assert.deepEqual(rows[123], approvedMarketing);
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, 123)), directory), /schema is behind by 1 migration/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, 122)), directory), /schema is behind by 2 migration/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([
    ...rows.slice(0, 123), { ...approvedMarketing, checksum: '0'.repeat(64) }]), directory), /checksum changed/);
});

const approvedWebinarReader = {
  filename: '0125_mhp_webinar_lead_candidates.sql',
  checksum: '91bd726210fe34fa4edf46565f6c5f48d9005a6a177d735d808101d44f41c259',
};
let webinarFixture: Promise<{ directory: string; rows: Array<{ filename: string; checksum: string }> }> | undefined;
function webinarBridge() {
  return webinarFixture ??= (async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-webinar-compat-'));
    const prefix = (await discoverMigrations()).slice(0, 124);
    assert.equal(prefix.length, 124);
    await Promise.all(prefix.map(migration => writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
    return { directory, rows: prefix.map(({ filename, checksum }) => ({ filename, checksum })) };
  })();
}

test('124 reader bridge accepts exact124 and exact125 while rejecting changed, duplicate and future rows', async () => {
  const { directory, rows } = await webinarBridge();
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedWebinarReader]), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, { ...approvedWebinarReader, checksum: '0'.repeat(64) }]), directory), /migration not present/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedWebinarReader, approvedWebinarReader]), directory), /invalid runtime migration ledger/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedWebinarReader, { filename: '0126_unknown.sql', checksum: 'a'.repeat(64) }]), directory), /migration not present/);
});

test('reader125 cannot hide missing124 or corrupt earlier ledger rows', async () => {
  const { directory, rows } = await webinarBridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows.slice(0, 123), approvedWebinarReader]), directory), /migration not present/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([{ ...rows[0]!, checksum: '0'.repeat(64) }, ...rows.slice(1), approvedWebinarReader]), directory), /checksum changed/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows.slice(1), approvedWebinarReader]), directory), /not a contiguous prefix/);
});

test('reader125 bridge is unavailable to the old123 prefix', async () => {
  const { directory, rows } = await marketingBridge();
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, approvedMarketing, approvedWebinarReader]), directory), /migration not present/);
});

test('133 recovery bridge accepts only the exact additive MHP event phone 0134', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-event-compat-'));
  const prefix = (await discoverMigrations()).slice(0, 133);
  await Promise.all(prefix.map(migration => writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
  const rows = prefix.map(({ filename, checksum }) => ({ filename, checksum }));
  assert.equal(rows.length, 133);
  assert.deepEqual(rows[132], { filename: '0133_seo_blog_social_dispatch_reservations.sql', checksum: '457402d6dc48129fe457044564a99720061bdc2e701e84ddbbb9cd957bba591f' });
  const eventPhone = { filename: '0134_mhp_event_phone_programme.sql', checksum: 'c3480208038aace2211f7a50cf64cb6cda45bedce980d274bdb661a7b9466e33' };
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool([...rows, eventPhone]), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, { ...eventPhone, checksum: '0'.repeat(64) }]), directory), /migration not present/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, eventPhone, { filename: '0135_unknown.sql', checksum: 'a'.repeat(64) }]), directory), /migration not present/);
  const priorChanged = rows.map((row, index) => index === 132 ? { ...row, checksum: '0'.repeat(64) } : row);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...priorChanged, eventPhone]), directory), /migration not present/);
});

test('134 recovery bridge accepts only the exact additive MHP signup handoff 0135', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-signup-compat-'));
  const prefix = (await discoverMigrations()).slice(0, 134);
  await Promise.all(prefix.map(migration => writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
  const rows = prefix.map(({ filename, checksum }) => ({ filename, checksum }));
  assert.equal(rows.length, 134);
  assert.deepEqual(rows[133], { filename: '0134_mhp_event_phone_programme.sql', checksum: 'c3480208038aace2211f7a50cf64cb6cda45bedce980d274bdb661a7b9466e33' });
  const signup = { filename: '0135_mhp_event_phone_signup_handoff.sql', checksum: '9f73caa543ac243304063866897c4900301c4bb64bcf7f6d238cd668c8cc2be2' };
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool([...rows, signup]), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, { ...signup, checksum: '0'.repeat(64) }]), directory), /migration not present/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, signup, { filename: '0136_unknown.sql', checksum: 'a'.repeat(64) }]), directory), /migration not present/);
  const priorChanged = rows.map((row, index) => index === 133 ? { ...row, checksum: '0'.repeat(64) } : row);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...priorChanged, signup]), directory), /migration not present/);
});

test('final134 SMS runtime preserves SEO131–133 and strictly requires exact134', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-final134-'));
  const prefix = (await discoverMigrations()).slice(0, 134);
  await Promise.all(prefix.map(migration => writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
  const rows = prefix.map(({ filename, checksum }) => ({ filename, checksum }));
  assert.equal(rows.length, 134);
  assert.deepEqual(rows[127], { filename: '0128_mhp_sequence_capture_entry.sql', checksum: '09b35b4eaf6e934c8f560e8d9d645bd3b9f37a34268f77f4afd974ecd1b54e97' });
  assert.deepEqual(rows[128], { filename: '0129_mhp_local_channel_drafts.sql', checksum: '649ba68b60954b6e76d4e702511321e59eff0785128051ed7b81f968abe1b57a' });
  assert.deepEqual(rows[129], { filename: '0130_mhp_owned_sms_pilot.sql', checksum: 'e6bb5be3a87e0fde3e29d3f47edde1c5daf8492f4c368f80e2e4335f5b239797' });
  assert.deepEqual(rows[130], { filename: '0131_seo_blog_engine.sql', checksum: '904c4651c51da6507370ca7eb2f271ca0347a27d76c60b0f24a19aba01695784' });
  assert.deepEqual(rows[131], { filename: '0132_seo_blog_social_promotion.sql', checksum: '6a413abf1e1f04c7ce7cfa181c2ee6c7ced7b0155fcc2c4106ff860c98fa03cb' });
  assert.deepEqual(rows[132], { filename: '0133_seo_blog_social_dispatch_reservations.sql', checksum: '457402d6dc48129fe457044564a99720061bdc2e701e84ddbbb9cd957bba591f' });
  assert.deepEqual(rows[133], { filename: '0134_mhp_event_phone_programme.sql', checksum: 'c3480208038aace2211f7a50cf64cb6cda45bedce980d274bdb661a7b9466e33' });
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, 133)), directory), /schema is behind by 1 migration/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, 132)), directory), /schema is behind by 2 migration/);
  for (const at of [0, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133]) {
    const corrupt = rows.map((row, index) => index === at ? { ...row, checksum: '0'.repeat(64) } : row);
    await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(corrupt), directory), /checksum changed/);
  }
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows.slice(0, 129), rows[130]!]), directory), /not a contiguous prefix/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, rows[130]!]), directory), /invalid runtime migration ledger/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, { filename: '0135_unknown.sql', checksum: 'a'.repeat(64) }]), directory), /migration not present/);
});

test('final135 signup handoff runtime requires exact135 and preserves prior ledger', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-signup135-'));
  const prefix = (await discoverMigrations()).slice(0,135);
  await Promise.all(prefix.map(migration => writeFile(path.join(directory,migration.filename),migration.sql,'utf8')));
  const rows = prefix.map(({filename,checksum})=>({filename,checksum}));
  assert.equal(rows.length, 135);
  assert.deepEqual(rows[134], { filename: '0135_mhp_event_phone_signup_handoff.sql', checksum: '9f73caa543ac243304063866897c4900301c4bb64bcf7f6d238cd668c8cc2be2' });
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows),directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0, 134)),directory), /schema is behind by 1 migration/);
  const changed = rows.map((row, index) => index === 134 ? { ...row, checksum: '0'.repeat(64) } : row);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(changed),directory), /checksum changed/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, { filename: '0136_unknown.sql', checksum: 'a'.repeat(64) }]),directory), /migration not present/);
});

test('135 recovery bridge accepts only exact136 and preserves all prior checks', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-webinar136-compat-'));
  const prefix = (await discoverMigrations()).slice(0, 135);
  assert.equal(prefix.length, 135);
  await Promise.all(prefix.map(migration => writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
  const rows = prefix.map(({ filename, checksum }) => ({ filename, checksum }));
  const applications = { filename: '0136_mhp_webinar_applications.sql', checksum: '9bf6605cdc536794fae989964542eb8253cdd49ebd995d3e6dd346c01c746139' };
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows), directory));
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool([...rows, applications]), directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, { ...applications, checksum: '0'.repeat(64) }]), directory), /migration not present/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, applications, applications]), directory), /invalid runtime migration ledger/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows, applications, { filename: '0137_unknown.sql', checksum: 'a'.repeat(64) }]), directory), /migration not present/);
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows.slice(0, 134), applications]), directory), /migration not present/);
  for (const at of [0, 120, 123, 125, 126, 127, 130, 131, 132, 133, 134]) {
    const changed = rows.map((row, index) => index === at ? { ...row, checksum: '0'.repeat(64) } : row);
    await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...changed, applications]), directory), /checksum changed|migration not present/);
  }
});

test('final136 capable runtime stays strict for new applications and every historical row', async()=>{
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-mhp-applications136-'));
  const prefix = (await discoverMigrations()).slice(0,136);
  await Promise.all(prefix.map(migration => writeFile(path.join(directory,migration.filename),migration.sql,'utf8')));
  const rows=prefix.map(({filename,checksum})=>({filename,checksum}));
  assert.equal(rows.length,136);
  assert.deepEqual(rows[135],{filename:'0136_mhp_webinar_applications.sql',checksum:'9bf6605cdc536794fae989964542eb8253cdd49ebd995d3e6dd346c01c746139'});
  await assert.doesNotReject(assertRuntimeSchemaCurrent(runtimePool(rows),directory));
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(rows.slice(0,135)),directory),/schema is behind by 1 migration/);
  for(const at of [0,120,123,125,126,127,130,131,132,133,134,135]){
    const changed=rows.map((row,index)=>index===at?{...row,checksum:'0'.repeat(64)}:row);
    await assert.rejects(assertRuntimeSchemaCurrent(runtimePool(changed),directory),/checksum changed/);
  }
  await assert.rejects(assertRuntimeSchemaCurrent(runtimePool([...rows,{filename:'0137_unknown.sql',checksum:'a'.repeat(64)}]),directory),/migration not present/);
});

test('WhatsApp141 runtime strictly requires141, defaults140, creators139, methods138 and every prior ledger row', async () => {
  // Render also runs this suite while the temporary deployment bridge is set.
  // Strict-mode assertions must not inherit that service environment.
  // Pinned to the 141 release's own bundle: later releases add migrations after it.
  const directory = await mkdtemp(path.join(tmpdir(), 'r72-runtime-whatsapp141-'));
  const prefix = (await discoverMigrations()).slice(0, 141);
  await Promise.all(prefix.map(migration => writeFile(path.join(directory, migration.filename), migration.sql, 'utf8')));
  const assertStrictSchemaCurrent = (pool: Pick<Pool, 'query'>) => assertRuntimeSchemaCurrent(pool, directory, {});
  const rows=prefix.map(({filename,checksum})=>({filename,checksum}));
  assert.equal(rows.length,141);
  assert.deepEqual(rows[140],{filename:'0141_mhp_event_whatsapp_programme.sql',checksum:'f2a7617a925f39d41ac3a606de9f9dd864b52a2725d8ed7c89d37737c4fe747c'});
  assert.equal(rows[137]!.filename,'0138_seo_blog_method_packs.sql');
  assert.match(rows[137]!.checksum,/^[0-9a-f]{64}$/);
  assert.equal(rows[138]!.filename,'0139_method_evidence_campaign_creators.sql');
  assert.equal(rows[139]!.filename,'0140_private_method_automatic_defaults.sql');
  assert.deepEqual(rows[135],{filename:'0136_mhp_webinar_applications.sql',checksum:'9bf6605cdc536794fae989964542eb8253cdd49ebd995d3e6dd346c01c746139'});
  assert.deepEqual(rows[136],{filename:'0137_seo_blog_media_storage.sql',checksum:'ff85dc3ee825e2529333fc8efb0de070a05e43786717d9ae279aa469e41e1255'});
  await assert.doesNotReject(assertStrictSchemaCurrent(runtimePool(rows)));
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.slice(0,137))),/schema is behind by 4 migration/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.slice(0,138))),/schema is behind by 3 migration/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.slice(0,139))),/schema is behind by 2 migration/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.filter((_,i)=>i!==135))),/not a contiguous prefix at 0137_seo_blog_media_storage.sql/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.slice(0,140))),/schema is behind by 1 migration/);
  for (const at of [0,120,123,125,126,127,130,131,132,133,134,135,136,137,138,139,140]) {
    const changed=rows.map((row,index)=>index===at?{...row,checksum:'0'.repeat(64)}:row);
    await assert.rejects(assertStrictSchemaCurrent(runtimePool(changed)),/checksum changed/);
  }
  await assert.rejects(assertStrictSchemaCurrent(runtimePool([...rows,{filename:'0142_unknown.sql',checksum:'a'.repeat(64)}])),/migration not present/);
});


test('payments142 release is ready before and after its exact additive 0142, and strict otherwise', async () => {
  const prefix=(await discoverMigrations()).slice(0,142);
  const directory=await mkdtemp(path.join(tmpdir(),'r72-payments142-'));
  await Promise.all(prefix.map(m=>writeFile(path.join(directory,m.filename),m.sql,'utf8')));
  const assertStrictSchemaCurrent = (pool: Pick<Pool, 'query'>) => assertRuntimeSchemaCurrent(pool, directory, {});
  const rows=prefix.map(({filename,checksum})=>({filename,checksum}));
  assert.equal(rows.length,142);
  assert.deepEqual(rows[140],{filename:'0141_mhp_event_whatsapp_programme.sql',checksum:'f2a7617a925f39d41ac3a606de9f9dd864b52a2725d8ed7c89d37737c4fe747c'});
  assert.deepEqual(rows[141],{filename:'0142_mhp_payments_live.sql',checksum:'2f5ee2ad95de6244a080d20120b106820536eca8f0df5ca6a8a124c8e78f910d'});
  // Deployed to every consumer first: the exact 0141 ledger with only 0142 pending is ready.
  await assert.doesNotReject(assertStrictSchemaCurrent(runtimePool(rows.slice(0,141))));
  // After the migration it is strict as usual.
  await assert.doesNotReject(assertStrictSchemaCurrent(runtimePool(rows)));
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.slice(0,140))),/schema is behind by 2 migration/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.slice(0,137))),/schema is behind by 5 migration/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool([...rows.slice(0,141),{...rows[141]!,checksum:'0'.repeat(64)}])),/checksum changed|migration not present/);
  for (const at of [0,120,135,136,137,138,139,140]) {
    const changed=rows.slice(0,141).map((row,index)=>index===at?{...row,checksum:'0'.repeat(64)}:row);
    await assert.rejects(assertStrictSchemaCurrent(runtimePool(changed)),/checksum changed/);
  }
  await assert.rejects(assertStrictSchemaCurrent(runtimePool([...rows,{filename:'0143_unknown.sql',checksum:'a'.repeat(64)}])),/migration not present/);
});

async function prefixDirectory(count:number,label:string):Promise<string>{
  const prefix=(await discoverMigrations()).slice(0,count);
  const directory=await mkdtemp(path.join(tmpdir(),`r72-${label}-`));
  await Promise.all(prefix.map(m=>writeFile(path.join(directory,m.filename),m.sql,'utf8')));
  return directory;
}

test('MHP inbox 143 cutover and recovery accept only the exact adjacent ledgers', async()=>{
  // The exact 143-file release the MHP inbox shipped, reconstructed from today's source (later files are a separate release).
  const shipped=(await discoverMigrations()).slice(0,143);
  const bundle=await mkdtemp(path.join(tmpdir(),'r72-mhp143-'));
  await Promise.all(shipped.map(m=>writeFile(path.join(bundle,m.filename),m.sql,'utf8')));
  const rows=shipped.slice(0,142).map(({filename,checksum})=>({filename,checksum}));
  const successor={filename:'0143_mhp_whatsapp_direct_inbox.sql',checksum:'69eae7f9f1672973b6dcf72fd093922df7cf94580da9f535e063a1fa886bc42e'};
  const check=(dbRows:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(dbRows),bundle,{});
  await check(rows);
  await check([...rows,successor]);
  await assert.rejects(check([...rows,{...successor,checksum:'a'.repeat(64)}]));
  await assert.rejects(check([...rows.slice(0,-1),successor]));
  await assert.rejects(check([...rows,successor,{filename:'0144_unreviewed.sql',checksum:'a'.repeat(64)}]));
});

test('creative144 release is ready only on the exact applied MHP 0143 ledger with 0144 pending, never during the 0143 cut-over', async () => {
  const directory=await prefixDirectory(144,'creative144');
  const assertStrictSchemaCurrent = (pool: Pick<Pool, 'query'>) => assertRuntimeSchemaCurrent(pool, directory, {});
  const rows=(await discoverMigrations()).slice(0,144).map(({filename,checksum})=>({filename,checksum}));
  assert.equal(rows.length,144);
  assert.deepEqual(rows[141],{filename:'0142_mhp_payments_live.sql',checksum:'2f5ee2ad95de6244a080d20120b106820536eca8f0df5ca6a8a124c8e78f910d'});
  assert.deepEqual(rows[142],{filename:DIRECT_WA_MIGRATION,checksum:DIRECT_WA_CHECKSUM});
  assert.deepEqual(rows[143],{filename:CREATIVE_STUDIO_MIGRATION,checksum:CREATIVE_STUDIO_CHECKSUM});
  // Deployed to every consumer before 0144 is applied: exact 0143 ledger, only 0144 pending.
  await assert.doesNotReject(assertStrictSchemaCurrent(runtimePool(rows.slice(0,143))));
  await assert.doesNotReject(assertStrictSchemaCurrent(runtimePool(rows)));
  // Not a substitute for the MHP inbox cut-over: 0143 must already be applied (and 0142 before it).
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.slice(0,142))),/schema is behind by 2 migration/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool(rows.slice(0,141))),/schema is behind by 3 migration/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool([...rows.slice(0,142),{...rows[142]!,checksum:'0'.repeat(64)}])),/checksum changed/);
  await assert.rejects(assertStrictSchemaCurrent(runtimePool([...rows.slice(0,143),{...rows[143]!,checksum:'0'.repeat(64)}])),/checksum changed|migration not present/);
  for (const at of [0,120,136,140,141,142]) {
    const changed=rows.slice(0,143).map((row,index)=>index===at?{...row,checksum:'0'.repeat(64)}:row);
    await assert.rejects(assertStrictSchemaCurrent(runtimePool(changed)),/checksum changed/);
  }
  await assert.rejects(assertStrictSchemaCurrent(runtimePool([...rows,{filename:'0145_unknown.sql',checksum:'a'.repeat(64)}])),/migration not present/);
});

test('webinars146 cutover and prepared limits145 recovery require the exact applied limits ledger', async()=>{
  // The exact 146-file native webinars release, reconstructed from today's source (147 is a separate release).
  const all=(await discoverMigrations()).slice(0,146).map(({filename,checksum})=>({filename,checksum}));
  assert.equal(all.length,146);
  assert.equal(all[144]!.filename,'0145_seo_owner_limits.sql');
  assert.equal(all[144]!.checksum,'5cfa689e208bb4cf2197451dd04b00d2a214e1368887106e005b2e26e0a664df');
  assert.deepEqual(all[145],{filename:WEBINARS_MIGRATION,checksum:WEBINARS_CHECKSUM});
  const through145=all.slice(0,145), native=all[145]!;
  const releaseDir=await prefixDirectory(146,'native146-release');
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),releaseDir,{});
  await capable(through145); await capable(all);
  await assert.rejects(capable(all.slice(0,144)),/schema is behind by 2/);
  await assert.rejects(capable([...through145,{...native,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,144),native]),/not a contiguous prefix|behind/);
  const recoveryDir=await prefixDirectory(145,'limits145-native146-recovery');
  const recovery=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),recoveryDir,{});
  await recovery(through145); await recovery(all);
  await assert.rejects(recovery([...through145,{...native,checksum:'0'.repeat(64)}]),/migration not present/);
  await assert.rejects(recovery([...all.slice(0,144),native]),/migration not present|not a contiguous prefix/);
  for(const at of [0,120,136,140,141,142,143,144]) {
    const changed=all.map((r,i)=>i===at?{...r,checksum:'0'.repeat(64)}:r);
    await assert.rejects(capable(changed),/checksum changed/);
    await assert.rejects(recovery(changed),/checksum changed|migration not present/);
  }
  await assert.rejects(capable([...all,{filename:'0147_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  await assert.rejects(recovery([...all,{filename:'0147_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The released 146 binary stays ready once exactly the reviewed Group HQ 147 is applied, and nothing else.
  const ghq=(await discoverMigrations())[146]!;
  assert.deepEqual({filename:ghq.filename,checksum:ghq.checksum},{filename:GROUP_HQ_SSO_MIGRATION,checksum:GROUP_HQ_SSO_CHECKSUM});
  await capable([...all,{filename:ghq.filename,checksum:ghq.checksum}]);
  await assert.rejects(capable([...all,{filename:ghq.filename,checksum:'0'.repeat(64)}]),/migration not present/);
  await assert.rejects(capable([...through145,{filename:ghq.filename,checksum:ghq.checksum}]),/migration not present|not a contiguous prefix/);
});

test('Group HQ 147 cutover requires the exact applied native146 ledger and nothing beyond it', async()=>{
  // The exact 147-file Group HQ release, reconstructed from today's source (148 is a separate release).
  const all=(await discoverMigrations()).slice(0,147).map(({filename,checksum})=>({filename,checksum}));
  assert.equal(all.length,147);
  assert.deepEqual(all[145],{filename:WEBINARS_MIGRATION,checksum:WEBINARS_CHECKSUM});
  assert.deepEqual(all[146],{filename:GROUP_HQ_SSO_MIGRATION,checksum:GROUP_HQ_SSO_CHECKSUM});
  const through146=all.slice(0,146), ghq=all[146]!;
  const releaseDir=await prefixDirectory(147,'ghq147-release');
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),releaseDir,{});
  await capable(through146); await capable(all);
  await assert.rejects(capable(all.slice(0,145)),/schema is behind by 2/);
  await assert.rejects(capable([...through146,{...ghq,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,145),ghq]),/not a contiguous prefix|behind/);
  for(const at of [0,120,140,144,145]) {
    const changed=all.map((r,i)=>i===at?{...r,checksum:'0'.repeat(64)}:r);
    await assert.rejects(capable(changed),/checksum changed/);
  }
  await assert.rejects(capable([...all,{filename:'0148_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The released 147 binary stays ready once exactly the reviewed operator OAuth 148 is applied, and nothing else.
  const oauth=(await discoverMigrations())[147]!;
  assert.deepEqual({filename:oauth.filename,checksum:oauth.checksum},{filename:OPERATOR_OAUTH_MIGRATION,checksum:OPERATOR_OAUTH_CHECKSUM});
  await capable([...all,{filename:oauth.filename,checksum:oauth.checksum}]);
  await assert.rejects(capable([...all,{filename:oauth.filename,checksum:'0'.repeat(64)}]),/migration not present/);
  await assert.rejects(capable([...through146,{filename:oauth.filename,checksum:oauth.checksum}]),/migration not present|not a contiguous prefix/);
});

test('"Connect email" release 2 (156) cutover requires the exact applied "Connect email" 155 and nothing beyond it', async()=>{
  // The exact 156-file release 2, reconstructed from today's source (157 is a separate release).
  const all=(await discoverMigrations()).slice(0,156).map(({filename,checksum})=>({filename,checksum}));
  const releaseDir=await prefixDirectory(156,'protect156-cutover');
  assert.equal(all.length,156);
  assert.deepEqual(all[155],{filename:EMAIL_PROTECTION_MIGRATION,checksum:EMAIL_PROTECTION_CHECKSUM});
  assert.deepEqual(all[154],{filename:EMAIL_CONNECTION_MIGRATION,checksum:EMAIL_CONNECTION_CHECKSUM});
  const through155=all.slice(0,155), protection=all[155]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),releaseDir,{});
  await capable(through155); await capable(all);
  await assert.rejects(capable(all.slice(0,154)),/schema is behind by 2/);
  await assert.rejects(capable([...through155,{...protection,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,154),protection]),/not a contiguous prefix|behind/);
  await assert.rejects(capable([...through155.slice(0,154),{...through155[154]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...through155.slice(0,153),{...through155[153]!,checksum:'0'.repeat(64)},through155[154]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0157_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('"Connect email" allow-list (157) cutover requires the exact applied release 2 (156) and nothing beyond it', async()=>{
  // The exact 157-file allow-list release, reconstructed from today's source (158 is a separate release).
  const all=(await discoverMigrations()).slice(0,157).map(({filename,checksum})=>({filename,checksum}));
  const releaseDir=await prefixDirectory(157,'allow157-cutover');
  assert.equal(all.length,157);
  assert.deepEqual(all[156],{filename:EMAIL_ALLOWLIST_MIGRATION,checksum:EMAIL_ALLOWLIST_CHECKSUM});
  assert.deepEqual(all[155],{filename:EMAIL_PROTECTION_MIGRATION,checksum:EMAIL_PROTECTION_CHECKSUM});
  const through156=all.slice(0,156), allowlist=all[156]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),releaseDir,{});
  await capable(through156); await capable(all);
  await assert.rejects(capable(all.slice(0,155)),/schema is behind by 2/);
  await assert.rejects(capable([...through156,{...allowlist,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,155),allowlist]),/not a contiguous prefix|behind/);
  await assert.rejects(capable([...through156.slice(0,155),{...through156[155]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...through156.slice(0,154),{...through156[154]!,checksum:'0'.repeat(64)},through156[155]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0158_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('Affiliate Studio data layer (158) cutover requires the exact applied allow-list (157) and release 2 (156), and nothing beyond it', async()=>{
  // The exact 158-file Affiliate Studio release, reconstructed from today's source (159 is a separate release).
  const all=(await discoverMigrations()).slice(0,158).map(({filename,checksum})=>({filename,checksum}));
  const releaseDir=await prefixDirectory(158,'affiliate158-cutover');
  assert.equal(all.length,158);
  assert.deepEqual(all[157],{filename:AFFILIATE_MIGRATION,checksum:AFFILIATE_CHECKSUM});
  assert.deepEqual(all[156],{filename:EMAIL_ALLOWLIST_MIGRATION,checksum:EMAIL_ALLOWLIST_CHECKSUM});
  assert.deepEqual(all[155],{filename:EMAIL_PROTECTION_MIGRATION,checksum:EMAIL_PROTECTION_CHECKSUM});
  const through157=all.slice(0,157), affiliate=all[157]!;
  const capable=(rows:typeof all,dir:string=releaseDir)=>assertRuntimeSchemaCurrent(runtimePool(rows),dir,{});
  // Exactly 0158 pending, or applied: ready.
  await capable(through157); await capable(all);
  // Two pending (0157 and 0158): not ready.
  await assert.rejects(capable(all.slice(0,156)),/schema is behind by 2/);
  // 0158 applied with another checksum, or out of order: not ready.
  await assert.rejects(capable([...through157,{...affiliate,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,156),affiliate]),/not a contiguous prefix|behind/);
  // 0157 or 0156 not exactly as released: not ready.
  await assert.rejects(capable([...through157.slice(0,156),{...through157[156]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...through157.slice(0,155),{...through157[155]!,checksum:'0'.repeat(64)},through157[156]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0159_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // A build whose 0158 file was renamed, or changed by one byte, is not admitted while it is pending.
  const source=await discoverMigrations();
  const variant=async(label:string,name:string,sql:string)=>{
    const dir=await mkdtemp(path.join(tmpdir(),`r72-affiliate158-${label}-`));
    await Promise.all(source.slice(0,157).map(m=>writeFile(path.join(dir,m.filename),m.sql,'utf8')));
    await writeFile(path.join(dir,name),sql,'utf8');
    return dir;
  };
  const sql=source[157]!.sql;
  const renamed=await variant('renamed','0158_affiliate_studio_v2.sql',sql);
  await assert.rejects(capable(through157,renamed),/schema is behind by 1 migration\(s\); first pending: 0158_affiliate_studio_v2\.sql/);
  const altered=await variant('altered',AFFILIATE_MIGRATION,sql.replace('SET LOCAL lock_timeout=\'5s\';','SET LOCAL lock_timeout=\'6s\';'));
  await assert.rejects(capable(through157,altered),/schema is behind by 1 migration\(s\); first pending: 0158_affiliate_studio\.sql/);
  const extraByte=await variant('byte',AFFILIATE_MIGRATION,sql+' ');
  await assert.rejects(capable(through157,extraByte),/schema is behind by 1/);
  // CRLF line endings are the same file (the runner hashes the LF-normalised text).
  const crlf=await variant('crlf',AFFILIATE_MIGRATION,sql.replace(/\n/g,'\r\n'));
  await capable(through157,crlf);
  // The pinned identity is the file's real sha-256.
  assert.equal(createHash('sha256').update(sql,'utf8').digest('hex'),AFFILIATE_CHECKSUM);
});

test('book trigger retirement (159) cutover requires the exact applied Affiliate Studio data layer (158) and allow-list (157), and nothing beyond it', async()=>{
  // The exact 159-file release, reconstructed from today's source (160 is a separate release).
  const all=(await discoverMigrations()).slice(0,159).map(({filename,checksum})=>({filename,checksum}));
  const releaseDir=await prefixDirectory(159,'book159-cutover');
  assert.equal(all.length,159);
  assert.deepEqual(all[158],{filename:MHP_BOOK_CRM_MIGRATION,checksum:MHP_BOOK_CRM_CHECKSUM});
  assert.deepEqual(all[157],{filename:AFFILIATE_MIGRATION,checksum:AFFILIATE_CHECKSUM});
  assert.deepEqual(all[156],{filename:EMAIL_ALLOWLIST_MIGRATION,checksum:EMAIL_ALLOWLIST_CHECKSUM});
  const through158=all.slice(0,158), retire=all[158]!;
  const capable=(rows:typeof all,dir:string=releaseDir)=>assertRuntimeSchemaCurrent(runtimePool(rows),dir,{});
  // Exactly 0159 pending (the code goes out first), or applied: ready.
  await capable(through158); await capable(all);
  // Two pending (0158 and 0159): not ready.
  await assert.rejects(capable(all.slice(0,157)),/schema is behind by 2/);
  // 0159 applied with another checksum, or out of order: not ready.
  await assert.rejects(capable([...through158,{...retire,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,157),retire]),/not a contiguous prefix|behind/);
  // 0158 or 0157 not exactly as released: not ready.
  await assert.rejects(capable([...through158.slice(0,157),{...through158[157]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...through158.slice(0,156),{...through158[156]!,checksum:'0'.repeat(64)},through158[157]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0160_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // A build whose 0159 file was renamed, or changed by one byte, is not admitted while it is pending.
  const source=await discoverMigrations();
  const variant=async(label:string,name:string,sql:string)=>{
    const dir=await mkdtemp(path.join(tmpdir(),`r72-book159-${label}-`));
    await Promise.all(source.slice(0,158).map(m=>writeFile(path.join(dir,m.filename),m.sql,'utf8')));
    await writeFile(path.join(dir,name),sql,'utf8');
    return dir;
  };
  const sql=source[158]!.sql;
  const renamed=await variant('renamed','0159_mhp_book_crm_v2.sql',sql);
  await assert.rejects(capable(through158,renamed),/schema is behind by 1 migration\(s\); first pending: 0159_mhp_book_crm_v2\.sql/);
  const altered=await variant('altered',MHP_BOOK_CRM_MIGRATION,sql.replace('SET LOCAL lock_timeout=\'5s\';','SET LOCAL lock_timeout=\'6s\';'));
  await assert.rejects(capable(through158,altered),/schema is behind by 1 migration\(s\); first pending: 0159_mhp_book_crm\.sql/);
  const extraByte=await variant('byte',MHP_BOOK_CRM_MIGRATION,sql+' ');
  await assert.rejects(capable(through158,extraByte),/schema is behind by 1/);
  const crlf=await variant('crlf',MHP_BOOK_CRM_MIGRATION,sql.replace(/\n/g,'\r\n'));
  await capable(through158,crlf);
  assert.equal(createHash('sha256').update(sql,'utf8').digest('hex'),MHP_BOOK_CRM_CHECKSUM);
});

test('named staff (160) cutover requires the exact applied book trigger retirement (159) and Affiliate Studio (158), and nothing beyond it', async()=>{
  // The exact 160-file release, reconstructed from today's source (161 is a separate release).
  const all=(await discoverMigrations()).slice(0,160).map(({filename,checksum})=>({filename,checksum}));
  const releaseDir=await prefixDirectory(160,'staff160-cutover');
  assert.equal(all.length,160);
  assert.deepEqual(all[159],{filename:GROUP_HQ_STAFF_MIGRATION,checksum:GROUP_HQ_STAFF_CHECKSUM});
  assert.deepEqual(all[158],{filename:MHP_BOOK_CRM_MIGRATION,checksum:MHP_BOOK_CRM_CHECKSUM});
  const through159=all.slice(0,159), staff=all[159]!;
  const capable=(rows:typeof all,dir:string=releaseDir)=>assertRuntimeSchemaCurrent(runtimePool(rows),dir,{});
  // Exactly 0160 pending (the code goes out first), or applied: ready.
  await capable(through159); await capable(all);
  // Two pending (0159 and 0160): not ready.
  await assert.rejects(capable(all.slice(0,158)),/schema is behind by 2/);
  // 0160 applied with another checksum, or out of order: not ready.
  await assert.rejects(capable([...through159,{...staff,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,158),staff]),/not a contiguous prefix|behind/);
  // 0159 or 0158 not exactly as released: not ready.
  await assert.rejects(capable([...through159.slice(0,158),{...through159[158]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...through159.slice(0,157),{...through159[157]!,checksum:'0'.repeat(64)},through159[158]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0161_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // A build whose 0160 file was renamed, or changed by one byte, is not admitted while it is pending.
  const source=await discoverMigrations();
  const variant=async(label:string,name:string,sql:string)=>{
    const dir=await mkdtemp(path.join(tmpdir(),`r72-staff160-${label}-`));
    await Promise.all(source.slice(0,159).map(m=>writeFile(path.join(dir,m.filename),m.sql,'utf8')));
    await writeFile(path.join(dir,name),sql,'utf8');
    return dir;
  };
  const sql=source[159]!.sql;
  const renamed=await variant('renamed','0160_group_hq_staff_crm_v2.sql',sql);
  await assert.rejects(capable(through159,renamed),/schema is behind by 1 migration\(s\); first pending: 0160_group_hq_staff_crm_v2\.sql/);
  const altered=await variant('altered',GROUP_HQ_STAFF_MIGRATION,sql.replace('SET LOCAL lock_timeout=\'5s\';','SET LOCAL lock_timeout=\'6s\';'));
  await assert.rejects(capable(through159,altered),/schema is behind by 1 migration\(s\); first pending: 0160_group_hq_staff_crm\.sql/);
  const extraByte=await variant('byte',GROUP_HQ_STAFF_MIGRATION,sql+' ');
  await assert.rejects(capable(through159,extraByte),/schema is behind by 1/);
  const crlf=await variant('crlf',GROUP_HQ_STAFF_MIGRATION,sql.replace(/\n/g,'\r\n'));
  await capable(through159,crlf);
  assert.equal(createHash('sha256').update(sql,'utf8').digest('hex'),GROUP_HQ_STAFF_CHECKSUM);
});

test('staff email (161) cutover requires the exact applied named staff (160) and book trigger retirement (159), and nothing beyond it', async()=>{
  // The exact 161-file release, reconstructed from today's source (162 is a separate release).
  const all=(await discoverMigrations()).slice(0,161).map(({filename,checksum})=>({filename,checksum}));
  const releaseDir=await prefixDirectory(161,'staff161-cutover');
  assert.equal(all.length,161);
  assert.deepEqual(all[160],{filename:GROUP_HQ_STAFF_EMAIL_MIGRATION,checksum:GROUP_HQ_STAFF_EMAIL_CHECKSUM});
  assert.deepEqual(all[159],{filename:GROUP_HQ_STAFF_MIGRATION,checksum:GROUP_HQ_STAFF_CHECKSUM});
  const through160=all.slice(0,160), email=all[160]!;
  const capable=(rows:typeof all,dir:string=releaseDir)=>assertRuntimeSchemaCurrent(runtimePool(rows),dir,{});
  // Exactly 0161 pending (the code goes out first), or applied: ready.
  await capable(through160); await capable(all);
  // Two pending (0160 and 0161): not ready.
  await assert.rejects(capable(all.slice(0,159)),/schema is behind by 2/);
  // 0161 applied with another checksum, or out of order: not ready.
  await assert.rejects(capable([...through160,{...email,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,159),email]),/not a contiguous prefix|behind/);
  // 0160 or 0159 not exactly as released: not ready.
  await assert.rejects(capable([...through160.slice(0,159),{...through160[159]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...through160.slice(0,158),{...through160[158]!,checksum:'0'.repeat(64)},through160[159]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0162_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // A build whose 0161 file was renamed, or changed by one byte, is not admitted while it is pending.
  const source=await discoverMigrations();
  const variant=async(label:string,name:string,sql:string)=>{
    const dir=await mkdtemp(path.join(tmpdir(),`r72-staff161-${label}-`));
    await Promise.all(source.slice(0,160).map(m=>writeFile(path.join(dir,m.filename),m.sql,'utf8')));
    await writeFile(path.join(dir,name),sql,'utf8');
    return dir;
  };
  const sql=source[160]!.sql;
  const renamed=await variant('renamed','0161_group_hq_staff_email_v2.sql',sql);
  await assert.rejects(capable(through160,renamed),/schema is behind by 1 migration\(s\); first pending: 0161_group_hq_staff_email_v2\.sql/);
  const altered=await variant('altered',GROUP_HQ_STAFF_EMAIL_MIGRATION,sql.replace('SET LOCAL lock_timeout=\'5s\';','SET LOCAL lock_timeout=\'6s\';'));
  await assert.rejects(capable(through160,altered),/schema is behind by 1 migration\(s\); first pending: 0161_group_hq_staff_email\.sql/);
  const extraByte=await variant('byte',GROUP_HQ_STAFF_EMAIL_MIGRATION,sql+' ');
  await assert.rejects(capable(through160,extraByte),/schema is behind by 1/);
  const crlf=await variant('crlf',GROUP_HQ_STAFF_EMAIL_MIGRATION,sql.replace(/\n/g,'\r\n'));
  await capable(through160,crlf);
  assert.equal(createHash('sha256').update(sql,'utf8').digest('hex'),GROUP_HQ_STAFF_EMAIL_CHECKSUM);
});

test('staff email confirm (162): this build needs the exact 0162 on the exact 0161, applied first', async()=>{
  // The exact 162-file release, reconstructed from today's source (163 is a separate release).
  const all=(await discoverMigrations()).slice(0,162).map(({filename,checksum})=>({filename,checksum}));
  const releaseDir=await prefixDirectory(162,'confirm162-release');
  assert.equal(all.length,162);
  assert.deepEqual(all[161],{filename:GROUP_HQ_STAFF_EMAIL_CONFIRM_MIGRATION,checksum:GROUP_HQ_STAFF_EMAIL_CONFIRM_CHECKSUM});
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),releaseDir,{});
  await capable(all);
  // 0162 is applied before this build goes out (its dispatcher records a handover that only 0162 has).
  await assert.rejects(capable(all.slice(0,161)),/schema is behind by 1 migration\(s\); first pending: 0162_group_hq_staff_email_confirm\.sql/);
  await assert.rejects(capable([...all.slice(0,161),{...all[161]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,160),{...all[160]!,checksum:'0'.repeat(64)},all[161]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0163_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  const source=await discoverMigrations();
  assert.equal(createHash('sha256').update(source[161]!.sql,'utf8').digest('hex'),GROUP_HQ_STAFF_EMAIL_CONFIRM_CHECKSUM);
});

test('staff email review (163): this build needs the exact 0163 on the exact 0162, applied first', async()=>{
  // The exact 163-file release, reconstructed from today's source (164 is a separate release).
  const all=(await discoverMigrations()).slice(0,163).map(({filename,checksum})=>({filename,checksum}));
  const releaseDir=await prefixDirectory(163,'review163-release');
  assert.equal(all.length,163);
  assert.deepEqual(all[162],{filename:GROUP_HQ_STAFF_EMAIL_REVIEW_MIGRATION,checksum:GROUP_HQ_STAFF_EMAIL_REVIEW_CHECKSUM});
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),releaseDir,{});
  await capable(all);
  // 0163 is applied before this build goes out (its owner screen reads the review table only 0163 has).
  await assert.rejects(capable(all.slice(0,162)),/schema is behind by 1 migration\(s\); first pending: 0163_group_hq_staff_email_review\.sql/);
  await assert.rejects(capable([...all.slice(0,162),{...all[162]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,161),{...all[161]!,checksum:'0'.repeat(64)},all[162]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0164_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  const source=await discoverMigrations();
  assert.equal(createHash('sha256').update(source[162]!.sql,'utf8').digest('hex'),GROUP_HQ_STAFF_EMAIL_REVIEW_CHECKSUM);
});

test('staff email replies (164): this build needs the exact 0164 on the exact 0163, applied first', async()=>{
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  assert.equal(all.length,164);
  assert.deepEqual(all[163],{filename:GROUP_HQ_STAFF_EMAIL_REPLIES_MIGRATION,checksum:GROUP_HQ_STAFF_EMAIL_REPLIES_CHECKSUM});
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),undefined,{});
  await capable(all);
  // 0164 is applied before this build goes out (its webhook records replies in the table only 0164 has).
  await assert.rejects(capable(all.slice(0,163)),/schema is behind by 1 migration\(s\); first pending: 0164_group_hq_staff_email_replies\.sql/);
  await assert.rejects(capable([...all.slice(0,163),{...all[163]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,162),{...all[162]!,checksum:'0'.repeat(64)},all[163]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0165_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  const source=await discoverMigrations();
  assert.equal(createHash('sha256').update(source[163]!.sql,'utf8').digest('hex'),GROUP_HQ_STAFF_EMAIL_REPLIES_CHECKSUM);
});

test('staff email review 163 binary stays ready after the exact staff email replies (164) and nothing else', async()=>{
  const directory=await prefixDirectory(163,'review163-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,163);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[163]!]);
  await assert.rejects(check([...rows,{...all[163]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0164_group_hq_staff_email_replies_v2.sql',checksum:GROUP_HQ_STAFF_EMAIL_REPLIES_CHECKSUM}]),/migration not present/);
  await assert.rejects(check([...rows,all[163]!,{filename:'0165_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The bridge needs the exact 0163 underneath it.
  await assert.rejects(check([...rows.slice(0,162),{...rows[162]!,checksum:'0'.repeat(64)},all[163]!]),/checksum changed|migration not present/);
});

test('staff email confirm 162 binary stays ready after the exact staff email review (163) and nothing else', async()=>{
  const directory=await prefixDirectory(162,'confirm162-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,162);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[162]!]);
  await assert.rejects(check([...rows,{...all[162]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0163_group_hq_staff_email_review_v2.sql',checksum:GROUP_HQ_STAFF_EMAIL_REVIEW_CHECKSUM}]),/migration not present/);
  await assert.rejects(check([...rows,all[162]!,{filename:'0164_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The bridge needs the exact 0162 underneath it.
  await assert.rejects(check([...rows.slice(0,161),{...rows[161]!,checksum:'0'.repeat(64)},all[162]!]),/checksum changed|migration not present/);
});

test('staff email 161 binary stays ready after the exact staff email confirm (162) and nothing else', async()=>{
  const directory=await prefixDirectory(161,'staff161-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,161);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[161]!]);
  await assert.rejects(check([...rows,{...all[161]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0162_group_hq_staff_email_confirm_v2.sql',checksum:GROUP_HQ_STAFF_EMAIL_CONFIRM_CHECKSUM}]),/migration not present/);
  await assert.rejects(check([...rows,all[161]!,{filename:'0163_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The bridge needs the exact 0161 underneath it.
  await assert.rejects(check([...rows.slice(0,160),{...rows[160]!,checksum:'0'.repeat(64)},all[161]!]),/checksum changed|migration not present/);
});

test('named staff 160 binary stays ready after the exact staff email (161) and nothing else', async()=>{
  const directory=await prefixDirectory(160,'staff160-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,160);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[160]!]);
  await assert.rejects(check([...rows,{...all[160]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0161_group_hq_staff_email_v2.sql',checksum:GROUP_HQ_STAFF_EMAIL_CHECKSUM}]),/migration not present/);
  await assert.rejects(check([...rows,all[160]!,{filename:'0162_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The bridge needs the exact 0160 underneath it.
  await assert.rejects(check([...rows.slice(0,159),{...rows[159]!,checksum:'0'.repeat(64)},all[160]!]),/checksum changed|migration not present/);
});

test('book trigger retirement 159 binary stays ready after the exact named staff (160) and nothing else', async()=>{
  const directory=await prefixDirectory(159,'book159-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,159);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[159]!]);
  await assert.rejects(check([...rows,{...all[159]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0160_group_hq_staff_crm_v2.sql',checksum:GROUP_HQ_STAFF_CHECKSUM}]),/migration not present/);
  await assert.rejects(check([...rows,all[159]!,{filename:'0161_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The bridge needs the exact 0159 underneath it.
  await assert.rejects(check([...rows.slice(0,158),{...rows[158]!,checksum:'0'.repeat(64)},all[159]!]),/checksum changed|migration not present/);
});

test('Affiliate Studio 158 binary stays ready after the exact book trigger retirement (159) and nothing else', async()=>{
  const directory=await prefixDirectory(158,'affiliate158-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,158);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[158]!]);
  await assert.rejects(check([...rows,{...all[158]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0159_mhp_book_crm_v2.sql',checksum:MHP_BOOK_CRM_CHECKSUM}]),/migration not present/);
  await assert.rejects(check([...rows,all[158]!,{filename:'0160_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The bridge needs the exact 0158 underneath it.
  await assert.rejects(check([...rows.slice(0,157),{...rows[157]!,checksum:'0'.repeat(64)},all[158]!]),/checksum changed|migration not present/);
});

test('allow-list 157 binary stays ready after the exact Affiliate Studio data layer (158) and nothing else', async()=>{
  const directory=await prefixDirectory(157,'allow157-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,157);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[157]!]);
  await assert.rejects(check([...rows,{...all[157]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0158_affiliate_studio_v2.sql',checksum:AFFILIATE_CHECKSUM}]),/migration not present/);
  await assert.rejects(check([...rows,{filename:'0159_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  await assert.rejects(check([...rows,all[157]!,{filename:'0159_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  // The bridge needs the exact 0157 underneath it.
  await assert.rejects(check([...rows.slice(0,156),{...rows[156]!,checksum:'0'.repeat(64)},all[157]!]),/checksum changed|migration not present/);
});

test('"Connect email" release 2 (156) binary stays ready after the exact allow-list (157) and nothing else', async()=>{
  const directory=await prefixDirectory(156,'protect156-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,156);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[156]!]);
  await assert.rejects(check([...rows,{...all[156]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0158_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  await assert.rejects(check([...rows,all[156]!,{filename:'0158_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('"Connect email" 155 binary stays ready after the exact additive release 2 (156) and nothing else', async()=>{
  const directory=await prefixDirectory(155,'connect155-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,155);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[155]!]);
  await assert.rejects(check([...rows,{...all[155]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0157_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  await assert.rejects(check([...rows,all[155]!,{filename:'0157_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('"Connect email" 155 cutover requires the exact applied MHP content workspace attach 154 and nothing beyond it', async()=>{
  const all=(await discoverMigrations()).slice(0,155).map(({filename,checksum})=>({filename,checksum}));
  const connectDirectory=await prefixDirectory(155,'connect155-cutover');
  assert.equal(all.length,155);
  assert.deepEqual(all[154],{filename:EMAIL_CONNECTION_MIGRATION,checksum:EMAIL_CONNECTION_CHECKSUM});
  const through154=all.slice(0,154), connect=all[154]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),connectDirectory,{});
  await capable(through154); await capable(all);
  await assert.rejects(capable(all.slice(0,153)),/schema is behind by 2/);
  await assert.rejects(capable([...through154,{...connect,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,153),connect]),/not a contiguous prefix|behind/);
  await assert.rejects(capable([...through154.slice(0,153),{...through154[153]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...through154.slice(0,152),{...through154[152]!,checksum:'0'.repeat(64)},through154[153]!]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0156_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('MHP content workspace attach 154 binary stays ready after the exact additive "Connect email" 155 and nothing else', async()=>{
  const directory=await prefixDirectory(154,'attach154-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,154);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[154]!]);
  await assert.rejects(check([...rows,{...all[154]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0156_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  await assert.rejects(check([...rows,all[154]!,{filename:'0156_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('MHP content workspace attach 154 cutover requires the exact applied email block ledger 153 and nothing beyond it', async()=>{
  const all=(await discoverMigrations()).slice(0,154).map(({filename,checksum})=>({filename,checksum}));
  const attachDirectory=await prefixDirectory(154,'attach154-cutover');
  assert.equal(all.length,154);
  assert.deepEqual(all[153],{filename:SEO_BLOG_ATTACH_MIGRATION,checksum:SEO_BLOG_ATTACH_CHECKSUM});
  const through153=all.slice(0,153), attach=all[153]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),attachDirectory,{});
  await capable(through153); await capable(all);
  await assert.rejects(capable(all.slice(0,152)),/schema is behind by 2/);
  await assert.rejects(capable([...through153,{...attach,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,152),attach]),/not a contiguous prefix|behind/);
  await assert.rejects(capable([...through153.slice(0,152),{...through153[152]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0155_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('email block ledger 153 binary stays ready after the exact additive MHP content workspace attach 154 and nothing else', async()=>{
  const directory=await prefixDirectory(153,'ledger153-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,153);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[153]!]);
  await assert.rejects(check([...rows,{...all[153]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0155_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
  await assert.rejects(check([...rows,all[153]!,{filename:'0155_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('stop-per-channel and email block ledger 153 cutover requires the exact applied PP follow-up 152 ledger and nothing beyond it', async()=>{
  const all=(await discoverMigrations()).slice(0,153).map(({filename,checksum})=>({filename,checksum}));
  const ledgerDirectory=await prefixDirectory(153,'ledger153-cutover');
  assert.equal(all.length,153);
  assert.deepEqual(all[152],{filename:EMAIL_BLOCK_MIGRATION,checksum:EMAIL_BLOCK_CHECKSUM});
  const through152=all.slice(0,152), ledger=all[152]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),ledgerDirectory,{});
  await capable(through152); await capable(all);
  await assert.rejects(capable(all.slice(0,151)),/schema is behind by 2/);
  await assert.rejects(capable([...through152,{...ledger,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,151),ledger]),/not a contiguous prefix|behind/);
  await assert.rejects(capable([...through152.slice(0,151),{...through152[151]!,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0154_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('PP follow-up email 152 binary stays ready after the exact additive email block ledger 153 and nothing else', async()=>{
  const directory=await prefixDirectory(152,'followup152-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,152);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[152]!]);
  await assert.rejects(check([...rows,{...all[152]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0154_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('PP follow-up email 152 cutover requires the exact applied owner WhatsApp 151 ledger and nothing beyond it', async()=>{
  const all=(await discoverMigrations()).slice(0,152).map(({filename,checksum})=>({filename,checksum}));
  const followupDirectory=await prefixDirectory(152,'followup152-cutover');
  assert.equal(all.length,152);
  assert.deepEqual(all[151],{filename:PP_FOLLOWUP_MIGRATION,checksum:PP_FOLLOWUP_CHECKSUM});
  const through151=all.slice(0,151), followup=all[151]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),followupDirectory,{});
  await capable(through151); await capable(all);
  await assert.rejects(capable(all.slice(0,150)),/schema is behind by 2/);
  await assert.rejects(capable([...through151,{...followup,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,150),followup]),/not a contiguous prefix|behind/);
  await assert.rejects(capable([...all,{filename:'0153_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('owner WhatsApp 151 binary stays ready after the exact additive PP follow-up email 152 and nothing else', async()=>{
  const directory=await prefixDirectory(151,'owner151-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,151);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[151]!]);
  await assert.rejects(check([...rows,{...all[151]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0153_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('owner one-to-one WhatsApp 151 cutover requires the exact applied kit credit 150 ledger and nothing beyond it', async()=>{
  const all=(await discoverMigrations()).slice(0,151).map(({filename,checksum})=>({filename,checksum}));
  const ownerDirectory=await prefixDirectory(151,'owner151-cutover');
  assert.equal(all.length,151);
  assert.deepEqual(all[150],{filename:MHP_WA_OWNER_MIGRATION,checksum:MHP_WA_OWNER_CHECKSUM});
  const through150=all.slice(0,150), owner=all[150]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),ownerDirectory,{});
  await capable(through150); await capable(all);
  await assert.rejects(capable(all.slice(0,149)),/schema is behind by 2/);
  await assert.rejects(capable([...through150,{...owner,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,149),owner]),/not a contiguous prefix|behind/);
  await assert.rejects(capable([...all,{filename:'0152_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('kit course credit 150 binary stays ready after the exact additive owner WhatsApp 151 and nothing else', async()=>{
  const directory=await prefixDirectory(150,'credit150-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,150);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[150]!]);
  await assert.rejects(check([...rows,{...all[150]!,checksum:'0'.repeat(64)}]),/migration not present|checksum/);
  await assert.rejects(check([...rows,{filename:'0152_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('kit course credit 150 cutover requires the exact applied kits 149 ledger and nothing beyond it', async()=>{
  const all=(await discoverMigrations()).slice(0,150).map(({filename,checksum})=>({filename,checksum}));
  const creditDirectory=await prefixDirectory(150,'credit150-cutover');
  assert.equal(all.length,150);
  assert.deepEqual(all[149],{filename:MHP_KIT_CREDIT_MIGRATION,checksum:MHP_KIT_CREDIT_CHECKSUM});
  const through149=all.slice(0,149), credit=all[149]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),creditDirectory,{});
  await capable(through149); await capable(all);
  await assert.rejects(capable(all.slice(0,148)),/schema is behind by 2/);
  await assert.rejects(capable([...through149,{...credit,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all,{filename:'0151_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('module kits 149 binary stays ready after the exact additive kit credit 150 and nothing else', async()=>{
  const directory=await prefixDirectory(149,'kits149-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,149);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[149]!]);
  await assert.rejects(check([...rows,{filename:'0151_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('module kits 149 cutover requires the exact applied operator OAuth 148 ledger and nothing beyond it', async()=>{
  const all=(await discoverMigrations()).slice(0,149).map(({filename,checksum})=>({filename,checksum}));
  const kitsDirectory=await prefixDirectory(149,'kits149-cutover');
  assert.equal(all.length,149);
  assert.deepEqual(all[147],{filename:OPERATOR_OAUTH_MIGRATION,checksum:OPERATOR_OAUTH_CHECKSUM});
  assert.deepEqual(all[148],{filename:MHP_KITS_MIGRATION,checksum:MHP_KITS_CHECKSUM});
  const through148=all.slice(0,148), kits=all[148]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),kitsDirectory,{});
  await capable(through148); await capable(all);
  await assert.rejects(capable(all.slice(0,147)),/schema is behind by 2/);
  await assert.rejects(capable([...through148,{...kits,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,147),kits]),/not a contiguous prefix|behind/);
  await assert.rejects(capable([...all,{filename:'0151_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('operator OAuth 148 binary stays ready after the exact additive kits 149 and nothing else', async()=>{
  const directory=await prefixDirectory(148,'oauth148-historical');
  const all=(await discoverMigrations()).map(({filename,checksum})=>({filename,checksum}));
  const rows=all.slice(0,148);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows);
  await check([...rows,all[148]!]);
  await assert.rejects(check([...rows,{...all[148]!,checksum:'0'.repeat(64)}]),/checksum changed|migration not present/);
  await assert.rejects(check([...rows,{filename:'0150_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('operator OAuth 148 cutover requires the exact applied Group HQ 147 ledger and nothing beyond it', async()=>{
  const all=(await discoverMigrations()).slice(0,148).map(({filename,checksum})=>({filename,checksum}));
  const directory=await prefixDirectory(148,'oauth148-cutover');
  assert.equal(all.length,148);
  assert.deepEqual(all[146],{filename:GROUP_HQ_SSO_MIGRATION,checksum:GROUP_HQ_SSO_CHECKSUM});
  assert.deepEqual(all[147],{filename:OPERATOR_OAUTH_MIGRATION,checksum:OPERATOR_OAUTH_CHECKSUM});
  const through147=all.slice(0,147), oauth=all[147]!;
  const capable=(rows:typeof all)=>assertRuntimeSchemaCurrent(runtimePool(rows),directory,{});
  await capable(through147); await capable(all);
  await assert.rejects(capable(all.slice(0,146)),/schema is behind by 2/);
  await assert.rejects(capable([...through147,{...oauth,checksum:'0'.repeat(64)}]),/checksum changed/);
  await assert.rejects(capable([...all.slice(0,146),oauth]),/not a contiguous prefix|behind/);
  for(const at of [0,120,144,145,146]) {
    const changed=all.map((r,i)=>i===at?{...r,checksum:'0'.repeat(64)}:r);
    await assert.rejects(capable(changed),/checksum changed/);
  }
  await assert.rejects(capable([...all,{filename:'0149_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});

test('owner limits 145 accepts only the exact applied Studio 144 ledger or its full successor', async()=>{
  const directory=await prefixDirectory(145,'limits145-historical');
  const rows=(await discoverMigrations()).slice(0,145).map(({filename,checksum})=>({filename,checksum}));
  assert.equal(rows.length,145);
  const check=(r:typeof rows)=>assertRuntimeSchemaCurrent(runtimePool(r),directory,{});
  await check(rows.slice(0,144));
  await check(rows);
  await assert.rejects(check(rows.slice(0,143)),/schema is behind by 2/);
  for(const at of [0,136,142,143,144]) {
    const changed=rows.map((r,i)=>i===at?{...r,checksum:'0'.repeat(64)}:r);
    await assert.rejects(check(changed),/checksum changed/);
  }
  await assert.rejects(check([...rows,{filename:'0146_unknown.sql',checksum:'a'.repeat(64)}]),/migration not present/);
});
