import {createHmac} from 'node:crypto';

export const MARKETING_DATABASE='rl72_marketing';
export const MARKETING_INSTALLATION='d1f07a9e-64a2-4ecd-8194-b1d4b89db791';
export const MARKETING_WORKSPACE='426298c0-3fa4-470e-b918-81da3b597cdd';
export const MARKETING_ORGANIZATION='cf056f20-3e54-45fc-a13a-c6bf1052a165';
export const MARKETING_OWNER='4ff9a032-ef29-4f15-88c8-bfe76e65ee7d';

export const marketingRoles={
  DATABASE_WEB_URL:'r72_web',
  DATABASE_IDENTITY_COMMAND_URL:'r72_identity_command',
  DATABASE_ABUSE_COMMAND_URL:'r72_abuse_command',
  DATABASE_CRM_COMMAND_URL:'r72_crm_command',
  DATABASE_CONTENT_COMMAND_URL:'r72_content_command',
} as const;

export const MARKETING_WORKER_ROLE='r72_worker';

export function marketingRoleKey(env:NodeJS.ProcessEnv):string {
  const key=env.RL72_MARKETING_DB_ROLE_KEY;
  if(!key||key.length<32)throw new Error('Marketing database credential seed is missing');
  return key;
}

export function marketingRolePassword(key:string,role:string):string {
  return createHmac('sha256',key).update(`rl72-marketing/database-role/v1/${role}`).digest('base64url');
}

export function marketingWorkerKey(env:NodeJS.ProcessEnv):string {
  const key=env.RL72_MARKETING_WORKER_KEY;
  if(!key||key.length<32)throw new Error('Marketing worker credential seed is missing');
  return key;
}

function databaseUrl(env:NodeJS.ProcessEnv,role:string,key:string):string {
  const production=env.NODE_ENV==='production';
  const host=env.RL72_MARKETING_DB_HOST?.trim();
  const port=env.RL72_MARKETING_DB_PORT?.trim()||'5432';
  if(!host||(!/^[a-z0-9][a-z0-9.-]{0,252}$/iu.test(host))
    ||!/^[0-9]{1,5}$/u.test(port)||Number(port)<1||Number(port)>65535)
    throw new Error('Marketing database network address is invalid');
  if(!production&&host!=='localhost'&&host!=='127.0.0.1')
    throw new Error('Local Marketing must use a localhost database');
  const url=new URL(`postgresql://${host}:${port}/${MARKETING_DATABASE}`);
  url.username=role;
  url.password=marketingRolePassword(key,role);
  return url.toString();
}

export function marketingRuntimeEnv(env:NodeJS.ProcessEnv):NodeJS.ProcessEnv {
  const production=env.NODE_ENV==='production';
  const key=marketingRoleKey(env);
  const scoped:NodeJS.ProcessEnv={
    NODE_ENV:production?'production':'test',
    DATABASE_SSL_MODE:production?'require':'disable',
    DATABASE_POOL_MAX:'2',
    // Existing portal readiness verifies this identity against all of its runtime pools.
    PROPERTY_PREDATOR_DATABASE_INSTALLATION_ID:MARKETING_INSTALLATION,
    SEO_BLOG_ENABLED:'true',SEO_BLOG_GENERATION:'off',SEO_BLOG_RESEARCH_PROVIDER:'none',
    CREATIVE_STUDIO_ENABLED:'true',AFFILIATE_STUDIO:'enabled',CONTENT_AREA_PREVIEW:'enabled',
    SEO_BLOG_METHOD_PACKS:'true',SEO_BLOG_CAMPAIGN_CREATORS:'true',EMAIL_BOUNCE_HANDLING:'off',
    CREATIVE_MEDIA:'enabled',RL72_MEDIA_LOCAL_RENDER_ENABLED:'true',RL72_MEDIA_RETENTION_ENABLED:'true',
    RL72_MEDIA_PILOT_WORKSPACE_ID:MARKETING_WORKSPACE,
  };
  for(const [envName,role] of Object.entries(marketingRoles)){
    scoped[envName]=databaseUrl(env,role,key);
  }
  return scoped;
}

export function marketingRenderEnv(env:NodeJS.ProcessEnv):NodeJS.ProcessEnv {
  const production=env.NODE_ENV==='production';
  return {
    NODE_ENV:production?'production':'test',
    DATABASE_SSL_MODE:production?'require':'disable',
    DATABASE_POOL_MAX:'2',
    DATABASE_WORKER_URL:databaseUrl(env,MARKETING_WORKER_ROLE,marketingWorkerKey(env)),
    CREATIVE_MEDIA:'enabled',RL72_MEDIA_WORKER_ENABLED:'true',
    RL72_MEDIA_LOCAL_RENDER_ENABLED:'true',RL72_MEDIA_DISPATCH_ENABLED:'true',
  };
}
