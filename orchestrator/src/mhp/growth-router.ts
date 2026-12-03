import { bookInterestRegistrants } from './book-interest.js';
import { isBookSignup, type MhpBookLeadService } from './book-leads-service.js';
import type { MhpApplicationLeadService } from './application-leads-service.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PostgresPortalDeps } from '../portal/router.js';
import { portalCsrfToken, verifyPortalCsrf } from '../portal/session.js';
import { parseCookies } from '../server/admin/session.js';
import { principalAbuseAdmission, sourceAbuseAdmission, type PortalAbuseRouteClass } from '../portal/abuse.js';
import { MHP_AUTH_ORIGIN, MHP_SESSION_COOKIE } from './auth-service.js';
import { MHP_SITE_ORIGIN, MhpGrowthError, parseMhpApplication, parseMhpEvent, parseMhpSignup, parseMhpStory, verifyMhpUnsubscribeToken, type PgMhpGrowthService } from './growth-service.js';
import { MhpLearningError, parseMhpCourseBundle, type PgMhpLearningService } from './learning-service.js';
import { hqKitsPage, kitsPage, learnHomePage, learnLessonPage, learnModulePage } from './learning-view.js';
import { MhpKitError, readZip, type PgMhpKitService } from './kit-service.js';
import { MHP_KITS, mhpKit, mhpKitModule, type MhpKit } from './kits.js';
import { hqApplicationsPage, hqCoursePage, hqGrowthPage, hqRegistrantsPage, registrantsCsv, publicMessagePage, unsubscribeConfirmPage } from './growth-view.js';
import { MhpCommerceError, type MhpPrivateOfferLink, type PgMhpCommerceService } from './commerce-service.js';
import { MHP_EVENT_PHONE_ROUTE, MHP_EVENT_PHONE_HINT_COOKIE, mhpEventPhoneCapabilityCookie, mhpEventPhoneHintCookie,
  sealMhpEventPhoneHint, type PgMhpEventPhonePublic } from './event-phone-service.js';

export interface MhpGrowthRouterDependencies {
  portal: PostgresPortalDeps;
  growth: Pick<PgMhpGrowthService, 'capture' | 'story' | 'unsubscribe' | 'summary'> & Partial<Pick<PgMhpGrowthService, 'apply' | 'event' | 'listApplications' | 'listRegistrants' | 'keepBookPhone'>>;
  learning: Pick<PgMhpLearningService, 'outline' | 'content' | 'saveProgress' | 'importCourse' | 'mergeWithLive'>;
  unsubscribeSecret: string;
  marketingMode: string;
  phoneSignup?: Pick<PgMhpEventPhonePublic, 'fromSignup'>;
  /** Module kits (0149): the member's kits and downloads, and the owner's file upload. */
  kits?: Pick<PgMhpKitService, 'myKits' | 'file' | 'importZip'>;
  /** Single-use applicant payment links (MHP Stripe account). */
  offers?: Pick<PgMhpCommerceService, 'billingEnabled' | 'privateOffers' | 'createPrivateOffer' | 'withdrawPrivateOffer'>;
  /** Book sign-ups into Leads: started after the sign-up is committed (never awaited), and the owner's catch-up and status. */
  bookLeads?: Pick<MhpBookLeadService, 'afterCapture' | 'statuses' | 'catchUp'>;
  /** Applications into Leads: started after the application is saved (never awaited), and the owner's catch-up and status. */
  applicationLeads?: Pick<MhpApplicationLeadService, 'afterApply' | 'statuses' | 'catchUp'>;
}

const SITE_ORIGINS = new Set([MHP_SITE_ORIGIN, 'https://www.martinhowardproperty.co.uk']);
const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
class HttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }

