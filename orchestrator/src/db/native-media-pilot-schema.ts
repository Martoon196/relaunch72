import type {SqlMigration} from './migrate.js';
import {MHP_BOOK_CRM_MIGRATION,MHP_BOOK_CRM_CHECKSUM} from './mhp-book-crm-schema.js';

const LIVE_FOUNDATION='0160_group_hq_staff_crm.sql';
const LIVE_FOUNDATION_SHA='35f3dab6465c7f24081bd0387d2b52a171aa0d2a4a4982e30308477297157960';

/** Private owner pilot only. The canonical publishing drafts are a separate release. */
export const PRIVATE_MEDIA_PILOT_MIGRATIONS=[
  ['0161_native_media_native_video_role.sql','4aa8600d71094767eb3a76f3c3cefbf65c7486c9bced479e60821b3a193cafee'],
  ['0162_native_media_media_erasure_table.sql','8f2b5abca9f3cf1b394981cd2766372b29548946f3aaad6a2a9a7160de5c1e15'],
  ['0163_native_media_source_videos.sql','02e225a37b4199264b720939f73a84ea715709d3e6ff335797484046f84a1ae8'],
  ['0164_native_media_source_private_preview.sql','07211055d3d61e347defa8aa09dfdf6cbe8ea8eecb6981a47042303560fcae82'],
  ['0165_native_media_source_video_probe.sql','30db272c2a66da6f08d6eefe84e8a398f7c963cfc5a31173e5b78120fdcf8afb'],
  ['0166_native_media_edit_projects.sql','ba694aee88b07ded413691484c39d4d1f1fd730c6df6ea4229e098e1bd4e5519'],
  ['0167_native_media_local_render_jobs.sql','5351230bba00cad36eabb31db4932fb0431122bef235f6ba9e3c13daab99cd5e'],
  ['0168_native_media_local_output_private_review.sql','70f4e683bbd013df65049e50b7ee31f41e7c3ef0c6518f6588a18fe0d92ff0f0'],
  ['0169_native_media_media_worker_dispatch.sql','718f97cc16f97ed9de2a342750335200d8ae9619ad25d5f6df2d41744dc3af04'],
  ['0170_native_media_private_object_sources.sql','dd331e411e8fb2b5b725b25c48d5dfa87cac8334379127b7126fca08e9d3eba4'],
  ['0171_native_media_media_retention.sql','fc2bfc0fe0eb1b3c0c814232a322ea1b703437062e0b97a0b6c245d0a4955306'],
  ['0172_native_media_media_metadata_erasure.sql','b1c2f60870f917a5b09f573fba509af7c78b72ea90f3646b0f41d9f58de3eca7'],
] as const;

/** Keep canonical web and older workers ready while the reviewed additive batch is applied. */
export function allowPrivateMediaPilotLedger(
  migrations:readonly SqlMigration[],applied:Map<string,string>,env:NodeJS.ProcessEnv,
):void {
  const pilotRequested=env.CREATIVE_MEDIA==='enabled'&&env.RL72_MEDIA_LOCAL_RENDER_ENABLED==='true'
    &&env.RL72_MEDIA_RETENTION_ENABLED==='true'&&Boolean(env.RL72_MEDIA_PILOT_WORKSPACE_ID?.trim());
  if(pilotRequested&&PRIVATE_MEDIA_PILOT_MIGRATIONS.some(([filename,checksum])=>applied.get(filename)!==checksum))
    throw new Error('Private media pilot requires the complete migration batch');
  const tail=migrations.at(-1);
  const webBase=migrations.length===160&&tail?.filename===LIVE_FOUNDATION&&tail.checksum===LIVE_FOUNDATION_SHA;
  const workerBase=migrations.length===159&&tail?.filename===MHP_BOOK_CRM_MIGRATION&&tail.checksum===MHP_BOOK_CRM_CHECKSUM
    &&applied.get(MHP_BOOK_CRM_MIGRATION)===MHP_BOOK_CRM_CHECKSUM;
  if((!webBase&&!workerBase)||applied.get(LIVE_FOUNDATION)!==LIVE_FOUNDATION_SHA)return;
  let missing=false;
  const verified:string[]=[];
  for(const [filename,checksum] of PRIVATE_MEDIA_PILOT_MIGRATIONS){
    const existing=applied.get(filename);
    if(existing===undefined){missing=true;continue;}
    if(missing||existing!==checksum)return;
    verified.push(filename);
  }
  for(const filename of verified)applied.delete(filename);
  if(workerBase)applied.delete(LIVE_FOUNDATION);
}
