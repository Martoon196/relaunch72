import { createHmac,randomBytes,timingSafeEqual } from 'node:crypto';
import type { IncomingMessage,ServerResponse } from 'node:http';
import { escapeHtml as e } from './ui.js';
import type { InvestorService } from './investor-service.js';
import { INVESTOR_CRITERIA_STYLE, investorCriteriaFields, parseInvestorCriteria } from './investor-criteria.js';
import { investorDealFilterGuide } from './investor-deal-filter.js';
export interface InvestorSiteSettings {
  slug:string;headline:string;introduction:string;locations:string;contact_email:string;privacy_url:string;
  requested_domain:string;published:boolean;row_version:number;
}
export interface PublicInvestorSite {slug:string;headline:string;introduction:string;locations:string;contactEmail:string;privacyUrl:string;brandName:string;accentColor:string}
export const INVESTOR_SITES_ROUTE='/investor-sites';
/** Presentation only: public site/capture remain the authority for this slug. */
export function investorEmbedCode(site:InvestorSiteSettings,origin:string,offer:string,dealFilter=false):{url:string;snippet:string}|null {
  if(!site.published||!site.privacy_url||!/^[a-z0-9][a-z0-9-]{2,59}$/.test(site.slug)
    ||offer.length<2||offer.length>100||/[\u0000-\u001f\u007f]/.test(offer))return null;
  let base:URL;try{base=new URL(origin);}catch{return null;}
  if(base.protocol!=='https:'||base.username||base.password)return null;
  const url=new URL(`${INVESTOR_SITES_ROUTE}/${encodeURIComponent(site.slug)}/embed`,base.origin);
  url.searchParams.set('offer',offer);
  if (dealFilter) url.searchParams.set('flow','deal-filter');
  const snippet=`<iframe title="${e(offer)}" src="${e(url.toString())}" style="width:100%;max-width:560px;height:${dealFilter ? 850 : 560}px;border:0" loading="lazy"></iframe>`;
  return {url:url.toString(),snippet};
}
export function siteFormToken(secret:string,slug:string,now=Date.now()):string {
  const body=`${Math.floor(now/1000)}.${randomBytes(16).toString('hex')}`;
  return body+'.'+createHmac('sha256',secret).update(`investor-site:${slug}:${body}`).digest('hex');
}
export function validSiteFormToken(secret:string,slug:string,token:string,now=Date.now()):boolean {
  if(!/^\d{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token))return false;
  const [stamp,nonce,mac]=token.split('.'),age=now/1000-Number(stamp);
  const expected=createHmac('sha256',secret).update(`investor-site:${slug}:${stamp}.${nonce}`).digest();
  return age>=0&&age<3600&&timingSafeEqual(expected,Buffer.from(mac!,'hex'));
}
export function investorSitePage(site:PublicInvestorSite,token:string,preview=false,received=false):string {
  const color=/^#[a-f0-9]{6}$/i.test(site.accentColor)?site.accentColor:'#4361d8';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${e(site.brandName)} · Property investment conversations</title>${preview?'<meta name="robots" content="noindex,nofollow">':''}<style>
  *{box-sizing:border-box}body{margin:0;background:#f6f5f1;color:#192523;font:16px/1.65 system-ui,sans-serif}a{color:inherit}header,main,footer{max-width:1180px;margin:auto;padding:28px 38px}header{display:flex;align-items:center;justify-content:space-between;gap:20px;border-bottom:1px solid #d8ded9}.brand{display:flex;gap:12px;align-items:center;font-weight:750;font-size:18px;text-decoration:none}.mark{width:38px;height:38px;display:grid;place-items:center;background:#192523;color:white;border-radius:11px}.mini{font-size:11px;text-transform:uppercase;letter-spacing:.16em;font-weight:700;color:#52625a}.hero{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(280px,.8fr);gap:65px;align-items:center;min-height:600px;padding:65px 0}h1{font:500 clamp(42px,5.5vw,72px)/1.05 Georgia,serif;letter-spacing:-.045em;margin:22px 0 26px}h2{font:500 30px/1.2 Georgia,serif;margin:6px 0 20px}.intro{max-width:600px;color:#52625a;white-space:pre-wrap;overflow-wrap:anywhere}.button{display:inline-block;padding:13px 23px;border:0;border-radius:9px;background:${color};color:white;font:600 14px/1.5 system-ui;text-decoration:none;cursor:pointer;min-height:48px}.outline{background:transparent;color:#192523;border:1px solid #bcc7bd}.hero-actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:30px}.visual{position:relative;min-height:390px;background:#e4e9df;border-radius:130px 130px 18px 18px;overflow:hidden;display:flex;align-items:flex-end;padding:28px}.building{position:absolute;bottom:70px;width:110px;background:#becbb6;border:1px solid #a3b39d;height:220px;left:22px}.building.two{left:145px;height:270px;background:#d3dacb;width:100px}.building.three{left:258px;height:170px;background:#afc1a6}.building:after{content:'';position:absolute;inset:24px 20px;background:repeating-linear-gradient(0deg,transparent 0 24px,#8e9f85 24px 38px);opacity:.65}.visual-caption{z-index:1;background:#fff;padding:20px;border-radius:12px;box-shadow:0 8px 25px #19252312;width:100%}.visual-caption strong{font:500 24px Georgia,serif;display:block}.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:26px;padding:35px 0 60px;border-top:1px solid #d8ded9}.step-num{font-size:12px;color:#61765a}.steps h3{font-size:17px}.steps p{color:#52625a;font-size:14px}.contact{display:grid;grid-template-columns:1fr 1.2fr;gap:60px;background:#fff;border:1px solid #d8ded9;border-radius:18px;padding:38px;margin-bottom:50px}.contact p{color:#52625a}label{display:grid;gap:6px;font-size:13px;font-weight:600;margin-bottom:18px}input,textarea{border:1px solid #bec8c0;border-radius:8px;padding:12px;font:400 16px/1.5 system-ui;width:100%;min-width:0}textarea{resize:vertical}.check{display:flex;gap:10px;align-items:flex-start;font-weight:400}.check input{width:18px;margin-top:5px;flex:none}.hp{position:absolute;left:-9999px}.notice{padding:12px 20px;background:#fff1cb;border-radius:8px;font-size:13px}footer{border-top:1px solid #d8ded9;display:flex;justify-content:space-between;font-size:12px;gap:20px;flex-wrap:wrap}.contact a{overflow-wrap:anywhere}@media(max-width:750px){header,main,footer{padding:22px}.hero{grid-template-columns:1fr;gap:32px;padding:35px 0}.hero h1{font-size:48px}.visual{min-height:300px}.steps{grid-template-columns:1fr;gap:10px;padding:25px 0}.contact{grid-template-columns:1fr;padding:24px;gap:20px}header>.mini{display:none}}
  </style></head><body><header><a class="brand" href="#"><span class="mark">${e(Array.from(site.brandName)[0])}</span>${e(site.brandName)}</a><span class="mini">PROPERTY · PEOPLE · POSSIBILITIES</span></header><main>${preview?'<p class="notice">Private website preview. The form is disabled. Publish only after reviewing your copy and privacy notice.</p>':''}
  <section class="hero"><div><p class="mini">${e(site.locations||'YOUR NEXT PROPERTY CONVERSATION')}</p><h1>${e(site.headline)}</h1><p class="intro">${e(site.introduction)}</p><div class="hero-actions"><a class="button" href="#enquire">Let’s talk about your plans <span aria-hidden="true">↗</span></a><a class="button outline" href="#approach">Our approach</a></div></div><div class="visual" aria-hidden="true"><span class="building"></span><span class="building two"></span><span class="building three"></span><div class="visual-caption"><span class="mini">IT STARTS WITH A CONVERSATION</span><strong>Your plans. Your next chapter.</strong></div></div></section>
  <section class="steps" id="approach">${[['01','Tell us what matters','Your goals, preferred locations and timing are the starting point.'],['02','Explore the possibilities','We discuss the details and questions that matter to your plans.'],['03','Agree the next step','A clear follow-up, with space for your own research and due diligence.']].map(([n,t,b])=>`<article><span class="step-num">${n} /</span><h3>${t}</h3><p>${b}</p></article>`).join('')}</section>
  <section class="contact" id="enquire"><div><p class="mini">LET’S START HERE</p><h2>What do you have in mind?</h2><p>Share a little about your plans and the best way to reach you.</p><a href="mailto:${e(site.contactEmail)}">${e(site.contactEmail)}</a></div><div>${received?'<h2 role="status">Thank you for getting in touch.</h2><p>Your enquiry has been received.</p>':`<form method="post" action="${INVESTOR_SITES_ROUTE}/${e(site.slug)}"><input type="hidden" name="token" value="${e(token)}"><label class="hp" aria-hidden="true">Leave empty<input name="website" tabindex="-1" autocomplete="off"></label><label>Your name<input name="name" autocomplete="name" maxlength="200" required${preview?' disabled':''}></label><label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required${preview?' disabled':''}></label><label>Tell us about your plans<textarea name="message" maxlength="4000" rows="4" required${preview?' disabled':''}></textarea></label><label class="check"><input type="checkbox" name="contactRequest" value="yes" required${preview?' disabled':''}><span>Please contact me about this enquiry. I have read the <a href="${e(site.privacyUrl||'#')}" rel="noopener noreferrer">privacy notice</a>.</span></label><button class="button"${preview?' disabled':''}>Send enquiry</button></form>`}</div></section></main><footer><span>© ${new Date().getUTCFullYear()} ${e(site.brandName)}</span><a href="${e(site.privacyUrl||'#')}">Privacy notice</a></footer></body></html>`;
}
export function investorLeadMagnetPage(site: PublicInvestorSite, token: string, offer: string, received = false): string {
  const color = /^#[a-f0-9]{6}$/i.test(site.accentColor) ? site.accentColor : '#142019';
  const action = `${INVESTOR_SITES_ROUTE}/${encodeURIComponent(site.slug)}/embed?offer=${encodeURIComponent(offer)}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow"><title>${e(offer)} · ${e(site.brandName)}</title><style>
  *{box-sizing:border-box}body{margin:0;background:#fff;color:#142019;font:16px/1.5 system-ui,sans-serif}.wrap{max-width:520px;margin:auto;padding:25px;border:1px solid #d9e0d8;border-radius:16px}h1{font-size:26px;line-height:1.2;margin:4px 0 10px}p{color:#526154;margin:0 0 19px}label{display:block;font-weight:650;margin:14px 0 5px}input:not([type=checkbox]){display:block;width:100%;padding:12px;border:1px solid #bac5b8;border-radius:8px;font:inherit}.check{display:flex;align-items:flex-start;gap:9px;font-weight:400}.check input{margin-top:6px}.hp{position:absolute;left:-9999px}button{width:100%;margin-top:15px;padding:13px;border:0;border-radius:9px;background:${color};color:#fff;font:700 16px system-ui;cursor:pointer}a{color:inherit;text-decoration:underline}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid #e8a33d;outline-offset:2px}
  </style></head><body><main class="wrap"><p>${e(site.brandName)}</p>${received ? `<h1 role="status">Request received.</h1><p>${e(site.brandName)} will follow up with you about ${e(offer)}.</p>` : `<h1>${e(offer)}</h1><p>Leave your details and ${e(site.brandName)} will follow up about this resource.</p><form method="post" action="${e(action)}"><input type="hidden" name="token" value="${e(token)}"><label class="hp" aria-hidden="true">Leave empty<input name="website" tabindex="-1" autocomplete="off"></label><label for="lead-name">Your name</label><input id="lead-name" name="name" autocomplete="name" maxlength="200" required><label for="lead-email">Email address</label><input id="lead-email" name="email" type="email" autocomplete="email" maxlength="254" required><label class="check"><input type="checkbox" name="contactRequest" value="yes" required><span>Please contact me about this request. I have read the <a href="${e(site.privacyUrl)}" target="_blank" rel="noopener noreferrer">privacy notice</a>.</span></label><button type="submit">Request this resource</button></form>`}</main></body></html>`;
}

function dealFilterPage(site: PublicInvestorSite, token: string, offer: string, step: 'signup' | 'criteria' | 'done', error = '', attempt?: URLSearchParams): string {
  const action = `${INVESTOR_SITES_ROUTE}/${encodeURIComponent(site.slug)}/embed?offer=${encodeURIComponent(offer)}&flow=deal-filter`;
  const guide = `<a class="fit-guide" href="${e(`${action}&guide=1`)}" target="_blank" rel="noopener noreferrer">Open the printable ${e(offer)} ↗</a>`;
  const hidden = `<input type="hidden" name="token" value="${e(token)}"><label class="hp" aria-hidden="true">Leave empty<input name="website" tabindex="-1" autocomplete="off"></label>`;
  const brand = e(site.brandName);
  const privacy = `<a href="${e(site.privacyUrl)}" target="_blank" rel="noopener noreferrer">privacy notice</a>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${e(offer)} · ${brand}</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f5f1e8;color:#1c303c;font:16px/1.5 system-ui,sans-serif}.fit{width:min(calc(100% - 24px),570px);margin:16px auto;padding:clamp(18px,4vw,30px);background:#fff;border-top:7px solid #a55636;border-radius:12px}.brand{color:#7d412c;font-weight:750}h1{font:700 clamp(29px,6vw,44px)/1.05 Georgia,serif;margin:.35em 0}h2{font:700 25px/1.2 Georgia,serif}.iv-field{display:grid;gap:4px;font-weight:650;margin:12px 0}.iv-field :is(input,textarea,select){width:100%;min-width:0;border:1px solid #adb7b4;border-radius:7px;background:#fff;color:#1c303c;padding:10px;font:inherit;font-weight:400}.check{display:flex;align-items:flex-start;gap:8px;margin:14px 0}.check input{width:16px;height:16px;flex:none;margin:4px 0}.hp{position:absolute;left:-9999px}button,.fit-guide{display:inline-block;border:0;border-radius:8px;background:#203946;color:#fff;padding:10px 14px;font:700 1rem system-ui;text-align:center;text-decoration:none;min-height:44px;cursor:pointer}.fit-guide{background:#f2e3d8;color:#703c29}.error{padding:8px 12px;background:#fce8df;border-radius:8px;color:#833217}.fit hr{border:0;border-top:1px solid #e9e4db;margin:22px 0}.fit :focus-visible{outline:3px solid #a55636;outline-offset:2px}${INVESTOR_CRITERIA_STYLE}
    </style><main class="fit"><div class="brand">${brand}</div>${error ? `<p class="error" role="alert">${e(error)}</p>` : ''}${step === 'signup'
      ? `<h1>Get the ${e(offer)}</h1><p>Use the checklist, worked example and viewing worksheet to decide whether a property is worth a closer look.</p><form method="post" action="${e(action)}">${hidden}<label class="iv-field">Name<input name="name" autocomplete="name" maxlength="200" required></label><label class="iv-field">Email<input name="email" type="email" autocomplete="email" maxlength="254" required></label><label class="check"><input type="checkbox" name="contactRequest" value="yes" required><span>${brand} can contact me about this guide. I’ve read the ${privacy}.</span></label><button type="submit">Get the guide</button></form>`
      : step === 'done' ? `<h1>Thanks. We’ve got your criteria.</h1><p>${brand} can use your brief to look for suitable opportunities.</p>${guide}`
      : `<h1>Your guide is ready</h1>${guide}<hr><h2>Want matching deals?</h2><p>Tell us what fits and we’ll use your criteria when reviewing opportunities.</p><form method="post" action="${e(action)}">${hidden}<input type="hidden" name="step" value="criteria">${investorCriteriaFields(undefined, attempt)}<label class="check"><input type="checkbox" name="dealUpdates" value="yes" required${attempt?.get('dealUpdates') === 'yes' ? ' checked' : ''}><span>Send me matching deals from ${brand}. I’ve read the ${privacy}.</span></label><button type="submit">Save my criteria</button></form>`}</main></html>`;
}

export async function handleInvestorPublicSite(req:IncomingMessage,res:ServerResponse,service:InvestorService,secret:string):Promise<void> {
  const url=new URL(req.url??'/','http://localhost'),path=url.pathname,embedded=path.endsWith('/embed');
  const slug=path.slice(INVESTOR_SITES_ROUTE.length+1,embedded? -'/embed'.length : undefined);
  const offer=(url.searchParams.get('offer')??'Your property guide').trim();
  const dealFilter = embedded && url.searchParams.get('flow') === 'deal-filter';
  const respond=(status:number,body:string)=>{res.writeHead(status,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','content-security-policy':`default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'${embedded?'':"; frame-ancestors 'none'"}`});res.end(body);};
  if(!/^[a-z0-9][a-z0-9-]{2,59}$/.test(slug)){respond(404,'Website unavailable.');return;}
  if(embedded&&(offer.length<2||offer.length>100||/[\u0000-\u001f\u007f]/.test(offer))){respond(400,'Use a shorter resource name.');return;}
  try {
    const site=await service.publicSite(slug);if(!site){respond(404,'Website unavailable.');return;}
    if(embedded&&!site.privacyUrl){respond(404,'Website unavailable.');return;}
    if (dealFilter && req.method === 'GET') {
      respond(200, url.searchParams.get('guide') === '1' ? investorDealFilterGuide(site.brandName, offer) : dealFilterPage(site, siteFormToken(secret, slug), offer, 'signup'));
      return;
    }
    if(req.method==='GET'){respond(200,embedded?investorLeadMagnetPage(site,siteFormToken(secret,slug),offer):investorSitePage(site,siteFormToken(secret,slug)));return;}
    if(req.method!=='POST'){respond(405,'Method unavailable.');return;}
    if(!String(req.headers['content-type']??'').startsWith('application/x-www-form-urlencoded')){respond(415,'Use the enquiry form.');return;}
    const chunks:Buffer[]=[];let size=0;for await(const part of req){size+=part.length;if(size>20_000){respond(413,'Enquiry is too long.');return;}chunks.push(Buffer.from(part));}
    const fields=new URLSearchParams(Buffer.concat(chunks).toString('utf8')),token=fields.get('token')??'';
    if(fields.get('website')||!validSiteFormToken(secret,slug,token)){respond(400,'Please refresh the page and use the enquiry form.');return;}
    if (dealFilter && fields.get('step') === 'criteria') {
      let criteria;
      try {
        if (fields.get('dealUpdates') !== 'yes') throw new Error('Confirm you’d like to receive matching deals.');
        criteria = parseInvestorCriteria(name => fields.get(name) ?? '');
      } catch (error) {
        respond(400, dealFilterPage(site, token, offer, 'criteria', error instanceof Error ? error.message : 'Check your criteria.', fields));
        return;
      }
      await service.captureInvestorFit(slug, token, offer, undefined, criteria);
      respond(200, dealFilterPage(site, '', offer, 'done'));
      return;
    }
    if(fields.get('contactRequest')!=='yes'){respond(400,'Please confirm your contact request.');return;}
    if (dealFilter) {
      const name = (fields.get('name') ?? '').trim(), email = (fields.get('email') ?? '').trim();
      if (!name || name.length > 200 || email.length > 254 || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email)) {
        respond(400, dealFilterPage(site, token, offer, 'signup', 'Enter your name and a valid email address.'));
        return;
      }
      await service.captureInvestorFit(slug, token, offer, { name, email });
      respond(200, dealFilterPage(site, token, offer, 'criteria'));
      return;
    }
    await service.captureSiteEnquiry(slug,token,fields.get('name')??'',fields.get('email')??'',embedded?`Requested lead magnet: ${offer}`:fields.get('message')??'');
    respond(200,embedded?investorLeadMagnetPage(site,'',offer,true):investorSitePage(site,'',false,true));
  }catch{respond(503,'Your enquiry could not be confirmed. Please try again later.');}
}
