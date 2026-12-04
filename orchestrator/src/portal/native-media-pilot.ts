import {randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Pool} from 'pg';
import {checkVideoEditPlan,checkedEditId} from '../creative-studio/media-edit-plan.js';
import {PgMediaEditStore} from '../creative-studio/media-edit-pg-store.js';
import {PgLocalOutputReviewOwner} from '../creative-studio/media-local-output-review.js';
import {PgLocalRenderOwner} from '../creative-studio/media-local-render-pg-store.js';
import {PgMediaErasureOwner} from '../creative-studio/media-retention.js';
import {PgCreativeVideoSources} from '../creative-studio/media-video-source-pg-store.js';
import type {PgSeoBlogPrincipal} from '../seo-blog/pg-store.js';
import {SeoBlogError} from '../seo-blog/types.js';
import type {PortalSessionIdentity} from './auth-service.js';
import {creativeMediaEditorPage} from './creative-media-editor-view.js';
import {creativeMediaLocalOutputReviewPage} from './creative-media-local-output-review-view.js';
import {creativeMediaLocalRenderPage} from './creative-media-local-render-view.js';
import {creativeMediaSuitePage} from './creative-media-suite-view.js';
import {creativeVideoSourcesPage} from './creative-media-video-sources-view.js';
import {videoByteRange} from './media-video-byte-range.js';
import type {Shell} from './seo-blog-view.js';

const pages=['videos','sources','edits','local-renders','local-outputs/review'] as const;
const writes=['sources','edits','local-renders','local-outputs/review','erase'] as const;
const assetRoute=/^creative\/(sources|local-outputs)\/([0-9a-f-]{36})\/(stream|download)$/u;
const scope=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;

export function nativeMediaPilotWorkspace(env:NodeJS.ProcessEnv,sessionWorkspace:string|null):string|null {
  const workspace=env.RL72_MEDIA_PILOT_WORKSPACE_ID?.trim().toLowerCase();
  if(env.CREATIVE_MEDIA!=='enabled'||env.RL72_MEDIA_LOCAL_RENDER_ENABLED!=='true'
    ||env.RL72_MEDIA_RETENTION_ENABLED!=='true'||!workspace||!scope.test(workspace)
    ||workspace!==sessionWorkspace?.toLowerCase())return null;
  return workspace;
}
export function isNativeMediaRoute(rest:string):boolean {
  return [...pages,...writes].some(page=>rest==='creative/'+page)||assetRoute.test(rest);
}

export function sendPrivateMp4(req:IncomingMessage,res:ServerResponse,bytes:Buffer,download:boolean):void {
  const range=videoByteRange(req.headers.range,bytes.length);
  const headers:Record<string,string>={
    'content-type':'video/mp4',
    'content-disposition':download?'attachment; filename="private-video.mp4"':'inline',
    'accept-ranges':'bytes',
    'cache-control':'private, no-store',
    'x-content-type-options':'nosniff',
    'x-robots-tag':'noindex, nofollow',
    'cross-origin-resource-policy':'same-origin',
    'referrer-policy':'no-referrer',
  };
  if(range.kind==='invalid'){
    res.writeHead(416,{...headers,'content-range':'bytes */'+bytes.length,'content-length':'0'});
    res.end();
    return;
  }
  const body=range.kind==='partial'?bytes.subarray(range.start,range.end+1):bytes;
  headers['content-length']=String(body.byteLength);
  if(range.kind==='partial')headers['content-range']=`bytes ${range.start}-${range.end}/${bytes.length}`;
  res.writeHead(range.kind==='partial'?206:200,headers);
  res.end(req.method==='HEAD'?undefined:body);
}

/** The portal supplies its existing session, origin and CSRF checks. SQL verifies owner access. */
export class NativeMediaPilot {
  private readonly sources:PgCreativeVideoSources;
  private readonly edits:PgMediaEditStore;
  private readonly renders:PgLocalRenderOwner;
  private readonly reviews:PgLocalOutputReviewOwner;
  private readonly erasure:PgMediaErasureOwner;

  constructor(readonly workspace:string,pool:Pool,principal:PgSeoBlogPrincipal,env:NodeJS.ProcessEnv){
    this.sources=new PgCreativeVideoSources(pool,principal);
    this.edits=new PgMediaEditStore(pool,principal);
    this.renders=new PgLocalRenderOwner(pool,principal,env);
    this.reviews=new PgLocalOutputReviewOwner(pool,principal,env);
    this.erasure=new PgMediaErasureOwner(pool,principal,env);
  }

  async page(rest:string,shell:Shell):Promise<string> {
    const ws=this.workspace;
    switch(rest){
      case 'creative/videos': {
        const [sources,edits,renders]=await Promise.all([this.sources.list(ws),this.edits.list(ws),this.renders.outputs(ws)]);
        return creativeMediaSuitePage(shell,{audience:'affiliate',
          counts:{products:0,sources:sources.length,timelines:edits.length,renders:renders.length,reports:0},
          available:new Set(pages.filter(page=>page!=='videos'))});
      }
      case 'creative/sources':
        return creativeVideoSourcesPage(shell,await this.sources.list(ws),randomUUID(),{ownedOnly:true});
      case 'creative/edits': {
        const [sources,edits]=await Promise.all([this.sources.list(ws),this.edits.list(ws)]);
        const ready=sources.filter(source=>source.state==='verified_technical');
        return creativeMediaEditorPage(shell,ready,edits.filter(edit=>ready.some(source=>source.id===edit.sourceId)),randomUUID);
      }
      case 'creative/local-renders': {
        const [sources,projects,jobs,outputs]=await Promise.all([
          this.sources.list(ws),this.edits.list(ws),this.renders.list(ws),this.renders.outputs(ws),
        ]);
        return creativeMediaLocalRenderPage(shell,{sources,projects,jobs,outputs,
          probes:sources.filter(source=>source.state==='verified_technical').map(source=>({sourceId:source.id,status:'verified_technical'})),
          newCommand:randomUUID,newJob:randomUUID});
      }
      case 'creative/local-outputs/review': {
        const [outputs,reviews]=await Promise.all([this.renders.outputs(ws),this.reviews.list(ws)]);
        return creativeMediaLocalOutputReviewPage(shell,outputs,reviews,randomUUID);
      }
      default:throw new SeoBlogError(404,'That video page is unavailable.');
    }
  }

