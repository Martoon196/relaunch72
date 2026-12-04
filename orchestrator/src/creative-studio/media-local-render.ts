/**
 * Bounded native FFmpeg render for a previously probed PRIVATE source and
 * owner-saved, immutable timeline. No network, provider API, subscription
 * charge, social publication, CDN URL, or second account system.
 *
 * The worker must first obtain the exact source bytes and plan snapshot from
 * PostgreSQL using a scoped worker lease; this function never treats browser
 * metadata or a guessed rights statement as trusted. Output remains a private
 * candidate until a separate technical probe and owner approval.
 */
import {captionWidth} from './media-caption-font.js';
import {fileURLToPath} from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { SeoBlogError } from '../seo-blog/types.js';
import { checkVideoEditPlan, videoEditDigest, type VideoEditPlan, type VideoCanvas } from './media-edit-plan.js';
import {PrivateMediaFiles,type PrivateMediaObject} from './media-private-files.js';
import {probePrivateMediaFile} from './media-object-sources.js';
import { ffprobeFromBytes, VIDEO_PROBE_VERSION, type VideoProbe } from './media-source-probe.js';

export const LOCAL_RENDER_MAX_BYTES = 20_000_000;
export const LOCAL_RENDER_FFMPEG_VERSION = 'rl72-native-ffmpeg-v1';
export type RenderDimensions = Readonly<{ width: number; height: number }>;
export interface LocalRenderSource {
  readonly bytes: Buffer;
  readonly sha256: string;
  /** Measured independently from the exact source bytes, not the client. */
  readonly probe: VideoProbe;
}
export interface LocalRenderOutput {
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly mime: 'video/mp4';
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
  readonly audioPresent: boolean;
  readonly renderVersion: typeof LOCAL_RENDER_FFMPEG_VERSION;
  readonly planSha256: string;
  readonly sourceSha256: string;
}
export function localRenderDimensions(canvas: VideoCanvas): RenderDimensions {
  if (canvas === 'portrait') return { width: 720, height: 1280 };
  if (canvas === 'square') return { width: 720, height: 720 };
  return { width: 1280, height: 720 };
}

/** Conservative fixed-rate envelope including AAC, muxing and timing margin. */
export const LOCAL_RENDER_VIDEO_BITRATE=480_000;
export function localRenderBitrate(plan:VideoEditPlan):number {
 const p=checkVideoEditPlan(plan),seconds=p.clips.reduce((n,c)=>n+(c.endMs-c.startMs)/c.speed,0)/1000;
 return Math.min(LOCAL_RENDER_VIDEO_BITRATE,Math.floor(((LOCAL_RENDER_MAX_BYTES-524288)/1.10*8/seconds-96000)/1000)*1000);
}
export function assertLocalRenderCapacity(plan:VideoEditPlan):number {
 const p=checkVideoEditPlan(plan),ms=p.clips.reduce((n,c)=>n+(c.endMs-c.startMs)/c.speed,0);
 return Math.ceil(ms/1000*(localRenderBitrate(p)+96_000)/8*1.10)+524288;
}

/** Four conservative-width lines; wide glyphs still fit the central safe area. */
export function wrappedVideoCaption(text:string,width:number):string {
 const max=width*.78,words=text.trim().split(/\s+/u),lines:string[]=[];let line='';
 for(const word of words){
  if(captionWidth(word)>max)throw new SeoBlogError(400,'A caption word is too long. Add a space or shorten it.');
  const next=line?line+' '+word:word;
  if(captionWidth(next)>max){lines.push(line);line=word;}else line=next;
 }
 if(line)lines.push(line);
 if(lines.length>6)return lines.slice(0,6).map((x,i)=>i===5?x.replace(/\s+\S+$/u,'')+'…':x).join('\n');
 return lines.join('\n');
}

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const safe = (value: string): string => value.replace(/[^a-zA-Z0-9_/.-]/gu, '');
const FONT_ROOT=typeof __dirname==='string'?join(__dirname,'assets')+'/':fileURLToPath(new URL('./assets/',import.meta.url));
const filterPath = (value: string): string => safe(value).replaceAll(':','\\:');

