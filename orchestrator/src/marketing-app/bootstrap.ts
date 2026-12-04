import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {DEFAULT_MIGRATIONS_DIR,discoverMigrations,runMigrations} from '../db/migrate.js';
import {PRIVATE_MEDIA_PILOT_MIGRATIONS} from '../db/native-media-pilot-schema.js';
import {hashPassword} from '../portal/accounts.js';
import {
  MARKETING_DATABASE,MARKETING_INSTALLATION,MARKETING_ORGANIZATION,MARKETING_OWNER,MARKETING_WORKSPACE,
  MARKETING_WORKER_ROLE,marketingRoleKey,marketingRolePassword,marketingRoles,marketingWorkerKey,
} from './config.js';

/** Runs only as a one-off installer on the dedicated database, before the web process. */
export class MarketingOwnerSetupError extends Error {
  constructor(message:string) {
    super(message);
    this.name='MarketingOwnerSetupError';
  }
}

export async function bootstrapMarketing(env:NodeJS.ProcessEnv):Promise<void> {
  const supplied=env.RL72_MARKETING_PROVISION_DATABASE_URL;
  if(!supplied)throw new Error('Marketing provisioning URL is missing');
  const url=new URL(supplied);
  if(!['postgres:','postgresql:'].includes(url.protocol)||url.pathname!=='/'+MARKETING_DATABASE
    ||(env.NODE_ENV!=='production'&&!['127.0.0.1','localhost'].includes(url.hostname)))
    throw new Error('Marketing installer requires the dedicated database');
  const key=marketingRoleKey(env);
  const workerKey=marketingWorkerKey(env);
  if(key===workerKey)throw new Error('Marketing web and render credentials must differ');
  const email=env.RL72_MARKETING_OWNER_EMAIL?.trim().toLowerCase();
  if(!email||email.length>320||!/^\S+@\S+\.\S+$/u.test(email))throw new MarketingOwnerSetupError('RL72_MARKETING_OWNER_EMAIL must contain a valid email address');
  const pool=new pg.Pool({connectionString:url.toString(),max:2});
  const directory=await mkdtemp(join(tmpdir(),'rl72-marketing-schema-'));
  try {
    await cp(DEFAULT_MIGRATIONS_DIR,directory,{recursive:true});
    for(const [filename] of PRIVATE_MEDIA_PILOT_MIGRATIONS){
      const draft=filename.replace(/^\d{4}_native_media_/u,'').replaceAll('_','-');
      await writeFile(join(directory,filename),await readFile(new URL('../creative-studio/migration-drafts/'+draft,import.meta.url)));
    }
    const migrations=await discoverMigrations(directory);
    if(migrations.length!==172||PRIVATE_MEDIA_PILOT_MIGRATIONS.some(([name,sha],i)=>migrations[160+i]?.filename!==name||migrations[160+i]?.checksum!==sha))
      throw new Error('Reviewed Marketing migration manifest mismatch');
    // The marker is written before schema creation. Existing unmarked databases
    // are refused, even if their database name happens to match.
    const keeper=await pool.connect();
    try{
      await keeper.query('SELECT pg_advisory_lock(1382302770,7200091)');
      const result=await keeper.query<{database:string;app_schema:boolean;marker:boolean}>(`SELECT current_database() AS database,
        (to_regnamespace('app') IS NOT NULL OR to_regnamespace('app_private') IS NOT NULL) AS app_schema,
        to_regclass('rl72_marketing_installation.marker') IS NOT NULL AS marker`);
      const state=result.rows[0]!;
      if(state.database!==MARKETING_DATABASE||(!state.marker&&state.app_schema))throw new Error('Refusing to adopt a database without the Marketing installation marker');
      if(!state.marker){
        await keeper.query('BEGIN');
        try{
          await keeper.query('CREATE SCHEMA rl72_marketing_installation');
          await keeper.query('CREATE TABLE rl72_marketing_installation.marker(id uuid PRIMARY KEY)');
          await keeper.query('INSERT INTO rl72_marketing_installation.marker VALUES($1)',[MARKETING_INSTALLATION]);
          await keeper.query('COMMIT');
        }catch(error){await keeper.query('ROLLBACK');throw error;}
      }
      const marker=(await keeper.query<{id:string}>('SELECT id FROM rl72_marketing_installation.marker')).rows;
      if(marker.length!==1||marker[0]?.id!==MARKETING_INSTALLATION)throw new Error('Marketing installation marker mismatch');
      await runMigrations(pool,directory);
      console.log('Dedicated RL72 Marketing migrations are current');
      // Runtime roles never receive the installer credential. Reapplying the
      // same secret reproduces each role password without rotating the owner login.
      for(const role of Object.values(marketingRoles)){
        await keeper.query(`ALTER ROLE ${pg.escapeIdentifier(role)} LOGIN PASSWORD ${pg.escapeLiteral(marketingRolePassword(key,role))}`);
      }
      await keeper.query(`ALTER ROLE ${pg.escapeIdentifier(MARKETING_WORKER_ROLE)} LOGIN PASSWORD ${pg.escapeLiteral(marketingRolePassword(workerKey,MARKETING_WORKER_ROLE))}`);
      console.log('Dedicated RL72 Marketing database roles are ready');
      await keeper.query('BEGIN');
      try{
        await keeper.query('SET LOCAL ROLE r72_security_definer');
        await keeper.query('GRANT EXECUTE ON FUNCTION app_private.runtime_database_installation_id() TO r72_worker');
        await keeper.query('SET LOCAL ROLE r72_owner');
        await keeper.query('UPDATE app_private.database_installation_identity SET installation_id=$1',[MARKETING_INSTALLATION]);
        const owner=(await keeper.query<{email:string}>('SELECT email::text FROM app.users WHERE id=$1',[MARKETING_OWNER])).rows[0];
        if(owner&&owner.email!==email)throw new MarketingOwnerSetupError('The configured owner email differs from the provisioned Marketing account');
        if(!owner){
          const password=env.RL72_MARKETING_FIRST_PASSWORD;
          if(!password||password.length<12||password.length>1024)
            throw new MarketingOwnerSetupError('RL72_MARKETING_FIRST_PASSWORD must contain 12 to 1,024 characters');
          const passwordHash=await hashPassword(password);
          await keeper.query("INSERT INTO app.organizations(id,name,slug,kind) VALUES($1,'RL72 Marketing','rl72-marketing','direct_customer')",[MARKETING_ORGANIZATION]);
          await keeper.query("INSERT INTO app.users(id,email,status,password_hash) VALUES($1,$2,'active',$3)",[MARKETING_OWNER,email,passwordHash]);
          await keeper.query("INSERT INTO app.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'owner','active')",[MARKETING_ORGANIZATION,MARKETING_OWNER]);
          await keeper.query("INSERT INTO app.workspaces(id,organization_id,name,slug) VALUES($1,$2,'RL72 Marketing','rl72-marketing')",[MARKETING_WORKSPACE,MARKETING_ORGANIZATION]);
          await keeper.query("INSERT INTO app.workspace_memberships(workspace_id,organization_id,user_id,role,status,source_organization_id) VALUES($1,$2,$3,'owner','active',$2)",[MARKETING_WORKSPACE,MARKETING_ORGANIZATION,MARKETING_OWNER]);
          await keeper.query("INSERT INTO app.seo_blog_brands(workspace_id,organization_id,created_by_user_id,settings) VALUES($1,$2,$3,'{}')",[MARKETING_WORKSPACE,MARKETING_ORGANIZATION,MARKETING_OWNER]);
        }
        await keeper.query('COMMIT');
      }catch(error){await keeper.query('ROLLBACK');throw error;}
      console.log('Dedicated RL72 Marketing schema and owner are ready');
    }finally{keeper.release(true);}
  }finally{await pool.end();await rm(directory,{recursive:true,force:true});}
}
