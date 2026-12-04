/**
 * Apply PRIVATE MEDIA DRAFTS to a disposable localhost database only.
 * This is a test harness, not a migration runner. Claude owns migration
 * numbering and production integration. No secrets appear in this script.
 */
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const DATABASE=process.env.RL72_METHODS_PG_TEST_URL;
const u=DATABASE?new URL(DATABASE):null;
if(process.env.RELAUNCH72_DATABASE_INTEGRATION!=='explicit-disposable-run'
  ||!u||!['127.0.0.1','localhost'].includes(u.hostname)
  ||u.pathname!=='/relaunch72_test'||!DATABASE)
  throw new Error('Media schema drafts may be tested only in an explicitly authorised disposable localhost database');

const draftFiles=[
  "native-video-role.sql",
  "media-erasure-table.sql",
  "source-videos.sql",
  "source-private-preview.sql",
  "source-video-probe.sql",
  "edit-projects.sql",
  "local-render-jobs.sql",
  "local-output-private-review.sql",
  "media-worker-dispatch.sql",
  "local-video-canonical-handoff.sql",
  "private-object-sources.sql",
  "native-video-release.sql",
  "media-retention.sql",
  "native-video-jit.sql",
  "native-video-planner.sql",
  "native-video-call-trigger.sql",
  "media-metadata-erasure.sql"
];

const migrationUrl=new URL(process.env.RL72_MEDIA_DRAFT_MIGRATOR_URL??DATABASE);
if(!process.env.RL72_MEDIA_DRAFT_MIGRATOR_URL){
 migrationUrl.username='ci_migrator';
 migrationUrl.password='ci-owner-test-only';
}
if(migrationUrl.host!==u.host||migrationUrl.pathname!==u.pathname)
 throw new Error('The draft migrator must use the same disposable localhost database');
const drafts=await Promise.all(draftFiles.map(async name=>{
 const sql=await readFile(new URL('./'+name,import.meta.url),'utf8');
 if(!sql.trim())throw new Error('Empty media schema draft: '+name);
 return {name,sql};
}));
const digest=createHash('sha256').update(JSON.stringify(drafts.map(({name,sql})=>[name,sql.replaceAll('\r\n','\n')]))).digest('hex');
const client=new pg.Client({connectionString:migrationUrl.toString()});
await client.connect();
try{
 const who=(await client.query('SELECT current_user,rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0];
 if(who.rolsuper)throw new Error('Draft proof must use a non-superuser migrator');
 await client.query('BEGIN');
 try{
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rl72-disposable-media-drafts',0))");
  await client.query('SET LOCAL ROLE r72_owner');
  const state=(await client.query(`SELECT
    to_regclass('app_private.disposable_media_draft_manifest') IS NOT NULL AS ledger,
    EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='app' AND starts_with(c.relname,'creative_media_')) AS existing`)).rows[0];
  if(state.ledger){
   const installed=(await client.query('SELECT digest FROM app_private.disposable_media_draft_manifest')).rows;
   if(installed.length!==1||installed[0].digest!==digest)
    throw new Error('Draft manifest differs from the installed version. Use a fresh disposable database.');
   await client.query('COMMIT');
   console.log('Media draft manifest already applied');
  }else{
   if(state.existing)throw new Error('Untracked media drafts found. Use a fresh disposable foundation; no drafts were applied.');
   await client.query('RESET ROLE');
   for(const {name,sql} of drafts){
    try{await client.query(sql);}
    catch(error){throw new Error('Isolated media draft could not be applied: '+name,{cause:error});}
    // A draft may end with SET LOCAL ROLE. Each draft starts as the bootstrap identity.
    await client.query('RESET ROLE');
   }
   await client.query('SET LOCAL ROLE r72_owner');
   await client.query('CREATE TABLE app_private.disposable_media_draft_manifest(digest text PRIMARY KEY)');
   await client.query('INSERT INTO app_private.disposable_media_draft_manifest VALUES($1)',[digest]);
   await client.query('COMMIT');
   console.log('Applied '+draftFiles.length+' unnumbered-for-production media schema drafts to disposable localhost PostgreSQL');
  }
 }catch(error){
  await client.query('ROLLBACK');
  throw error;
 }
}finally{
 await client.end();
}
