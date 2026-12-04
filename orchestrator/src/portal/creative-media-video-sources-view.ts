import {creativeMediaErasureForm} from './creative-media-erasure-view.js';
/** Server-rendered private source intake using the existing Creative Studio shell and CSRF. */
import type { VideoSourceRow } from '../creative-studio/media-video-source-pg-store.js';
import { csrfField, layout, type Shell } from './seo-blog-view.js';
import { base, STYLE } from './creative-studio-view.js';
const e=(v:unknown):string=>String(v??'').replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function creativeVideoSourcesPage(shell:Shell,sources:readonly VideoSourceRow[],commandId:string,options:{ownedOnly?:boolean}={}):string {
  const listings=sources.map(s=>{
    const status=s.state==='verified_technical'?'Ready to edit':
      s.state==='rejected'?'Could not read this video. Export it as an MP4 at 1080p or lower and upload it again.':
      s.state==='probe_failed'?'We could not finish checking this video. Upload it again to start a new check.':
      s.state==='retry_pending'?'Checking video. You can leave this page and come back.':
      s.state==='deleted'?'Deleted':'Waiting for video check';
    return '<li><strong>'+e(s.state==='deleted'?'Deleted video':s.fileName)+'</strong> · '
      +(s.byteLength/1_000_000).toFixed(2)+' MB · '+e(s.rights==='owned'?'You own this video':'You have a licence')
      +' · <span class="pill warn">'+e(status)+'</span>'
      +(s.state==='verified_technical'?'<video controls preload="none" playsinline width="320" src="'+base(shell)+'/sources/'+e(s.id)+'/stream">Preview unavailable</video>':'')
      +(s.state==='deleted'?'':creativeMediaErasureForm(shell,'source',s.id))+'</li>';
  }).join('');
  const html='<section class="card"><h2>Private video sources</h2>'
    +'<p>Upload videos you own or have permission to use. They stay private.</p>'
    +'<p class="notice">A successful upload is not proof of playability, licence validity or publishing permission. '
    +'Uploading does not post your video.</p>'
    +'<p><a href="'+base(shell)+'">Back to Creative Studio</a></p></section>'
    +'<section class="card"><h2>Upload footage (20 MB maximum)</h2><p>Choose an MP4 up to 1080p. If your editor asks for an encoding option, choose H.264. For new iPhone recordings, open Settings › Camera › Formats and choose Most Compatible. Export existing footage as MP4 first. Library limit: 50 uploads or 200 MB.</p>'
    +'<form method="post" enctype="multipart/form-data" action="'+base(shell)+'/sources">'+csrfField(shell.csrf)
    +'<input type="hidden" name="commandId" value="'+e(commandId)+'">'
    +'<label>MP4 video <input type="file" name="'+(options.ownedOnly?'file':'video')+'" accept=".mp4,video/mp4" required></label>'
    +'<label>Rights<select name="rights" required><option value="owned">I own this footage</option>'
    +(options.ownedOnly?'':'<option value="licensed">I hold a licence for this footage</option>')+'</select></label>'
    +(options.ownedOnly?'':'<label>Licence document (required if licensed)<input type="file" name="licenceEvidence" accept=".pdf,.txt,.png,.jpg,.jpeg"></label>')
    +'<label><input type="checkbox" name="rightsConfirmed" value="1" required> I am authorised to store and use this source.</label>'
    +'<button type="submit">Upload private video</button></form></section>'
    +'<section class="card"><h2>Saved sources ('+sources.length+')</h2>'
    +(sources.length?'<ul>'+listings+'</ul>':'<p>No source videos uploaded yet.</p>')+'</section>';
  return layout(shell,'Private video sources',STYLE+html);
}
