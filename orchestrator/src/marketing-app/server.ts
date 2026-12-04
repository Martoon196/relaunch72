import {spawn,type ChildProcess} from 'node:child_process';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {fileURLToPath} from 'node:url';
import {assertExpectedDatabaseInstallation} from '../db/installation-identity.js';
import {loadDatabaseConfig} from '../db/config.js';
import {createDatabasePool} from '../db/pool.js';
import {assertRuntimeSchemaCurrent} from '../db/runtime-readiness.js';
import {createPortalRequestContextResolver} from '../portal/request-context.js';
import {buildPgPortalPlatform} from '../portal/postgres-platform.js';
import {RELAUNCH72_PRODUCT_PROFILE} from '../portal/product-profile.js';
import {handlePortal,type PostgresPortalDeps} from '../portal/router.js';
import {MARKETING_INSTALLATION,MARKETING_OWNER,MARKETING_WORKSPACE,marketingRuntimeEnv} from './config.js';

const profile={
  ...RELAUNCH72_PRODUCT_PROFILE,
  productName:'RL72 Marketing',
  suiteLabel:'RL72 Marketing',
  compactMark:'RL72',
  auth:{lead:'Open your private marketing workspace.',storyKicker:'RL72 Marketing',
    storyTitle:'Make, plan and review campaigns',storyBody:'Draft content and produce private videos in one workspace.'},
};
const allowedPortalRoutes=new Set(['/portal/login','/portal/logout','/portal/appearance.js']);
const renderChild=fileURLToPath(new URL('../workers/creative-media/cli.ts',import.meta.url));

function reply(res:ServerResponse,status:number,message:string):void {
  res.writeHead(status,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store',
    'x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow'});
  res.end(message);
}

function ownsMarketingWorkspace(identity:{userId:string;workspaceId:string}|null):boolean {
  return identity?.workspaceId===MARKETING_WORKSPACE&&identity.userId===MARKETING_OWNER;
}

