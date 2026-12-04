import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {sweepMediaRenderTemps} from '../creative-studio/media-local-render.js';
import {PgLocalRenderWorker,renderLocalVideo,runQueuedLocalRender} from '../creative-studio/media-local-render-pg-store.js';
import {PgMediaRetentionWorker} from '../creative-studio/media-retention.js';
import {PgVideoSourceProbeWorker} from '../creative-studio/media-source-probe.js';
import {PgOfflineMediaDiscovery,runOfflineMediaTick} from '../creative-studio/media-worker-dispatch.js';
import {assertExpectedDatabaseInstallation} from '../db/installation-identity.js';
import {createWorkerDatabasePool} from '../db/pool.js';
import {MARKETING_INSTALLATION,MARKETING_WORKSPACE,marketingRenderEnv} from './config.js';

export async function runMarketingRenderBatch(env:NodeJS.ProcessEnv,media:{
  measure?:Parameters<PgVideoSourceProbeWorker['run']>[2];
  render?:typeof renderLocalVideo;
}={}){
  const scoped=marketingRenderEnv(env);
  const pool=createWorkerDatabasePool(scoped);
  const requestId='marketing-render-'+randomUUID();
  try{
    await assertExpectedDatabaseInstallation(pool,MARKETING_INSTALLATION);
    await new PgMediaRetentionWorker(pool,requestId,null).sweep(MARKETING_WORKSPACE);
    const discovery=new PgOfflineMediaDiscovery(pool,requestId);
    const probe=new PgVideoSourceProbeWorker(pool,requestId);
    const ledger=new PgLocalRenderWorker(pool,requestId,scoped);
    return await runOfflineMediaTick(MARKETING_WORKSPACE,{
      pending:(workspace,limit)=>discovery.pending(workspace,limit,false),
      probe:(workspace,id)=>probe.run(workspace,id,media.measure),
      render:(workspace,id)=>runQueuedLocalRender(workspace,id,{ledger,renderer:media.render??renderLocalVideo}),
    },{env:scoped,limit:1});
  }finally{
    await pool.end();
  }
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const started=Date.now();
  const run=async()=>{
    if(process.platform!=='linux')throw new Error('Marketing rendering requires Linux');
    await sweepMediaRenderTemps();
    const receipts=await runMarketingRenderBatch(process.env);
    console.log('Marketing render batch',{
      elapsedMs:Date.now()-started,
      state:receipts[0]?.state??'idle',
      kind:receipts[0]?.kind,
    });
  };
  run().catch(()=>{console.error('Marketing render batch could not run');process.exitCode=1;});
}
