import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {allowPrivateMediaPilotLedger,PRIVATE_MEDIA_PILOT_MIGRATIONS} from '../src/db/native-media-pilot-schema.js';
import type {SqlMigration} from '../src/db/migrate.js';
import {MHP_BOOK_CRM_MIGRATION,MHP_BOOK_CRM_CHECKSUM} from '../src/db/mhp-book-crm-schema.js';
import {nativeMediaPilotWorkspace,sendPrivateMp4} from '../src/portal/native-media-pilot.js';
import {workerCommandGate} from '../src/workers/creative-media/worker-gate.js';

const workspace='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const enabled={
  CREATIVE_MEDIA:'enabled',
  RL72_MEDIA_LOCAL_RENDER_ENABLED:'true',
  RL72_MEDIA_RETENTION_ENABLED:'true',
  RL72_MEDIA_PILOT_WORKSPACE_ID:workspace,
};

test('native media pilot needs an exact selected workspace and all its gates',()=>{
  assert.equal(nativeMediaPilotWorkspace({},workspace),null);
  assert.equal(nativeMediaPilotWorkspace(enabled,workspace),workspace);
  assert.equal(nativeMediaPilotWorkspace(enabled,other),null);
  assert.equal(nativeMediaPilotWorkspace(enabled,null),null);
  assert.equal(nativeMediaPilotWorkspace({...enabled,RL72_MEDIA_PILOT_WORKSPACE_ID:'*'},workspace),null);
  assert.equal(nativeMediaPilotWorkspace({...enabled,RL72_MEDIA_RETENTION_ENABLED:'false'},workspace),null);
});

test('the recovery build admits only an exact contiguous pilot prefix and blocks activation on a partial ledger',()=>{
  const foundation=['0160_group_hq_staff_crm.sql','35f3dab6465c7f24081bd0387d2b52a171aa0d2a4a4982e30308477297157960'] as const;
  const manifest=Array.from({length:160},(_,index):SqlMigration=>({
    filename:index===159?foundation[0]:'foundation-'+index,
    checksum:index===159?foundation[1]:'foundation',
    sql:'',version:index+1,
  }));
  const [first,second]=PRIVATE_MEDIA_PILOT_MIGRATIONS;
  const partial=new Map<string,string>([foundation,first]);
  assert.throws(()=>allowPrivateMediaPilotLedger(manifest,partial,enabled),/complete migration batch/);
  allowPrivateMediaPilotLedger(manifest,partial,{});
  assert.deepEqual([...partial],[foundation]);

  for(const rejected of [
    new Map<string,string>([foundation,second]),
    new Map<string,string>([foundation,[first[0],'wrong checksum']]),
  ]){
    const before=[...rejected];
    allowPrivateMediaPilotLedger(manifest,rejected,{});
    assert.deepEqual([...rejected],before);
  }
  const complete=new Map<string,string>([foundation,...PRIVATE_MEDIA_PILOT_MIGRATIONS]);
  allowPrivateMediaPilotLedger(manifest,complete,enabled);
  assert.deepEqual([...complete],[foundation]);
});

test('a 159-based worker can restart on the reviewed 160 and pilot schema only',()=>{
  const base=[MHP_BOOK_CRM_MIGRATION,MHP_BOOK_CRM_CHECKSUM] as const;
  const web=['0160_group_hq_staff_crm.sql','35f3dab6465c7f24081bd0387d2b52a171aa0d2a4a4982e30308477297157960'] as const;
  const bundled=Array.from({length:159},(_,i):SqlMigration=>({
    filename:i===158?base[0]:`fixture-${i}`,checksum:i===158?base[1]:'fixture',sql:'',version:i+1,
  }));
  const exact=new Map<string,string>([base,web,...PRIVATE_MEDIA_PILOT_MIGRATIONS]);
  allowPrivateMediaPilotLedger(bundled,exact,{});
  assert.deepEqual([...exact],[base]);
  const unknown=new Map<string,string>([base,web,PRIVATE_MEDIA_PILOT_MIGRATIONS[1]]);
  const before=[...unknown];
  allowPrivateMediaPilotLedger(bundled,unknown,{});
  assert.deepEqual([...unknown],before);
});

test('scheduled rendering requires one workspace and keeps private disk and calendar paths out',()=>{
  const batch={...enabled,RL72_MEDIA_WORKER_ENABLED:'true',RL72_MEDIA_DISPATCH_ENABLED:'true'};
  assert.doesNotThrow(()=>workerCommandGate(batch,'pilot-batch'));
  for(const forbidden of [
    {...batch,RL72_MEDIA_PILOT_WORKSPACE_ID:''},
    {...batch,RL72_MEDIA_PRIVATE_FILES_ENABLED:'true'},
    {...batch,RL72_MEDIA_NATIVE_CALENDAR_ENABLED:'true'},
  ])assert.throws(()=>workerCommandGate(forbidden,'pilot-batch'),/explicit workspace/);
});

test('private video responses honour one range, HEAD and attachment semantics',async()=>{
  const fixture=Buffer.from('0123456789');
  const server=createServer((req,res)=>sendPrivateMp4(req,res,fixture,req.url==='/download'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    const local=`http://127.0.0.1:${address.port}`;
    const range=await fetch(local,{headers:{range:'bytes=2-4'}});
    assert.equal(range.status,206);
    assert.equal(range.headers.get('content-range'),'bytes 2-4/10');
    assert.equal(range.headers.get('cache-control'),'private, no-store');
    assert.equal(range.headers.get('cross-origin-resource-policy'),'same-origin');
    assert.equal(await range.text(),'234');

    const head=await fetch(local+'/download',{method:'HEAD'});
    assert.equal(head.status,200);
    assert.equal(head.headers.get('content-length'),'10');
    assert.equal(head.headers.get('content-disposition'),'attachment; filename="private-video.mp4"');
    assert.equal(await head.text(),'');
    const invalid=await fetch(local,{headers:{range:'bytes=0-1,3-4'}});
    assert.equal(invalid.status,416);
    assert.equal(invalid.headers.get('content-range'),'bytes */10');
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