function send(res: ServerResponse, status: number, content: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(content)),
    'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'content-security-policy': CSP });
  res.end(content);
}
function redirect(res: ServerResponse, location: string, cookie?: string): void {
  res.writeHead(303, { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...(cookie ? { 'set-cookie': cookie } : {}) }); res.end();
}
async function readBody(req: IncomingMessage, maximum: number): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > maximum) throw new HttpError(413, 'This form is too large.');
  const parts: Buffer[] = []; let size = 0;
  for await (const raw of req) {
    const part = Buffer.isBuffer(raw) ? raw : Buffer.from(raw); size += part.length;
    if (size > maximum) throw new HttpError(413, 'This form is too large.');
    parts.push(part);
  }
  return Buffer.concat(parts, size);
}
async function urlencoded(req: IncomingMessage, maximum: number): Promise<URLSearchParams> {
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(String(req.headers['content-type'] ?? ''))) throw new HttpError(415, 'Use the form on the website.');
  const fields = new URLSearchParams((await readBody(req, maximum)).toString('utf8'));
  if ([...fields.keys()].some(key => fields.getAll(key).length !== 1)) throw new HttpError(400, 'Check the details in the form and try again.');
  return fields;
}

/** Minimal multipart reader for the owner's single-file course upload. */
export function parseMultipart(body: Buffer, contentType: string): Map<string, Buffer> {
  const boundary = /boundary=(?:"([^"]{1,70})"|([^;\s]{1,70}))/i.exec(contentType);
  if (!boundary) throw new HttpError(400, 'Upload the course bundle file.');
  const marker = Buffer.from(`--${boundary[1] ?? boundary[2]}`);
  const parts = new Map<string, Buffer>();
  let start = body.indexOf(marker);
  while (start !== -1) {
    const next = body.indexOf(marker, start + marker.length);
    if (next === -1) break;
    const chunk = body.subarray(start + marker.length + 2, next - 2);
    const split = chunk.indexOf('\r\n\r\n');
    if (split !== -1) {
      const headers = chunk.subarray(0, split).toString('utf8');
      const name = /content-disposition:[^\r\n]*\bname="([^"]{1,40})"/i.exec(headers)?.[1];
      if (name) {
        if (parts.has(name)) throw new HttpError(400, 'Upload one course bundle file.');
        parts.set(name, chunk.subarray(split + 4));
      }
    }
    start = next;
  }
  return parts;
}

/**
 * The uploaded course file: a bundle .json, or a .zip holding one or more .json files, each a bundle
 * ({"modules": [...]}) or a single module ({"number": .., "lessons": [...]}). The modules are combined into one bundle.
 */
function courseBundleText(file: Buffer): string {
  if (file.length < 4 || file.readUInt32LE(0) !== 0x04034b50) return file.toString('utf8');
  const modules: unknown[] = [];
  for (const entry of readZip(file)) {
    if (entry.directory || !/\.json$/i.test(entry.name) || entry.name.split('/').some(part => part.startsWith('.') || part === '__MACOSX')) continue;
    let data: unknown;
    try { data = JSON.parse(entry.data().toString('utf8')); } catch { throw new HttpError(400, `${entry.name.slice(0, 80)} in the zip is not valid JSON.`); }
    if (data && typeof data === 'object' && Array.isArray((data as { modules?: unknown }).modules)) modules.push(...(data as { modules: unknown[] }).modules);
    else if (data && typeof data === 'object' && 'number' in data && 'lessons' in data) modules.push(data);
    else throw new HttpError(400, `${entry.name.slice(0, 80)} in the zip is not a course bundle or module.`);
  }
  if (!modules.length) throw new HttpError(400, 'That zip has no course modules in it.');
  return JSON.stringify({ modules });
}

const LEARN = /^\/app\/learn(?:\/([0-9]{2})(?:\/([0-9]{2}))?)?$/;
const KIT_FILE = /^\/app\/kits\/([a-z0-9-]{1,80})\/([a-z0-9][a-z0-9.-]{0,150}\.(?:pdf|xlsx|docx))$/;
const known = (path: string): boolean => path === '/api/mhp/subscribe' || path === '/api/mhp/story' || path === '/api/mhp/apply' || path === '/email/unsubscribe'
  || path === '/hq/growth' || path === '/hq/course' || path === '/hq/applications' || path === '/hq/applications/offer' || path === '/hq/applications/withdraw'
  || path === '/hq/registrants' || path === '/app/kits' || path === '/hq/kits' || KIT_FILE.test(path) || LEARN.test(path);

/**
 * Cookieless page-event beacon from the site (navigator.sendBeacon). Always 204,
 * whether counted or ignored, so it reveals nothing and never retries.
 * "Page opened" is a page load, not proof anyone watched.
 */