/** Only the standalone marketing ingress. There is no shared application fallback. */
export function createMarketingHandler(portal:PostgresPortalDeps,origin:URL,isReady:()=>Promise<boolean>){
  return async (req:IncomingMessage,res:ServerResponse):Promise<void>=>{
    const method=req.method??'GET';
    const raw=req.url??'/';
    if(!raw.startsWith('/')||raw.startsWith('//')||raw.includes('\\'))return reply(res,400,'Invalid request.');
    const url=new URL(raw,origin);
    if((method==='GET'||method==='HEAD')&&url.pathname==='/ready'){
      const ready=await isReady().catch(()=>false);
      return reply(res,ready?200:503,ready?'Ready':'Marketing is temporarily unavailable');
    }
    if(req.headers.host!==origin.host)return reply(res,421,'Misdirected request.');
    if(!['GET','HEAD','POST'].includes(method))return reply(res,405,'Method unavailable.');
    if(method==='POST'&&(req.headers.origin!==origin.origin
      ||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')))
      return reply(res,403,'Refresh this page before submitting the form.');
    if(['/','/portal','/portal/'].includes(url.pathname)&&(method==='GET'||method==='HEAD')){
      res.writeHead(303,{location:'/portal/seo-blog','cache-control':'no-store'});res.end();return;
    }
    if(!allowedPortalRoutes.has(url.pathname)&&url.pathname!=='/portal/seo-blog'&&!url.pathname.startsWith('/portal/seo-blog/'))
      return reply(res,404,'Page not found.');
    await handlePortal(req,res,portal);
  };
}

export async function startMarketing(env:NodeJS.ProcessEnv):Promise<void> {
  const production=env.NODE_ENV==='production';
  const origin=new URL(env.RL72_MARKETING_ORIGIN??env.RENDER_EXTERNAL_URL??'http://127.0.0.1:8107');
  const secret=env.RL72_MARKETING_SESSION_SECRET;
  const abuseSecret=env.RL72_MARKETING_ABUSE_SECRET;
  const port=Number(env.PORT??8107);
  if(!secret||secret.length<32||!abuseSecret||abuseSecret.length<32||secret===abuseSecret
    ||(production?origin.protocol!=='https:':!['localhost','127.0.0.1'].includes(origin.hostname))
    ||origin.pathname!=='/'||origin.username||origin.password||origin.search||origin.hash
    ||!Number.isInteger(port)||port<1||port>65535)
    throw new Error('Marketing portal origin or security configuration is invalid');
  const scoped=marketingRuntimeEnv(env);
  scoped.SESSION_SECRET=secret;
  // This controls a presentation preference in handleSeoBlog for this process.
  process.env.CONTENT_AREA_PREVIEW='enabled';
  const readyPool=createDatabasePool(loadDatabaseConfig('web',scoped));
  const platform=await (async()=>{
    try{
      await assertExpectedDatabaseInstallation(readyPool,MARKETING_INSTALLATION);
      await assertRuntimeSchemaCurrent(readyPool,undefined,scoped);
      return await buildPgPortalPlatform(scoped);
    }catch(error){await readyPool.end();throw error;}
  })();
  if(!platform.seoBlog){
    await Promise.all([platform.close(),readyPool.end()]);
    throw new Error('Marketing content workspace could not start');
  }
  const ownerAuth={
    resolve:async(...args:Parameters<typeof platform.auth.resolve>)=>{
      const identity=await platform.auth.resolve(...args);
      return ownsMarketingWorkspace(identity)?identity:null;
    },
    login:async(...args:Parameters<typeof platform.auth.login>)=>{
      const identity=await platform.auth.login(...args);
      if(ownsMarketingWorkspace(identity))return identity;
      if(identity)await platform.auth.revoke(identity.sessionToken);
      return null;
    },
    revoke:(token:string)=>platform.auth.revoke(token),
  };
  const deps:PostgresPortalDeps={
    kind:'postgres',auth:ownerAuth,crm:platform.crm,seoBlog:platform.seoBlog,abuse:platform.abuse,
    sessionSecret:secret,secure:production,abuseHashSecret:abuseSecret,portalBaseUrl:origin.origin,
    productProfile:profile,seoBlogApplicationName:'RL72 Marketing',
    requestContext:createPortalRequestContextResolver({
      hashSecret:abuseSecret,proxyMode:production?'render':'direct',
      directClientAddress:req=>req.socket.remoteAddress,
    }),
  };
  let worker:ChildProcess|undefined;
  let closing=false;
  // Only the render worker, using its own least-privilege pool. Credentials for
  // the installer, sign-in, billing and external providers are absent here.
  if(production){
    const {
      NODE_ENV,DATABASE_SSL_MODE,DATABASE_WORKER_URL,CREATIVE_MEDIA,RL72_MEDIA_WORKER_ENABLED,
      RL72_MEDIA_LOCAL_RENDER_ENABLED,RL72_MEDIA_DISPATCH_ENABLED,RL72_MEDIA_SERVICE_ENABLED,
      RL72_MEDIA_RETENTION_ENABLED,RL72_MEDIA_PILOT_WORKSPACE_ID,
    }=scoped;
    worker=spawn(process.execPath,['--import','tsx',renderChild,'serve'],{
      shell:false,stdio:'inherit',env:{PATH:env.PATH,NODE_ENV,DATABASE_SSL_MODE,DATABASE_WORKER_URL,
        CREATIVE_MEDIA,RL72_MEDIA_WORKER_ENABLED,RL72_MEDIA_LOCAL_RENDER_ENABLED,RL72_MEDIA_DISPATCH_ENABLED,
        RL72_MEDIA_SERVICE_ENABLED,RL72_MEDIA_RETENTION_ENABLED,RL72_MEDIA_PILOT_WORKSPACE_ID},
    });
    worker.on('error',()=>{if(!closing){console.error('Marketing render worker could not start');close(1);}});
    worker.on('exit',()=>{if(!closing){console.error('Marketing render worker stopped');close(1);}});
  }
  const handler=createMarketingHandler(deps,origin,async()=>{
    if(closing||production&&(!worker?.pid||worker.exitCode!==null||worker.signalCode!==null))return false;
    await assertExpectedDatabaseInstallation(readyPool,MARKETING_INSTALLATION);
    return true;
  });
  const server=createServer((req,res)=>void handler(req,res).catch(()=>{
    console.error('RL72 Marketing request failed');
    if(!res.headersSent)reply(res,503,'Marketing is temporarily unavailable.');else res.end();
  }));
  function close(code:number):void {
    if(closing)return;
    closing=true;
    worker?.kill('SIGTERM');
    server.close(()=>void Promise.allSettled([platform.close(),readyPool.end()]).then(()=>{process.exitCode=code;}));
    server.closeIdleConnections();
  }
  server.on('error',()=>close(1));
  process.once('SIGTERM',()=>close(0));
  process.once('SIGINT',()=>close(0));
  server.listen(port,production?'0.0.0.0':'127.0.0.1',()=>console.log('RL72 Marketing portal listening'));
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  delete process.env.RL72_MARKETING_PROVISION_DATABASE_URL;
  delete process.env.RL72_MARKETING_FIRST_PASSWORD;
  startMarketing(process.env).catch(()=>{console.error('RL72 Marketing could not start');process.exitCode=1;});
}
