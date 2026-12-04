/**
 * Trusted worker video probe using ffprobe stdin only. No paths, remote URLs,
 * provider secrets or shell interpolation. A successful probe confirms the
 * technical file, NOT rights, accuracy of product claims or social eligibility.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { withTransaction } from '../db/transaction.js';
import { SeoBlogError } from '../seo-blog/types.js';

export const VIDEO_PROBE_VERSION='rl72-ffprobe-v1';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const SHA=/^[a-f0-9]{64}$/u;
export interface VideoProbe {
  readonly status:'verified_technical'|'rejected'; readonly checkerVersion:string;
  readonly durationMs?:number;readonly width?:number;readonly height?:number;
  readonly frameRate?:number; readonly videoCodec?:string;readonly audioPresent?:boolean;
  readonly rejectionCode?:'unsupported'|'malformed'|'tool_unavailable'|'probe_failed';
}
/** The MOV demuxer also accepts QuickTime and 3GP. Check the measured MP4 brand. */
export function decodeMp4Ffprobe(input:unknown):VideoProbe {
  const format=(input as {format?:{format_name?:string;tags?:{major_brand?:string}}}|null)?.format;
  if(typeof format?.format_name!=='string'||!format.format_name.split(',').includes('mp4')
    ||!/^(iso[m2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/u.test(format.tags?.major_brand??''))
    return {status:'rejected',checkerVersion:VIDEO_PROBE_VERSION,rejectionCode:'unsupported'};
  return decodeFfprobe(input);
}
export const MP4_PROBE_FIELDS='format=duration,format_name:format_tags=major_brand:stream=codec_type,codec_name,width,height,avg_frame_rate';
export function decodeFfprobe(input:unknown):VideoProbe {
  const fail=(rejectionCode:NonNullable<VideoProbe['rejectionCode']>):VideoProbe=>
    ({status:'rejected',checkerVersion:VIDEO_PROBE_VERSION,rejectionCode});
  if(!input ||typeof input!=='object'||Array.isArray(input))return fail('malformed');
  const o=input as {format?:{duration?:string|number};streams?:unknown[]};
  if(!Array.isArray(o.streams)||o.streams.length>16)return fail('malformed');
  const videos=o.streams.filter(s=>s&&typeof s==='object'&&(s as {codec_type?:string}).codec_type==='video');
  if(videos.length!==1)return fail('unsupported');
  const v=videos[0] as Record<string,unknown>;
  const d=Number(o.format?.duration);
  const width=Number(v.width),height=Number(v.height),codec=String(v.codec_name??'');
  const rate=String(v.avg_frame_rate??'').split('/');
  const fps=rate.length===2?Number(rate[0])/Number(rate[1]):Number(rate[0]);
  if(!Number.isFinite(d)||d<1||d>36000||
    !Number.isInteger(width)||width<16||width>1920||
    !Number.isInteger(height)||height<16||height>1920||
    !Number.isFinite(fps)||fps<1||fps>60||
    codec!=='h264'||width*height>2073600)return fail('unsupported');
  const ms=Math.round(d*1000);
  return {status:'verified_technical',checkerVersion:VIDEO_PROBE_VERSION,durationMs:ms,
    width,height,frameRate:Math.round(fps*1000)/1000,videoCodec:codec,
    audioPresent:o.streams.some(s=>s&&typeof s==='object'&&(s as {codec_type?:string}).codec_type==='audio')};
}
export async function ffprobeFromBytes(bytes:Buffer,executable='ffprobe'):Promise<VideoProbe> {
  if(bytes.length<1024||bytes.length>20_000_000)throw new SeoBlogError(400,'Source size exceeds private blob limit');
  return new Promise(resolve=>{
    const args=['-v','error','-protocol_whitelist','pipe','-format_whitelist','mov','-max_alloc','67108864','-threads','1','-codec_whitelist','h264,aac,pcm_s16le','-show_entries',
      MP4_PROBE_FIELDS,'-of','json','-i','pipe:0'];
    let out='',err='',done=false;
    const child=spawn('prlimit',['--as=402653184','--cpu=12','--nofile=64','--',executable,...args],{shell:false,stdio:['pipe','pipe','pipe'],timeout:15_000});
    const finish=(probe:VideoProbe)=>{
      if(done)return;done=true;resolve(probe);
    };
    child.stdout.on('data',(part:Buffer)=>{out+=part.toString('utf8');if(out.length>100_000)child.kill('SIGKILL');});
    child.stderr.on('data',(part:Buffer)=>{err+=part.toString('utf8');if(err.length>10_000)child.kill('SIGKILL');});
    child.on('error',()=>finish({status:'rejected',checkerVersion:VIDEO_PROBE_VERSION,rejectionCode:'tool_unavailable'}));
    child.on('close',code=>{
      if(code!==0||out.length>100_000)return finish({status:'rejected',checkerVersion:VIDEO_PROBE_VERSION,rejectionCode:'probe_failed'});
      try{finish(decodeMp4Ffprobe(JSON.parse(out)));}catch{finish({status:'rejected',checkerVersion:VIDEO_PROBE_VERSION,rejectionCode:'malformed'});}
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(bytes);
  });
}
export type ProbeWorkerResult = {status:VideoProbe['status']|'retry_pending'|'probe_failed';replayed:boolean};
type ProbeTransaction = import('../db/transaction.js').DbTransaction;
export async function claimVideoProbe(db:ProbeTransaction, workspace:string, source:string, storage:'pg_blob'|'private_object') {
  return (await db.query<{token:string|null}>(
    'SELECT app_private.creative_media_video_probe_claim($1,$2,$3) AS token',[workspace,source,storage])).rows[0]!.token;
}
export async function recordVideoProbe(db:ProbeTransaction, workspace:string, source:string, token:string, sha:string, check:VideoProbe) {
  return (await db.query<{value:ProbeWorkerResult}>(
    'SELECT app_private.creative_media_video_probe_record($1,$2,$3,$4,$5) AS value',
    [workspace,source,token,sha,JSON.stringify(check)])).rows[0]!.value;
}

export class PgVideoSourceProbeWorker {
  constructor(private readonly pool:Pick<Pool,'connect'>,private readonly requestId:string){}
  private tx<T>(workspaceId:string,callback:(db:import('../db/transaction.js').DbTransaction)=>Promise<T>){
    return withTransaction(this.pool,{actorKind:'worker',workspaceId,requestId:this.requestId},callback);
  }
  async run(workspaceId:string,sourceId:string,probe:(bytes:Buffer)=>Promise<VideoProbe>=ffprobeFromBytes):
    Promise<ProbeWorkerResult> {
    if(!UUID.test(workspaceId)||!UUID.test(sourceId))throw new SeoBlogError(400,'Invalid source identity');
    const token=await this.tx(workspaceId,db=>claimVideoProbe(db,workspaceId,sourceId,'pg_blob'));
    if(!token)throw new SeoBlogError(409,'This video is being checked or no longer needs a check');
    const row=await this.tx(workspaceId,async db=>(await db.query<{
      mime:string;source_sha256:string;raw_bytes:Buffer
    }>('SELECT * FROM app_private.creative_media_video_probe_source($1,$2)',[workspaceId,sourceId])).rows[0]);
    if(!row)throw new SeoBlogError(409,'Source unavailable or already probed; never auto-repeat');
    const bytes=Buffer.from(row.raw_bytes);
    const actual=createHash('sha256').update(bytes).digest('hex');
    if(actual!==row.source_sha256||!SHA.test(actual))throw new SeoBlogError(409,'Source has changed since upload');
    let check:VideoProbe;
    try{check=await probe(bytes);}
    catch{check={status:'rejected',checkerVersion:VIDEO_PROBE_VERSION,rejectionCode:'probe_failed'};}
    if(check.status==='verified_technical') {
      const clean=decodeFfprobe({format:{duration:String((check.durationMs??0)/1000)},
        streams:[{codec_type:'video',codec_name:check.videoCodec,width:check.width,height:check.height,avg_frame_rate:String(check.frameRate)},
          ...(check.audioPresent?[{codec_type:'audio'}]:[])]});
      if(clean.status!=='verified_technical')throw new SeoBlogError(422,'Probe returned invalid technical metadata');
    }
    return this.tx(workspaceId,db=>recordVideoProbe(db,workspaceId,sourceId,token,actual,check));
  }
}
