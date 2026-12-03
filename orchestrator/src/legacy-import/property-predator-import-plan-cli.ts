import '../config.js';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import { loadDatabaseConfig } from '../db/config.js';
import { createDatabasePool, createImportCommandDatabasePool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import type { SqlExecutor } from '../crm-pg/types.js';
import { createPgLegacyImportTransactionRunner } from './repository.js';
import type { LegacyImportTransactionRunner } from './types.js';
import {
  type PropertyPredatorAccountSnapshotExportV2,
  verifyPropertyPredatorAccountSnapshotV2,
} from './property-predator-snapshot-v2.js';
import {
  createPgPropertyPredatorImportEvidenceReader,
  previewPropertyPredatorImportPlan,
} from './property-predator-import-plan.js';

/*
 * Zero-write Property Predator sign-up import plan.
 *
 *   npm run snapshot:import-plan -- --fixture <snapshot.json> --workspace <uuid> --user <uuid> \
 *     --confirm zero-write-preview [--hold-back <uuid,uuid>] [--internal-domain <domain,domain>] \
 *     [--no-baseline] [--summary]
 *
 * Needs DATABASE_IMPORT_COMMAND_URL (r72_import_command) and DATABASE_WEB_URL (r72_web).
 * Both transactions are READ ONLY. The output holds no email, name, company or affiliate code.
 * The snapshot file itself holds personal data: keep it out of the repository and delete it after use.
 */

const MAX_FIXTURE_BYTES = 50 * 1024 * 1024;

interface CliArguments {
  fixture: string;
  workspaceId: string;
  userId: string;
  requestId: string;
  holdBack: string[];
  internalDomains: string[];
  baseline: boolean;
  summary: boolean;
}

function usage(): never {
  throw new Error(
    'Usage: snapshot:import-plan --fixture <json> --workspace <uuid> --user <uuid> --confirm zero-write-preview '
    + '[--hold-back <ids>] [--internal-domain <domains>] [--no-baseline] [--summary]',
  );
}

function list(value: string | undefined): string[] {
  return (value ?? '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
}

export function importPlanArguments(argv: readonly string[]): CliArguments {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]!;
    if (!key.startsWith('--')) usage();
    if (key === '--no-baseline' || key === '--summary') {
      flags.add(key.slice(2));
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) usage();
    values.set(key.slice(2), value);
    index += 1;
  }
  if (values.get('confirm') !== 'zero-write-preview') usage();
  const fixture = values.get('fixture');
  const workspaceId = values.get('workspace');
  const userId = values.get('user');
  if (!fixture || !workspaceId || !userId) usage();
  return {
    fixture: path.resolve(fixture),
    workspaceId,
    userId,
    requestId: values.get('request') ?? `property-predator-import-plan-${Date.now()}`,
    holdBack: list(values.get('hold-back')),
    internalDomains: list(values.get('internal-domain')),
    baseline: !flags.has('no-baseline'),
    summary: flags.has('summary'),
  };
}

function readOnlyWebRunner(pool: Pool): LegacyImportTransactionRunner {
  return {
    run(context, operation, options) {
      return withTransaction(pool, context, async (client) => operation({
        async query(sql, values) {
          const result = await client.query(sql, values ? [...values] : undefined);
          return { rows: result.rows, rowCount: result.rowCount };
        },
      } as SqlExecutor), { readOnly: options.readOnly, isolation: 'repeatable read' });
    },
  };
}

async function main(): Promise<void> {
  const args = importPlanArguments(process.argv.slice(2));
  const fixtureStat = await stat(args.fixture);
  if (!fixtureStat.isFile() || fixtureStat.size > MAX_FIXTURE_BYTES) {
    throw new Error('Snapshot fixture must be a file no larger than 50 MiB');
  }
  const parsed = JSON.parse((await readFile(args.fixture)).toString('utf8')) as PropertyPredatorAccountSnapshotExportV2;
  // Fail the whole snapshot before any database connection opens.
  verifyPropertyPredatorAccountSnapshotV2(parsed);

  const importPool = createImportCommandDatabasePool(process.env);
  const webPool = createDatabasePool(loadDatabaseConfig('web', process.env));
  try {
    const reader = createPgPropertyPredatorImportEvidenceReader({
      importCommand: createPgLegacyImportTransactionRunner(importPool),
      web: readOnlyWebRunner(webPool),
    });
    const report = await previewPropertyPredatorImportPlan({
      actorKind: 'user',
      workspaceId: args.workspaceId,
      userId: args.userId,
      requestId: args.requestId,
    }, parsed, reader, {
      holdBackAccountIds: args.holdBack,
      internalEmailDomains: args.internalDomains,
      ...(args.baseline ? {} : { baseline: null }),
    });
    const output = args.summary ? { ...report, rows: undefined } : report;
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  } finally {
    await Promise.allSettled([importPool.end(), webPool.end()]);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('property-predator-import-plan-cli.ts')) {
  main().catch((error: unknown) => {
    // Error messages from the verifier and database never include record values.
    console.error(error instanceof Error ? error.message : 'Import plan failed closed');
    process.exitCode = 1;
  });
}
