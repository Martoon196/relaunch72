import test from 'node:test';
import assert from 'node:assert/strict';
import {runMediaService} from '../src/workers/creative-media/service.js';
import {workerCommandGate} from '../src/workers/creative-media/worker-gate.js';
import {checkVideoEditPlan} from '../src/creative-studio/media-edit-plan.js';
import {sweepMediaRenderTemps} from '../src/creative-studio/media-local-render.js';
import {mkdir,mkdtemp,readdir,rm,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('supervised loop cleans before work, handles a failed workspace and drains on shutdown',async()=>{
 const controller=new AbortController(),actions:string[]=[];
 await runMediaService({workspaces:async()=>['one','two'],cleanup:async ws=>{actions.push('clean:'+ws);},tick:async ws=>{actions.push('tick:'+ws);if(ws==='one')throw Error('transient');controller.abort();},sweepRenderTemps:async()=>{actions.push('sweep-render-temps');},onError:()=>actions.push('held')},{signal:controller.signal,pollMs:1000});
 assert.deepEqual(actions,['clean:one','tick:one','held','clean:two','tick:two','sweep-render-temps']);
});
test('service stays dark and cannot be enabled by paid-provider flags',()=>{
 assert.throws(()=>workerCommandGate({RL72_MEDIA_WORKER_ENABLED:'true',RL72_MEDIA_PROVIDER_SUBMISSIONS_ALLOWED:'true'},'serve'),/disabled/);
});
test('render cleanup removes an abandoned render directory and keeps current and unrelated files',async()=>{
 const root=await mkdtemp(join(tmpdir(),'rl72-sweep-test-'));
 try{
  const abandoned=await mkdtemp(join(root,'rl72-local-render-'));
  const current=await mkdtemp(join(root,'rl72-object-render-'));
  await mkdir(join(root,'other-private-storage'),{mode:0o700});
  const past=new Date(Date.now()-11*60_000);
  await utimes(abandoned,past,past);
  assert.equal(await sweepMediaRenderTemps(root),1);
  assert.deepEqual((await readdir(root)).sort(),['other-private-storage',current.slice(root.length+1)].sort());
 }finally{await rm(root,{recursive:true,force:true});}
});
test('affiliate timeline cannot omit or remove on-screen ad disclosure',()=>{
 const plan={canvas:'landscape',clips:[{startMs:0,endMs:1000,caption:'',transition:'cut',speed:1}],disclosure:''};
 for(const disclosure of ['', 'optional', '#advertisement', 'foo#ad'])assert.throws(()=>checkVideoEditPlan({...plan,disclosure}),/disclosure/);
 assert.equal(checkVideoEditPlan({...plan,disclosure:'#ad Affiliate promotion'}).disclosure,'#ad Affiliate promotion');
});

test('missing private disk keeps erasure pending without throwing or stalling the workspace',async()=>{
 const {PgMediaRetentionWorker}=await import('../src/creative-studio/media-retention.js');
 const queries:string[]=[];
 const client={query:async(sql:string)=>{queries.push(sql);return{rows:sql.includes(' AS v')?[{v:[{kind:'source',id:'22222222-2222-4222-8222-222222222222',object:{}}]}]:[]};},release:()=>{}};
 await new PgMediaRetentionWorker({connect:async()=>client} as never,'missing-disk',null).sweep('11111111-1111-4111-8111-111111111111');
 assert.equal(queries.filter(q=>q.includes('creative_media_retention')).length,1,'do not acknowledge disk erasure before deleting bytes');
});