async function handleMhpEvent(req: IncomingMessage, res: ServerResponse, deps: MhpGrowthRouterDependencies): Promise<void> {
  const { portal } = deps;
  const leases: Buffer[] = [];
  try {
    const context = portal.requestContext?.(req);
    const contentType = String(req.headers['content-type'] ?? '');
    if (req.method !== 'POST' || !SITE_ORIGINS.has(String(req.headers.origin ?? '')) || !context || !portal.abuse
      || !/^(?:text\/plain|application\/x-www-form-urlencoded)(?:;|$)/i.test(contentType)) return;
    const admission = sourceAbuseAdmission(context, 'read.page', portal.now?.() ?? Date.now());
    if (!admission) return;
    const decision = await portal.abuse.admit(admission);
    if (decision.leaseHash) leases.push(decision.leaseHash);
    if (!decision.allowed) return;
    const event = parseMhpEvent((await readBody(req, 512)).toString('utf8'));
    if (event && deps.growth.event) await deps.growth.event(event.name, event.path);
  } catch { /* Ignored events are still answered with 204. */ }
  finally {
    await Promise.allSettled(leases.map(lease => portal.abuse!.complete(lease, 'success')));
    if (!res.headersSent) {
      res.writeHead(204, { 'access-control-allow-origin': MHP_SITE_ORIGIN, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', vary: 'Origin' });
      res.end();
    }
  }
}

/** Called only after the MHP mount's exact-host guard. */
export async function handleMhpGrowth(req: IncomingMessage, res: ServerResponse, url: URL, deps: MhpGrowthRouterDependencies): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path === '/api/mhp/event') { await handleMhpEvent(req, res, deps); return true; }
  if (!known(path)) return false;
  const { portal } = deps;
  const leases: Buffer[] = [];
  let outcome: 'success' | 'service_error' = 'success';
  const isPublic = path.startsWith('/api/') || path === '/email/unsubscribe';
  try {
    const method = req.method ?? 'GET';
    if (!['GET', 'POST'].includes(method)) throw new HttpError(405, 'This page does not accept that request.');
    const context = portal.requestContext?.(req);
    if (!context || !portal.abuse || !portal.abuseHashSecret) throw new HttpError(503, 'This page is temporarily unavailable.');
    const now = portal.now?.() ?? Date.now();
    const routeClass: PortalAbuseRouteClass = isPublic && method === 'POST' && path !== '/email/unsubscribe' ? 'auth.setup' : method === 'GET' ? 'read.page' : 'command';
    const reserve = async (admission: ReturnType<typeof sourceAbuseAdmission>): Promise<void> => {
      if (!admission) throw new HttpError(503, 'This page is temporarily unavailable.');
      const decision = await portal.abuse!.admit(admission);
      if (!decision.allowed) throw new HttpError(429, 'Too many requests. Please wait a few minutes and try again.');
      if (decision.leaseHash) leases.push(decision.leaseHash);
    };
    await reserve(sourceAbuseAdmission(context, routeClass, now));

    if (path === '/api/mhp/subscribe' || path === '/api/mhp/story' || path === '/api/mhp/apply') {
      if (method !== 'POST') { redirect(res, `${MHP_SITE_ORIGIN}/`); return true; }
      if (!SITE_ORIGINS.has(String(req.headers.origin ?? ''))) throw new HttpError(403, 'Please use the form on martinhowardproperty.co.uk.');
      const fields = await urlencoded(req, path === '/api/mhp/story' ? 32_768 : path === '/api/mhp/apply' ? 16_384 : 8_192);
      const source = context.sourceHash ? Buffer.from(context.sourceHash) : null;
      if (path === '/api/mhp/apply') {
        const application = parseMhpApplication(fields);
        if (application !== 'honeypot') {
          if (!deps.growth.apply) throw new HttpError(503, 'Applications are temporarily unavailable.');
          const saved = await deps.growth.apply(application, source);
          // The application is saved. Copying it into Leads is started here and never awaited: it cannot change this
          // response or its timing, and a failure is recovered from the saved application (HQ › Applications).
          try { deps.applicationLeads?.afterApply(application, saved, now); } catch { /* Logged and retried inside; the applicant is unaffected. */ }
        }
        redirect(res, `${MHP_SITE_ORIGIN}/webinar/application-received/`); return true;
      }
      if (path === '/api/mhp/story') {
        await deps.growth.story(parseMhpStory(fields), source);
        redirect(res, `${MHP_SITE_ORIGIN}/thanks/?for=story`); return true;
      }
      const signup = parseMhpSignup(fields);
      if (signup !== 'honeypot') {
        const captured = await deps.growth.capture(signup, source, now);
        // 0159: a book sign-up's mobile is kept on that sign-up row (one statement, awaited). Before 0159 the function is
        // missing and this is skipped; any failure is logged without the number and never changes the answer.
        let mobileKept = false;
        if (signup.phone && deps.growth.keepBookPhone && isBookSignup(signup)) {
          try { mobileKept = (await deps.growth.keepBookPhone(captured, signup.phone)) === 'kept'; }
          catch (error) {
            const code = (error as { code?: unknown })?.code;
            console.warn(`mhp book leads: mobile not kept${typeof code === 'string' ? ` (${code.slice(0, 20)})` : ''}`);
          }
        }
        // The sign-up is committed. Copying a book sign-up into Leads is started here and never awaited: it cannot
        // change this response, its timing or the evidence just saved (afterCapture ignores every other sign-up).
        try { deps.bookLeads?.afterCapture(signup, captured, now, mobileKept); } catch { /* Logged and retried inside; the visitor is unaffected. */ }
        if (signup.kind === 'webinar' && deps.phoneSignup) {
          // This optional step must never undo or conceal an accepted registration.
          const handoff = await deps.phoneSignup.fromSignup(captured, source, now).catch(() => null);
          if (handoff) {
            const hint = sealMhpEventPhoneHint(portal.sessionSecret, handoff.capability, signup.phone ?? '', now, handoff.maxAge);
            const cookies = [mhpEventPhoneCapabilityCookie(handoff.capability, handoff.maxAge)];
            if (hint || parseCookies(req.headers.cookie)[MHP_EVENT_PHONE_HINT_COOKIE]) cookies.push(mhpEventPhoneHintCookie(hint, handoff.maxAge));
            res.writeHead(303, { location: `${MHP_AUTH_ORIGIN}${MHP_EVENT_PHONE_ROUTE}/choose`, 'cache-control': 'no-store',
              'referrer-policy': 'no-referrer', 'set-cookie': cookies.length === 1 ? cookies[0]! : cookies });
            res.end(); return true;
          }
        }
      }
      const kind = signup === 'honeypot' ? 'sheet' : signup.kind;
      redirect(res, `${MHP_SITE_ORIGIN}/thanks/?for=${kind}`,
        parseCookies(req.headers.cookie)[MHP_EVENT_PHONE_HINT_COOKIE] ? mhpEventPhoneHintCookie(null) : undefined); return true;
    }

    if (path === '/email/unsubscribe') {
      const prospectId = url.searchParams.get('p') ?? '', token = url.searchParams.get('t') ?? '';
      if (!verifyMhpUnsubscribeToken(deps.unsubscribeSecret, prospectId, token)) throw new HttpError(400, 'This unsubscribe link is not valid. Reply to any email and we will remove you by hand.');
      if (method === 'GET') { send(res, 200, unsubscribeConfirmPage(prospectId, token)); return true; }
      await readBody(req, 1_024); // One-click (RFC 8058) or the confirm button: the signed link is the authority.
      await deps.growth.unsubscribe(prospectId);
      send(res, 200, publicMessagePage("You're unsubscribed", "You won't get any more emails from Martin Howard Property. If you change your mind, sign up again on the website."));
      return true;
    }

    const token = parseCookies(req.headers.cookie)[MHP_SESSION_COOKIE] ?? '';
    const identity = token ? await portal.auth.resolve(token, now) : null;
    if (!identity) { redirect(res, '/portal/login'); return true; }
    await reserve(principalAbuseAdmission(context, routeClass === 'auth.setup' ? 'command' : routeClass, portal.abuseHashSecret, identity, now));
    const csrf = portalCsrfToken(portal.sessionSecret, token);
    const requireForm = (fields: URLSearchParams, allowed: readonly string[]): Record<string, string> => {
      if ([...fields.keys()].some(key => !allowed.includes(key)) || !verifyPortalCsrf(portal.sessionSecret, token, fields.get('csrf') ?? '')) {
        throw new HttpError(403, 'Refresh the page before continuing.');
      }
      return Object.fromEntries(fields);
    };
    if (method === 'POST' && req.headers.origin !== MHP_AUTH_ORIGIN) throw new HttpError(403, 'Refresh the page before continuing.');

    if (path === '/hq/growth') {
      if (method !== 'GET') throw new HttpError(405, 'Use the controls in HQ.');
      send(res, 200, hqGrowthPage(await deps.growth.summary(token), deps.marketingMode)); return true;
    }
    if (path === '/hq/applications') {
      if (method !== 'GET') throw new HttpError(405, 'Use the controls in HQ.');
      if (!deps.growth.listApplications) throw new HttpError(503, 'Applications are temporarily unavailable.');
      // Owner proof comes first: listApplications refuses anyone who is not an MHP owner.
      const applications = await deps.growth.listApplications(token);
      let offers: MhpPrivateOfferLink[] | null = null;
      if (deps.offers?.billingEnabled) offers = await deps.offers.privateOffers().catch(() => null);
      // The recovery path: anything saved since the start but not in Leads yet is brought in now (bounded), then shown.
      const leads = deps.applicationLeads
        ? await deps.applicationLeads.catchUp(identity, applications).catch(() => null).then(() => deps.applicationLeads!.statuses(identity, applications)).catch(() => null)
        : undefined;
      send(res, 200, hqApplicationsPage(applications, { csrf, billingEnabled: Boolean(deps.offers?.billingEnabled), offers,
        created: url.searchParams.get('offer') ?? '', withdrawn: url.searchParams.get('withdrawn') === '1', ...(leads !== undefined ? { leads } : {}) })); return true;
    }
    if (path === '/hq/applications/offer' || path === '/hq/applications/withdraw') {
      if (method !== 'POST') throw new HttpError(405, 'Use the controls in HQ.');
      if (!deps.growth.listApplications) throw new HttpError(503, 'Applications are temporarily unavailable.');
      if (!deps.offers?.billingEnabled) throw new HttpError(503, 'Payments are not connected yet.');
      const fields = requireForm(await urlencoded(req, 2_048), path === '/hq/applications/offer' ? ['csrf', 'commandId', 'applicationId', 'sku'] : ['csrf', 'linkId']);
      const applications = await deps.growth.listApplications(token);
      try {
        if (path === '/hq/applications/withdraw') {
          await deps.offers.withdrawPrivateOffer(fields.linkId ?? '');
          redirect(res, '/hq/applications?withdrawn=1'); return true;
        }
        const application = applications.find(a => a.id === fields.applicationId);
        if (!application) throw new HttpError(404, 'That application is not in HQ.');
        const offer = await deps.offers.createPrivateOffer({ sku: fields.sku ?? '', commandId: fields.commandId ?? '', applicationId: application.id,
          applicationReceivedAt: application.createdAt, email: application.email, name: application.name, createdBy: identity.userEmail });
        redirect(res, `/hq/applications?offer=${encodeURIComponent(offer.id)}#app-${application.id}`); return true;
      } catch (error) {
        if (error instanceof MhpCommerceError) throw new HttpError(error.status, error.message);
        throw error;
      }
    }
    if (path === '/hq/registrants') {
      if (method !== 'GET') throw new HttpError(405, 'Use the controls in HQ.');
      if (!deps.growth.listRegistrants) throw new HttpError(503, 'Registrants are temporarily unavailable.');
      const bookOnly = url.searchParams.get('audience') === 'book';
      const allRegistrants = await deps.growth.listRegistrants(token);
      const registrants = bookOnly ? bookInterestRegistrants(allRegistrants) : allRegistrants;
      if (url.searchParams.get('format') === 'csv') {
        // The book CSV adds "Texts/WhatsApp offers" (from Leads; read only, no catch-up started by a download).
        const csvLeads = bookOnly && deps.bookLeads ? await deps.bookLeads.statuses(identity, registrants).catch(() => undefined) : undefined;
        const csv = registrantsCsv(registrants, csvLeads);
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${bookOnly ? 'mhp-before-you-buy-interest' : 'mhp-registrants'}.csv"`,
          'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(csv)), 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff' });
        res.end(csv); return true;
      }
      // Book interest: bring anyone missing into Leads first (bounded), then show who is in Leads now.
      const leads = bookOnly && deps.bookLeads
        ? await deps.bookLeads.catchUp(identity, registrants).catch(() => null).then(() => deps.bookLeads!.statuses(identity, registrants)).catch(() => null)
        : undefined;
      send(res, 200, hqRegistrantsPage(registrants, bookOnly, leads ?? (bookOnly && deps.bookLeads ? { available: false, byProspect: new Map(), inLeads: 0, total: registrants.length } : undefined))); return true;
    }
    if (path === '/hq/course') {
      if (method === 'GET') {
        const loaded = url.searchParams.get('modules') && url.searchParams.get('lessons')
          ? { modules: Number(url.searchParams.get('modules')), lessons: Number(url.searchParams.get('lessons')) } : undefined;
        send(res, 200, hqCoursePage({ csrf, course: (await deps.growth.summary(token)).course, loaded })); return true;
      }
      const contentType = String(req.headers['content-type'] ?? '');
      if (!/^multipart\/form-data(?:;|$)/i.test(contentType)) throw new HttpError(415, 'Upload the course bundle file.');
      const parts = parseMultipart(await readBody(req, 16 * 1024 * 1024), contentType);
      if ([...parts.keys()].some(key => key !== 'csrf' && key !== 'bundle' && key !== 'mode')
          || !verifyPortalCsrf(portal.sessionSecret, token, parts.get('csrf')?.toString('utf8') ?? '')) throw new HttpError(403, 'Refresh HQ before continuing.');
      const bundle = parts.get('bundle');
      if (!bundle?.length) throw new HttpError(400, 'Choose the course bundle file.');
      const mode = parts.get('mode')?.toString('utf8') ?? 'replace';
      if (mode !== 'merge' && mode !== 'replace') throw new HttpError(400, 'Choose how to load the file.');
      const parsed = parseMhpCourseBundle(courseBundleText(bundle));
      const counts = await deps.learning.importCourse(token, mode === 'merge' ? await deps.learning.mergeWithLive(token, parsed) : parsed);
      redirect(res, `/hq/course?modules=${counts.modules}&lessons=${counts.lessons}`); return true;
    }

    if (path === '/app/kits' || path === '/hq/kits' || KIT_FILE.test(path)) {
      if (!deps.kits) throw new HttpError(503, 'Your kits are opening shortly. Please try again soon.');
      const file = KIT_FILE.exec(path);
      if (file) {
        if (method !== 'GET') throw new HttpError(405, 'Use the download link.');
        const found = await deps.kits.file(token, file[1]!, file[2]!);
        if (!found) throw new HttpError(404, 'That file is not in this kit.');
        res.writeHead(200, { 'content-type': found.contentType, 'content-length': String(found.bytes.length),
          'content-disposition': `attachment; filename="${file[2]}"`, 'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin' });
        res.end(found.bytes); return true;
      }
      const mine = await deps.kits.myKits(token);
      if (path === '/hq/kits') {
        if (!mine.isAdmin) throw new HttpError(403, 'Owner access is required.');
        if (method === 'POST') {
          const contentType = String(req.headers['content-type'] ?? '');
          if (!/^multipart\/form-data(?:;|$)/i.test(contentType)) throw new HttpError(415, 'Upload the kit zip file.');
          const parts = parseMultipart(await readBody(req, 24 * 1024 * 1024), contentType);
          if ([...parts.keys()].some(key => key !== 'csrf' && key !== 'zip')
              || !verifyPortalCsrf(portal.sessionSecret, token, parts.get('csrf')?.toString('utf8') ?? '')) throw new HttpError(403, 'Refresh HQ before continuing.');
          const zip = parts.get('zip');
          if (!zip?.length) throw new HttpError(400, 'Choose the kit zip file.');
          const loaded = await deps.kits.importZip(token, zip);
          redirect(res, `/hq/kits?kits=${loaded.kits}&files=${loaded.files}&skipped=${loaded.skipped.length}`); return true;
        }
        const counted = new Map<string, number>();
        for (const f of mine.files) counted.set(f.kit, (counted.get(f.kit) ?? 0) + 1);
        const loaded = url.searchParams.get('files') ? { kits: Number(url.searchParams.get('kits')), files: Number(url.searchParams.get('files')), skipped: Number(url.searchParams.get('skipped') ?? 0) } : undefined;
        send(res, 200, hqKitsPage({ csrf, kits: MHP_KITS.map(k => ({ kit: k.kit, name: k.name, files: counted.get(k.kit) ?? 0 })), loaded })); return true;
      }
      if (method !== 'GET') throw new HttpError(405, 'This page does not accept that request.');
      const outline = await deps.learning.outline(token).catch(() => null);
      const owned = mine.kits.map(k => mhpKit(k.kit)).filter((k): k is MhpKit => Boolean(k));
      send(res, 200, kitsPage({ csrf, owner: mine.isAdmin, bought: url.searchParams.get('bought') === '1', credit: mine.credit, kits: owned.map(k => ({
        kit: k.kit, name: k.name, module: mhpKitModule(k), moduleTitle: outline?.modules.find(m => m.number === mhpKitModule(k))?.title ?? null,
        files: mine.files.filter(f => f.kit === k.kit).map(f => ({ name: f.name, size: f.size })) })) }));
      return true;
    }

    const match = LEARN.exec(path)!;
    const [, moduleNumber, lessonNumber] = match;
    if (method === 'POST') {
      if (!moduleNumber || !lessonNumber) throw new HttpError(405, 'Use the controls in the training centre.');
      const fields = requireForm(await urlencoded(req, 32_768), ['csrf', 'taskDone', 'complete', 'notes']);
      await deps.learning.saveProgress(token, `${moduleNumber}/${lessonNumber}`, fields);
      redirect(res, `/app/learn/${moduleNumber}/${lessonNumber}?saved=1`); return true;
    }
    const outline = await deps.learning.outline(token);
    if (!moduleNumber) { send(res, 200, learnHomePage(outline, csrf)); return true; }
    const module = outline.modules.find(m => m.number === moduleNumber);
    if (!module) throw new HttpError(404, 'That module is not in the training centre.');
    if (!lessonNumber) {
      // A held kit for this module puts its downloads at the top of the page.
      const mine = deps.kits ? await deps.kits.myKits(token).catch(() => null) : null;
      const kit = MHP_KITS.find(k => mhpKitModule(k) === moduleNumber && mine?.kits.some(owned => owned.kit === k.kit));
      const downloads = kit && mine ? { kit: kit.kit, name: kit.name, files: mine.files.filter(f => f.kit === kit.kit).map(f => ({ name: f.name, size: f.size })) } : undefined;
      send(res, 200, learnModulePage(outline, module, module.open ? await deps.learning.content(token, moduleNumber) : null, csrf, downloads)); return true;
    }
    const lesson = module.lessons.find(l => l.key === `${moduleNumber}/${lessonNumber}`);
    if (!lesson) throw new HttpError(404, 'That lesson is not in the training centre.');
    if (!module.open) { redirect(res, `/app/learn/${moduleNumber}`); return true; }
    const content = await deps.learning.content(token, lesson.key);
    if (!content?.body) throw new HttpError(404, 'That lesson is not in the training centre.');
    send(res, 200, learnLessonPage({ outline, module, lesson, body: content.body, csrf, saved: url.searchParams.get('saved') === '1' }));
    return true;
  } catch (error) {
    outcome = 'service_error';
    const known = error instanceof HttpError || error instanceof MhpGrowthError || error instanceof MhpLearningError || error instanceof MhpKitError;
    const status = known ? (error as HttpError).status : 503;
    const message = known ? (error as HttpError).message : 'This page is temporarily unavailable. Please try again shortly.';
    const title = status === 429 ? 'Slow down a moment' : status >= 500 ? 'Something went wrong' : status === 403 && !isPublic ? 'Not available' : 'Please check the form';
    send(res, status, publicMessagePage(title, message, isPublic ? `${MHP_SITE_ORIGIN}/` : '/app/learn'));
    return true;
  } finally {
    await Promise.allSettled(leases.map(lease => portal.abuse!.complete(lease, outcome)));
  }
}
