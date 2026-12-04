import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {allowPrivateMediaPilotLedger,PRIVATE_MEDIA_PILOT_MIGRATIONS} from '../src/db/native-media-pilot-schema.js';
import type {SqlMigration} from '../src/db/migrate.js';
import {nativeMediaPilotWorkspace,sendPrivateMp4} from '../src/portal/native-media-pilot.js';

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