/** Build an FFmpeg filter graph from a checked, bounded single-source timeline. */
export function localRenderFilterGraph(
  plan: VideoEditPlan, sourceDurationMs: number, audioPresent: boolean,
  captionPaths: readonly string[],
): { graph: string; expectedDurationMs: number; dimensions: RenderDimensions } {
  const p = checkVideoEditPlan(plan);
  if (!Number.isSafeInteger(sourceDurationMs) || sourceDurationMs < 1000
    || sourceDurationMs > 36_000_000 || captionPaths.length !== p.clips.length)
    throw new SeoBlogError(400, 'Measured source and exact caption files required');
  if (p.clips.some(c => c.endMs > sourceDurationMs))
    throw new SeoBlogError(409, 'Saved trim extends beyond the measured source duration');
  const { width, height } = localRenderDimensions(p.canvas);
  const fragments: string[] = [];
  let duration = 0;
  const endpoints: string[] = [];
  for (const [i, clip] of p.clips.entries()) {
    const start = clip.startMs / 1000;
    const end = clip.endMs / 1000;
    const segment = (clip.endMs - clip.startMs) / clip.speed / 1000;
    duration += segment;
    const caption = clip.caption.trim();
    const title = caption;
    let graph = `[0:v:0]trim=start=${start}:end=${end},setpts=(PTS-STARTPTS)/${clip.speed},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;
    if (title) {
      const path = captionPaths[i];
      if (!path || !/^[a-zA-Z0-9_/.-]+$/u.test(path))
        throw new SeoBlogError(400, 'Caption file path is not trusted');
      graph += `,drawtext=fontfile=${filterPath(FONT_ROOT+'DejaVuSans.ttf')}:textfile=${filterPath(path)}:expansion=none:fontcolor=white:fontsize=28:line_spacing=8:x=(w-text_w)/2:y=h*0.45:box=1:boxcolor=black@0.55:boxborderw=12`;
    }
    if (clip.transition === 'fade' && segment >= 0.5) {
      const fade = Math.min(0.25, segment / 4);
      graph += `,fade=t=in:st=0:d=${fade},fade=t=out:st=${Math.max(0, segment-fade).toFixed(3)}:d=${fade}`;
    }
    graph += `,drawtext=text='#ad':fontfile=${filterPath(FONT_ROOT+'DejaVuSansMono-Bold.ttf')}:expansion=none:fontcolor=white:fontsize=48:x=w*0.15:y=h*0.22:box=1:boxcolor=black:boxborderw=12`;
    fragments.push(graph+`[v${i}]`);
    const audio = audioPresent
      ? `[0:a:0]atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS,atempo=${clip.speed},volume=${clip.volume??1}[a${i}]`
      : `anullsrc=r=44100:cl=stereo,atrim=duration=${segment},asetpts=PTS-STARTPTS[a${i}]`;
    fragments.push(audio);
    endpoints.push(`[v${i}][a${i}]`);
  }
  fragments.push(endpoints.join('')+`concat=n=${p.clips.length}:v=1:a=1[v][a]`);
  return {
    graph: fragments.join(';'),
    expectedDurationMs: Math.round(duration * 1000),
    dimensions: { width, height },
  };
}

const segmentDeadlineSeconds=240;
const renderTempGraceMs=10*60_000;

/** Sweep stale directories owned by the worker account, including pre-repair renders. */
export async function sweepMediaRenderTemps(root=tmpdir(),now=Date.now()):Promise<number> {
  const uid=process.getuid?.();
  let removed=0;
  for(const entry of await readdir(root,{withFileTypes:true})){
    if(removed>=16)break;
    if(!entry.isDirectory()||!/^rl72-(local|object)-render-[A-Za-z0-9]{6}$/u.test(entry.name))continue;
    const path=join(root,entry.name);
    const info=await lstat(path).catch((error:NodeJS.ErrnoException)=>{
      if(error.code!=='ENOENT')throw error;
      return null;
    });
    if(!info?.isDirectory()||(uid!==undefined&&(info.uid!==uid||(info.mode&0o077)!==0))
      ||now-info.mtimeMs<renderTempGraceMs)continue;
    await rm(path,{recursive:true,force:true,maxRetries:2});
    removed++;
  }
  return removed;
}

async function runFFmpeg(binary: string, args: readonly string[], signal?:AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    let failure:Error|undefined, diagnosticBytes=0;
    // The deadline runs outside Node and still applies if the worker is killed.
    const child = spawn('timeout', ['--signal=KILL',String(segmentDeadlineSeconds),
      'prlimit','--as=1073741824','--cpu=180','--nofile=64','--',binary,...args], {
      shell: false, detached:true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    const stop=(error:Error)=>{
      if(failure)return;
      failure=error;
      if(child.pid&&child.exitCode===null&&child.signalCode===null){
        try{process.kill(-child.pid,'SIGKILL');}
        catch{child.kill('SIGKILL');}
      }
    };
    const abort=()=>stop(new SeoBlogError(409,'Video is no longer available to create'));
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();
    const memoryWatch=setInterval(async()=>{
      if(!child.pid||failure)return;
      try{
        const children=await readFile(`/proc/${child.pid}/task/${child.pid}/children`,'utf8');
        const rss=await Promise.all(children.trim().split(/\s+/u).filter(pid=>/^\d+$/u.test(pid)).map(async pid=>{
          const status=await readFile(`/proc/${pid}/status`,'utf8');
          return Number(status.match(/^VmRSS:\s+(\d+)/mu)?.[1]??0);
        }));
        if(rss.reduce((a,b)=>a+b,0)>262144)stop(new SeoBlogError(413,'Native renderer exceeded memory budget'));
      }catch{/* The subprocess can exit while /proc is being read. */}
    },100);
    child.stderr.on('data',(chunk:Buffer)=>{
      diagnosticBytes+=chunk.length;
      if(diagnosticBytes>32_000)stop(new SeoBlogError(502,'Native renderer exceeded diagnostic limits'));
    });
    child.on('error',()=>{failure??=new SeoBlogError(503,'Native renderer executable is unavailable');});
    child.on('close',(code,exitSignal)=>{
      clearInterval(memoryWatch);
      signal?.removeEventListener('abort',abort);
      if(failure)reject(failure);
      else if(code===0)resolve();
      else if(code===124||code===137||exitSignal==='SIGKILL')reject(new SeoBlogError(504,'Native render exceeded the safe processing deadline'));
      else if(code===126||code===127)reject(new SeoBlogError(503,'Native renderer executable is unavailable'));
      else reject(new SeoBlogError(502,'Native renderer failed on the private, checked timeline'));
    });
  });
}

/**
 * ffprobe checks source bytes again inside this worker before FFmpeg touches
 * them. A source with merely an owner-declared licence is never represented
 * as independently copyright-verified.
 */
export async function renderLocalVideo(
  source: LocalRenderSource, plan: VideoEditPlan,
  opts: { ffmpeg?: string; measure?: (bytes: Buffer) => Promise<VideoProbe>;
    render?: (binary: string, args: readonly string[]) => Promise<void>; signal?:AbortSignal } = {},
): Promise<LocalRenderOutput> {
  if (!Buffer.isBuffer(source.bytes) || source.bytes.length < 1024
    || source.bytes.length > LOCAL_RENDER_MAX_BYTES || sha(source.bytes) !== source.sha256)
    throw new SeoBlogError(409, 'Private video bytes no longer match approved source');
  assertLocalRenderCapacity(plan);
  const measured = source.probe;
  if (measured.status !== 'verified_technical' || measured.checkerVersion !== VIDEO_PROBE_VERSION
    || !Number.isSafeInteger(measured.durationMs) || measured.durationMs! < 1000
    || !Number.isInteger(measured.width) || !Number.isInteger(measured.height)
    || !Number.isFinite(measured.frameRate) || typeof measured.audioPresent !== 'boolean')
    throw new SeoBlogError(409, 'Exact source technical probe required');
  const measure = opts.measure ?? ffprobeFromBytes;
  const fresh = await measure(source.bytes);
  if(fresh.status==='rejected'&&['probe_failed','tool_unavailable'].includes(fresh.rejectionCode??''))throw new SeoBlogError(503,'Video check is temporarily unavailable. We will retry.');
  if (fresh.status !== 'verified_technical' || fresh.checkerVersion !== VIDEO_PROBE_VERSION
    || fresh.durationMs !== measured.durationMs
    || fresh.width !== measured.width || fresh.height !== measured.height
    || fresh.videoCodec !== measured.videoCodec || fresh.audioPresent !== measured.audioPresent)
    throw new SeoBlogError(409, 'Fresh source verification disagrees with persisted media probe');
  const checked = checkVideoEditPlan(plan);
  const dir = await mkdtemp(join(tmpdir(), 'rl72-local-render-'));
  try {
    const inputPath = join(dir, 'source.mp4');
    await writeFile(inputPath, source.bytes, {flag:'wx',mode:0o600});
    return await renderInputFile(inputPath,dir,source.sha256,checked,measured,measure,opts);
  } finally {
    await rm(dir,{recursive:true,force:true,maxRetries:2});
  }
}

async function renderInputFile(inputPath:string,dir:string,sourceSha256:string,checked:VideoEditPlan,measured:VideoProbe,
 measure:(bytes:Buffer)=>Promise<VideoProbe>,opts:{ffmpeg?:string;render?:(binary:string,args:readonly string[])=>Promise<void>;signal?:AbortSignal}):Promise<LocalRenderOutput>{
 assertLocalRenderCapacity(checked);
 const encode=async(args:readonly string[])=>{
  opts.signal?.throwIfAborted();
  const now=new Date();
  await utimes(dir,now,now);
  await (opts.render??runFFmpeg)(opts.ffmpeg??'ffmpeg',args,opts.signal);
 };
 try{for(const font of ['DejaVuSans.ttf','DejaVuSansMono-Bold.ttf'])if(!(await stat(FONT_ROOT+font)).isFile())throw Error('Font missing');}
 catch{throw new SeoBlogError(503,'Video caption font is temporarily unavailable. We will retry.');}
 const bitrate=localRenderBitrate(checked);
 const outputPath=join(dir,'candidate.mp4');
    const captionFiles: string[] = [];
    for (const [i, clip] of checked.clips.entries()) {
      const path = join(dir,`caption-${i}.txt`);
      const content = wrappedVideoCaption(clip.caption.normalize('NFC'),localRenderDimensions(checked.canvas).width);
      if (content) await writeFile(path, content, {flag:'wx',mode:0o600});
      captionFiles.push(path);
    }
    // Each decoder sees exactly one bounded clip. Never fan a source into concat
    // filters: later branches can retain minutes of decoded 1080p frames in RAM.
    const graph = localRenderFilterGraph(checked,measured.durationMs!,measured.audioPresent===true,captionFiles);
    const segments:string[]=[];
    for(const [i,clip] of checked.clips.entries()) {
      const segmentPath=join(dir,`segment-${i}.mp4`);
      const duration=(clip.endMs-clip.startMs)/1000;
      const single=localRenderFilterGraph({...checked,clips:[{...clip,startMs:0,endMs:clip.endMs-clip.startMs}],disclosure:checked.disclosure},Math.max(1000,clip.endMs-clip.startMs),measured.audioPresent===true,[captionFiles[i]!]);
      const args=['-hide_banner','-nostdin','-loglevel','error','-y','-max_alloc','67108864',
        '-threads','1','-filter_complex_threads','1','-protocol_whitelist','file,pipe',
        '-format_whitelist','mov','-codec_whitelist','h264,aac,pcm_s16le',
        '-ss',String(clip.startMs/1000),'-t',String(duration),'-i',inputPath,
        '-filter_complex',single.graph,'-map','[v]','-map','[a]',
        '-c:v','libx264','-preset','veryfast','-b:v',String(bitrate),'-maxrate',String(bitrate),'-bufsize',String(bitrate*2),'-pix_fmt','yuv420p',
        '-x264-params','threads=1:lookahead_threads=1:rc-lookahead=4',
        '-c:a','aac','-b:a','96k','-ac','2','-ar','44100','-threads','1',
        '-fs',String(LOCAL_RENDER_MAX_BYTES),segmentPath];
      await encode(args);
      if((await stat(segmentPath)).size>=LOCAL_RENDER_MAX_BYTES)throw new SeoBlogError(413,'Segment exceeds private output capacity');
      segments.push(segmentPath);
    }
    const list=join(dir,'segments.txt');
    await writeFile(list,segments.map(path=>`file '${safe(basename(path))}'`).join('\n'),{flag:'wx',mode:0o600});
    await encode(['-hide_banner','-nostdin','-loglevel','error','-y',
      '-max_alloc','67108864','-threads','1','-f','concat','-safe','1','-protocol_whitelist','file,pipe',
      '-i',list,'-c','copy',
      // Leave room for the final video frame and AAC packet at the five-minute cap.
      '-t','299.9','-fs',String(LOCAL_RENDER_MAX_BYTES),'-movflags','+faststart',outputPath]);
    const info = await stat(outputPath);
    if (info.size < 1024 || info.size >= LOCAL_RENDER_MAX_BYTES)
      throw new SeoBlogError(413, 'Native output is incomplete or exceeds private storage capacity');
    const bytes = await readFile(outputPath);
    if (bytes.toString('ascii',4,8)!=='ftyp')
      throw new SeoBlogError(422, 'Native render did not produce a valid MP4 container');
    const outputProbe = await measure(bytes);
    if (outputProbe.status!=='verified_technical' || outputProbe.videoCodec!=='h264'
      || outputProbe.width !== graph.dimensions.width || outputProbe.height !== graph.dimensions.height
      || outputProbe.durationMs === undefined || outputProbe.durationMs>300_000
      || Math.abs(outputProbe.durationMs-graph.expectedDurationMs)>1500)
      throw new SeoBlogError(422, 'Rendered output did not pass an independent technical probe');
    return {
      bytes,sha256:sha(bytes),mime:'video/mp4',
      width:graph.dimensions.width,height:graph.dimensions.height,
      durationMs:outputProbe.durationMs,
      audioPresent:outputProbe.audioPresent===true,
      renderVersion:LOCAL_RENDER_FFMPEG_VERSION,
      planSha256:videoEditDigest(checked),
      sourceSha256:sourceSha256,
    };
}

/** Streaming large-source path; private source bytes never enter a whole-file Buffer. */
export async function renderLocalVideoFile(files:PrivateMediaFiles,object:PrivateMediaObject,probe:VideoProbe,plan:VideoEditPlan,signal?:AbortSignal):Promise<LocalRenderOutput>{
 assertLocalRenderCapacity(plan);
 const input=await files.verify(object),fresh=await probePrivateMediaFile(input);
 if(fresh.status==='rejected'&&['probe_failed','tool_unavailable'].includes(fresh.rejectionCode??''))throw new SeoBlogError(503,'Video check is temporarily unavailable. We will retry.');
 if(fresh.status!=='verified_technical'||probe.status!=='verified_technical'||fresh.checkerVersion!==probe.checkerVersion
  ||fresh.durationMs!==probe.durationMs||fresh.width!==probe.width||fresh.height!==probe.height||fresh.videoCodec!==probe.videoCodec||fresh.audioPresent!==probe.audioPresent)throw new SeoBlogError(409,'Exact independently measured object source required');
 const dir=await mkdtemp(join(tmpdir(),'rl72-object-render-'));
 try{return await renderInputFile(input.path,dir,input.sha256,checkVideoEditPlan(plan),fresh,ffprobeFromBytes,{signal});}
 finally{await rm(dir,{recursive:true,force:true,maxRetries:2});}
}