  async asset(rest:string):Promise<{bytes:Buffer;download:boolean}|null> {
    const route=assetRoute.exec(rest);
    if(!route)return null;
    const [,table,rawId,mode]=route;
    const id=checkedEditId(rawId!);
    if(table==='sources'&&mode!=='stream')throw new SeoBlogError(404,'That private video is unavailable.');
    const file=table==='sources'?await this.sources.load(this.workspace,id):await this.renders.load(this.workspace,id);
    if(file.mime!=='video/mp4')throw new SeoBlogError(404,'That private video is unavailable.');
    return {bytes:file.bytes,download:mode==='download'};
  }

  async submit(rest:string,fields:URLSearchParams,file:{filename:string;data:Buffer}|null):Promise<{tab:string;message:string}> {
    const workspaceId=this.workspace;
    const value=(field:string)=>fields.get(field)??'';
    const confirmed=(field:string)=>value(field)==='1';
    const revision=(field:string)=>{
      const raw=value(field);
      if(!/^\d{1,3}$/u.test(raw))throw new SeoBlogError(400,'Reload the page and try again.');
      return Number(raw);
    };
    const commandId=()=>checkedEditId(value('commandId'));
    switch(rest){
      case 'creative/sources':
        if(!file||value('rights')!=='owned')throw new SeoBlogError(400,'Choose an MP4 you own.');
        await this.sources.upload({workspaceId,commandId:commandId(),bytes:file.data,fileName:file.filename,
          rights:'owned',evidenceSha256:null,rightsConfirmed:confirmed('rightsConfirmed')});
        return {tab:'sources',message:'Video saved privately. We will check it before you can edit.'};
      case 'creative/edits': {
        const [sourceId,sourceSha256,extra]=value('source').split(':');
        const raw=value('planJson');
        if(!sourceId||!sourceSha256||extra!==undefined||Buffer.byteLength(raw)>12000)
          throw new SeoBlogError(400,'Choose a video and check the edit.');
        let parsed:unknown;
        try{parsed=JSON.parse(raw);}
        catch{throw new SeoBlogError(400,'Open the video editor and save the edit again.');}
        await this.edits.save({workspaceId,commandId:commandId(),projectId:value('projectId')||undefined,
          sourceId,sourceSha256,expectedRevision:revision('expectedRevision'),plan:checkVideoEditPlan(parsed)});
        return {tab:'local-renders',message:'Edit saved. You can now create a private video.'};
      }
      case 'creative/local-renders':
        await this.renders.enqueue({workspaceId,commandId:commandId(),jobId:checkedEditId(value('jobId')),
          projectId:value('projectId'),revision:revision('revision'),sourceSha256:value('sourceSha256'),
          planSha256:value('planSha256'),rightsConfirmed:confirmed('rightsConfirmed')});
        return {tab:'local-renders',message:'Your video is queued. Refresh this page to check progress.'};
      case 'creative/local-outputs/review': {
        const decision=value('decision');
        if(decision!=='reviewed_private'&&decision!=='rejected_private'&&decision!=='withdrawn_private')
          throw new SeoBlogError(400,'Choose a review action.');
        await this.reviews.review({workspaceId,commandId:commandId(),outputId:value('outputId'),outputSha256:value('outputSha256'),
          expectedRevision:revision('expectedRevision'),decision,rightsConfirmed:confirmed('rightsConfirmed'),
          claimsConfirmed:confirmed('claimsConfirmed'),disclosureConfirmed:confirmed('disclosureConfirmed')});
        return {tab:'local-outputs/review',message:'Private review saved.'};
      }
      case 'creative/erase': {
        const kind=value('kind');
        if(!confirmed('confirm')||(kind!=='source'&&kind!=='local_output'))
          throw new SeoBlogError(400,'Confirm which video to delete.');
        await this.erasure.erase(workspaceId,kind,value('id'));
        return {tab:kind==='source'?'sources':'local-renders',message:'Video access has been removed. The stored copy is queued for deletion.'};
      }
      default:throw new SeoBlogError(404,'That video action is unavailable.');
    }
  }
}

export function createNativeMediaPilot(pool:Pool,identity:PortalSessionIdentity,requestId:string,env:NodeJS.ProcessEnv):NativeMediaPilot|null {
  const workspace=nativeMediaPilotWorkspace(env,identity.workspaceId);
  if(!workspace)return null;
  const principal={kind:'user' as const,userId:identity.userId,sessionToken:identity.sessionToken,requestId,selectedWorkspaceId:workspace};
  return new NativeMediaPilot(workspace,pool,principal,env);
}
