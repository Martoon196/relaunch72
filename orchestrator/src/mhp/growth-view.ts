import { randomUUID } from 'node:crypto';
import { MHP_EVENT_NAMES, type MhpApplicationRecord, type MhpGrowthSummary, type MhpRegistrantRecord } from './growth-service.js';
import { MHP_PRIVATE_OFFERS, mhpPriceStatement, mhpPrivateOfferAllowed, mhpProduct } from './catalog.js';
import type { MhpPrivateOfferLink } from './commerce-service.js';
import { MHP_BOOK_SKIP_TEXT, type MhpBookLeadStatus, type MhpBookLeadStatuses } from './book-leads-service.js';
import { MHP_APPLICATION_SKIP_TEXT, type MhpApplicationLeadStatus, type MhpApplicationLeadStatuses } from './application-leads-service.js';

const e = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const STYLE = `:root{color-scheme:light;--ink:#142019;--muted:#58685e;--line:#d9e0d8;--gold:#e8a33d;--paper:#f5f5ef}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 system-ui,-apple-system,sans-serif}a{color:#1f6b45}header{background:var(--ink);color:#fff;padding:20px max(20px,calc((100vw - 1160px)/2));display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}header strong{font-size:18px}nav{display:flex;gap:20px;flex-wrap:wrap}nav a{color:#f1bc6b;text-decoration:none;font-weight:650}main{max-width:1160px;margin:auto;padding:44px 20px 80px}.eyebrow{font-size:12px;letter-spacing:.15em;text-transform:uppercase;font-weight:700;color:var(--muted)}h1{font-size:clamp(30px,4vw,44px);line-height:1.1;letter-spacing:-.03em;margin:8px 0 14px}.intro{color:var(--muted);max-width:680px}.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:14px;margin:26px 0}.stat{background:#fff;border:1px solid var(--line);border-radius:16px;padding:18px}.stat b{display:block;font-size:30px;letter-spacing:-.02em}.stat span{color:var(--muted);font-size:14px}table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:16px;overflow:hidden}th,td{text-align:left;padding:10px 14px;border-top:1px solid var(--line)}th{background:#f4f6f1}.panel{background:#fff;border:1px solid var(--line);border-radius:16px;padding:22px;margin:22px 0;max-width:720px}.notice{background:#eef7ef;border:1px solid #b9dcc0;border-radius:14px;padding:14px 18px;margin:18px 0}button{background:var(--gold);color:var(--ink);border:0;border-radius:10px;padding:12px 16px;font:inherit;font-weight:750;cursor:pointer}input[type=file]{margin:12px 0;display:block}.small{font-size:14px;color:var(--muted)}.funnel{display:flex;flex-wrap:wrap;gap:10px;align-items:stretch;margin:18px 0 26px}.funnel .stat{flex:1 1 170px}.funnel .rate{align-self:center;color:var(--muted);font-size:14px;font-weight:650}.scroll{overflow-x:auto}.scroll table{min-width:960px}td.long{white-space:pre-wrap;overflow-wrap:anywhere;min-width:220px}`;

function frame(title: string, body: string): string {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(title)} · Martin Howard Property</title><style>${STYLE}</style></head><body><header><strong>Martin Howard Property</strong><nav aria-label="Owner navigation"><a href="/hq">Access</a><a href="/hq/growth">Growth</a><a href="/hq/applications">Applications</a><a href="/hq/registrants">Registrants</a><a href="/hq/registrants?audience=book">Book interest</a><a href="/hq/course">Course</a><a href="/hq/verdicts">Verdicts</a><a href="/app/learn">Training centre</a></nav></header><main>${body}</main></body></html>`;
}

export function hqGrowthPage(summary: MhpGrowthSummary, marketingMode: string): string {
  const stat = (value: number | string, label: string): string => `<div class="stat"><b>${e(value)}</b><span>${e(label)}</span></div>`;
  const kinds = summary.byKind ?? {};
  const levels = summary.byLevel ?? {};
  const mode = marketingMode === 'live' ? 'Emails are sending to everyone who signs up.'
    : marketingMode === 'test' ? 'Test mode: only the test inboxes receive emails. Everyone else waits in the queue.'
      : 'Emails are switched off. Sign-ups are saved and their emails wait in the queue (reminders that miss their moment are dropped).';
  return frame('Growth', `<span class="eyebrow">Owner HQ · Growth</span><h1>Who's coming in.</h1><p class="intro">Counts only. Email addresses stay in the database and never appear on this page.</p><div class="notice"><strong>Email: ${e(marketingMode)}.</strong> ${e(mode)}</div><div class="stats">${stat(summary.prospects, 'people on the list')}${stat(summary.signupsToday, 'sign-ups today')}${stat(kinds.webinar ?? 0, 'webinar registrations')}${stat(kinds.sheet ?? 0, 'cheat sheet downloaders')}${stat(kinds.waitlist ?? 0, 'on waiting lists')}${stat(summary.unsubscribed, 'unsubscribed')}${stat(summary.sends.sent, 'emails sent')}${stat(summary.sends.pending, 'emails waiting')}${stat(summary.sends.failed, 'emails failed')}${stat(summary.storiesWaiting, `stories to review (${summary.stories} total)`)}${stat(summary.learners, 'members learning')}${stat(summary.lessonsCompleted, 'lessons completed')}</div>${funnel(summary)}<h2>By level</h2><p>${['L1', 'L2', 'L3', 'unknown'].map(level => `${level === 'unknown' ? 'No quiz' : level}: <strong>${e(levels[level] ?? 0)}</strong>`).join(' · ')}</p><h2>By sign-up</h2><table><thead><tr><th>Form</th><th>People</th></tr></thead><tbody>${summary.byLabel.map(row => `<tr><td>${e(row.label)}</td><td>${e(row.count)}</td></tr>`).join('') || '<tr><td colspan="2">No sign-ups yet.</td></tr>'}</tbody></table>`);
}

const EVENT_LABELS: Record<string, string> = {
  webinar_page_viewed: 'Webinar page viewed', live_page_opened: 'Live page opened', replay_page_opened: 'Replay page opened',
  diagnostic_started: 'First Door check started', diagnostic_completed: 'First Door check completed', offer_viewed: 'Mentoring offer viewed',
  application_started: 'Application started',
};

function funnel(summary: MhpGrowthSummary): string {
  const events = summary.events ?? {};
  const stages: { label: string; value: number | null }[] = [
    { label: 'webinar registrations', value: summary.byKind?.webinar ?? 0 },
    { label: 'live page opens', value: events.live_page_opened ?? 0 },
    { label: 'applications', value: summary.applications?.total ?? 0 },
    { label: 'calls and enrolments (recorded manually for now)', value: null },
  ];
  const parts: string[] = [];
  stages.forEach((stage, index) => {
    const previous = stages[index - 1];
    if (previous) {
      const rate = previous.value && stage.value !== null ? `${Math.round((stage.value / previous.value) * 100)}%` : '';
      parts.push(`<span class="rate" aria-hidden="true">${rate ? `&rarr; ${e(rate)}` : '&rarr;'}</span>`);
    }
    parts.push(`<div class="stat"><b>${stage.value === null ? '&ndash;' : e(stage.value)}</b><span>${e(stage.label)}</span></div>`);
  });
  const doors = Object.entries(summary.applicationsByDoor ?? {}).sort((a, b) => b[1] - a[1]);
  const rows = MHP_EVENT_NAMES.map(name => `<tr><td>${e(EVENT_LABELS[name] ?? name)}</td><td>${e(events[name] ?? 0)}</td></tr>`).join('');
  return `<h2>Webinar funnel</h2><p class="small">Counts only. Percentages compare each stage with the one before. A page opened is a page load, not proof that anyone watched.</p><div class="funnel">${parts.join('')}</div>`
    + `<p>Applications today: <strong>${e(summary.applications?.today ?? 0)}</strong>${doors.length ? ` · By door: ${doors.map(([door, n]) => `${e(door)} <strong>${e(n)}</strong>`).join(' · ')}` : ''} · <a href="/hq/applications">See applications</a></p>`
    + `<h2>Page events, last 30 days</h2><table><thead><tr><th>Event</th><th>Count</th></tr></thead><tbody>${rows}</tbody></table>`;
}

export interface HqApplicationOffersInput {
  csrf: string; billingEnabled: boolean; offers: readonly MhpPrivateOfferLink[] | null; created: string; withdrawn: boolean;
  /** Whether each application is in Leads (absent when the handoff is off; null when it could not be read). */
  leads?: MhpApplicationLeadStatuses | null;
}
const OFFER_EMAIL_BODY = (name: string, product: string, statement: string, url: string): string =>
  `Hi ${name},\n\nThanks for the call. As promised, here is your private link for ${product}:\n\n${url}\n\n${statement}\nThe link works once and is just for you. The full price and any instalment total are shown before you pay.\n\nOnce you have paid I will be in touch within one working day to book your first session.\n\nMartin`;

export function hqApplicationsPage(applications: readonly MhpApplicationRecord[], input?: HqApplicationOffersInput): string {
  const when = (value: string): string => new Date(value).toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' });
  const offers = input?.offers ?? [];
  const offerCell = (a: MhpApplicationRecord): string => {
    if (!input) return '';
    if (!input.billingEnabled) return '<td>Payments are not connected yet.</td>';
    const mine = offers.filter(o => o.applicationId === a.id);
    const links = mine.map(o => {
      const state = o.paid ? 'Paid' : o.active ? 'Not used yet' : 'Withdrawn';
      const mail = `mailto:${encodeURIComponent(a.email)}?subject=${encodeURIComponent(`Your ${o.name} link`)}&body=${encodeURIComponent(OFFER_EMAIL_BODY(a.name.split(' ')[0] || a.name, o.name, o.priceStatement, o.url))}`;
      return `<div class="panel" style="margin:8px 0;padding:12px${o.id === input.created ? ';border-color:#e8a33d' : ''}"><strong>${e(o.name)}</strong> · ${e(state)}<br><span class="small">${e(o.priceStatement)}</span>`
        + (o.active && !o.paid ? `<br><input readonly value="${e(o.url)}" aria-label="Payment link" style="width:100%;font:inherit;padding:6px;margin:6px 0"><a href="${e(mail)}">Email this link to ${e(a.email)}</a>`
          + `<form method="post" action="/hq/applications/withdraw" style="margin-top:6px"><input type="hidden" name="csrf" value="${e(input.csrf)}"><input type="hidden" name="linkId" value="${e(o.id)}"><button style="padding:6px 10px;background:#eee">Withdraw link</button></form>` : '')
        + '</div>';
    }).join('');
    const founding = mhpPrivateOfferAllowed('mhp_mentoring_early', a.createdAt);
    const options = MHP_PRIVATE_OFFERS.filter(sku => mhpPrivateOfferAllowed(sku, a.createdAt)).map(sku => {
      const product = mhpProduct(sku)!;
      return `<option value="${e(sku)}">${e(product.name)}: ${e(mhpPriceStatement(product))}</option>`;
    }).join('');
    return `<td style="min-width:300px">${links}<form method="post" action="/hq/applications/offer"><input type="hidden" name="csrf" value="${e(input.csrf)}"><input type="hidden" name="commandId" value="${e(randomUUID())}"><input type="hidden" name="applicationId" value="${e(a.id)}"><label class="small" for="offer-${e(a.id)}">Offer after an accepted call</label><select id="offer-${e(a.id)}" name="sku" style="width:100%;font:inherit;padding:6px;margin:4px 0">${options}</select><button>Create single-use link</button></form><p class="small">${founding ? 'Received before the founding deadline, so founding prices are available.' : 'Received after 7 November, 23:59 GMT: founding prices are not available.'}</p></td>`;
  };
  const leads = input?.leads;
  const leadHead = leads !== undefined ? '<th>In Leads</th>' : '';
  const leadCell = (a: MhpApplicationRecord): string => leads === undefined ? '' : `<td>${applicationLeadCell(leads?.available ? leads.byApplication.get(a.id) : undefined, leads)}</td>`;
  const rows = applications.map(a => `<tr id="app-${e(a.id)}"><td>${e(when(a.createdAt))}</td><td>${e(a.status)}</td>${leadCell(a)}<td>${e(a.name)}<br><a href="mailto:${e(a.email)}">${e(a.email)}</a>${a.phone ? `<br>${e(a.phone)} (unverified)` : ''}</td>${offerCell(a)}<td>${e(a.location)}</td><td>${e(a.door)}</td><td>${e(a.experience)}</td><td>${e(a.hours)}</td><td class="long">${e(a.objective)}</td><td>${e(a.obstacle)}</td><td>${e(a.support)}</td><td>${a.discuss ? 'Yes' : 'No'}</td><td>${a.marketingConsent ? 'Yes' : 'No'}</td><td>${e(a.source)}</td></tr>`).join('');
  const notice = input?.created ? '<div class="notice"><strong>Link created.</strong> It is shown against the applicant below. Use “Email this link” to send it from your own email.</div>'
    : input?.withdrawn ? '<div class="notice"><strong>Link withdrawn.</strong> It can no longer be used to pay.</div>' : '';
  const loadFailed = input?.billingEnabled && input.offers === null ? '<div class="notice"><strong>Saved links could not load from Stripe just now.</strong> Refresh in a minute before creating another.</div>' : '';
  const offerHead = input ? '<th>Payment link</th>' : '';
  const leadNotice = leads === undefined ? ''
    : !leads?.available ? '<div class="notice"><strong>Whether applications are in Leads could not be checked just now.</strong> They are saved here; refresh in a minute.</div>'
      : leads.waiting > 0 ? `<div class="notice"><strong>${leads.waiting} application(s) are still waiting to go into Leads.</strong> Refresh to bring in the next ones.</div>` : '';
  return frame('Applications', `<span class="eyebrow">Owner HQ · Applications</span><h1>One Lane Mentoring applications.</h1><p class="intro">Newest first, up to 200. These details are for assessing the application and contacting the applicant about it. Status changes are recorded manually for now. After an accepted call, create a single-use payment link for the agreed offer and email it to the applicant. Each link works once, shows the full price and any instalment total, and gives access automatically when paid.</p>${notice}${loadFailed}${leadNotice}<div class="scroll"><table><thead><tr><th>Received (UK)</th><th>Status</th>${leadHead}<th>Applicant</th>${offerHead}<th>Town or area</th><th>Door</th><th>Experience</th><th>Hours a week</th><th>90-day objective</th><th>Obstacle</th><th>Support</th><th>Discuss</th><th>Tips emails</th><th>Source</th></tr></thead><tbody>${rows || `<tr><td colspan="${(input ? 14 : 13) + (leads !== undefined ? 1 : 0)}">No applications yet.</td></tr>`}</tbody></table></div>`);
}

function applicationLeadCell(status: MhpApplicationLeadStatus | undefined, leads: MhpApplicationLeadStatuses | null): string {
  if (!leads?.available || !status) return 'Not checked';
  if (status.state === 'in_leads') {
    return status.contactId ? `<a href="/portal/crm/contacts/${encodeURIComponent(status.contactId)}">Yes, open lead</a>${status.stage ? ` · ${e(status.stage)}` : ''}` : 'Yes';
  }
  if (status.state === 'not_yet') return 'Not yet';
  if (status.state === 'before_start') return 'Received before Leads were connected (left for the reviewed backfill)';
  if (status.state === 'held_back') return 'Held back (test record)';
  return `Needs you: ${e(MHP_APPLICATION_SKIP_TEXT[status.reason])}`;
}

function bookLeadCell(status: MhpBookLeadStatus | undefined, available: boolean): string {
  if (!available || !status) return 'Not checked';
  if (status.state === 'in_leads') {
    return `<a href="/portal/crm/contacts/${encodeURIComponent(status.contactId)}">Yes, open lead</a>${status.stage ? ` · ${e(status.stage)}` : ''}`;
  }
  if (status.state === 'not_yet') return 'Not yet';
  return `Needs you: ${e(MHP_BOOK_SKIP_TEXT[status.reason])}`;
}

export function hqRegistrantsPage(registrants: readonly MhpRegistrantRecord[], bookOnly = false, leads?: MhpBookLeadStatuses): string {
  const when = (value: string): string => new Date(value).toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' });
  const webinar = registrants.filter(r => r.webinar).length;
  const withLeads = bookOnly && leads !== undefined;
  const rows = registrants.map(r => `<tr><td>${e(when(r.lastSignupAt))}</td><td>${e(r.firstName ?? '')}</td><td><a href="mailto:${e(r.email)}">${e(r.email)}</a></td><td>${e(withLeads ? bookMobile(leads, r) : r.phone ?? '')}</td><td>${e(r.signups.join(', '))}</td><td>${r.marketingConsent && !r.unsubscribed ? 'Yes' : 'No'}</td><td>${r.unsubscribed ? 'Yes' : 'No'}</td><td>${r.applied ? 'Yes' : 'No'}</td><td>${e(r.level ?? '')}</td>${withLeads ? `<td>${e(bookTextsCell(leads, r.id))}</td><td>${bookLeadCell(leads.byProspect.get(r.id), leads.available)}</td>` : ''}</tr>`).join('');
  const leadsLine = withLeads
    ? leads.available
      ? `<p role="status"><strong>${e(leads.inLeads)} of ${e(leads.total)} are in your Leads.</strong> ${leads.mode && leads.mode !== 'automatic' && leads.waiting
        // Said only when it is true on this page: people are actually waiting (while the old trigger still makes leads, none are).
        ? `<strong>${e(leads.waiting)} book sign-up${leads.waiting === 1 ? ' is' : 's are'} waiting to go into Leads${leads.mode === 'owner_cannot_manage' ? ' (the configured lead owner cannot manage the MHP marketing workspace)' : ' (no lead owner is set for MHP)'}.</strong> ${leads.book ? 'They and their mobiles are saved.' : 'They are saved; mobiles will be kept once the database update is finished.'} One press of "Bring book sign-ups into Leads" on <a href="/hq/marketing">Growth CRM</a> brings them in.`
        : 'New book sign-ups go into New enquiry with a follow-up task for you.'} Lead links open in the MHP marketing workspace; open it from <a href="/hq/marketing">Growth CRM</a> first.</p>`
      : '<p role="status"><strong>Whether these people are in your Leads could not be checked just now.</strong> Open the MHP marketing workspace from <a href="/hq/marketing">Growth CRM</a>, then refresh this page.</p>'
    : '';
  return frame(bookOnly ? 'Before You Buy — book interest' : 'Registrants', `<span class="eyebrow">Owner HQ · Registrants</span><h1>${bookOnly ? 'Before You Buy — book interest.' : 'Who signed up.'}</h1>${bookOnly ? '<p>People who requested the book launch updates. Registering interest is not an order or payment. This view filters the latest 2,000 MHP registrants; it is not an all-time count.</p><p><a href="https://martinhowardproperty.co.uk/book/">Open the book holding page</a> · <a href="/hq/marketing">Back to Growth CRM</a></p>' : ''}<p class="intro">Newest first, up to 2,000 people. ${bookOnly ? `${e(registrants.length)} book enquiries in this view.` : `${e(webinar)} registered for the webinar.`} Contact people only about what they asked for; send marketing only where "Tips emails" says Yes${bookOnly ? ', and promotional texts or WhatsApp messages only where "Texts/WhatsApp offers" says Yes' : ''}.</p>${leadsLine}<p><a href="/hq/registrants?format=csv${bookOnly ? '&amp;audience=book' : ''}">Download as CSV</a></p><div class="scroll"><table><thead><tr><th>Latest sign-up (UK)</th><th>First name</th><th>Email</th><th>Mobile (unverified)</th><th>Signed up for</th><th>Tips emails</th><th>Unsubscribed</th><th>Applied</th><th>Level</th>${withLeads ? '<th>Texts/WhatsApp offers</th><th>In your Leads</th>' : ''}</tr></thead><tbody>${rows || `<tr><td colspan="${withLeads ? 11 : 9}">No sign-ups yet.</td></tr>`}</tbody></table></div>`);
}

/** CSV for a spreadsheet. Cells a spreadsheet would read as a formula get a leading apostrophe. */
/** "Texts/WhatsApp offers" for one book registrant, from the latest sign-up's stored consent version as copied to Leads. */
export function bookMessagesAnswer(status: MhpBookLeadStatus | undefined): string {
  return status?.state === 'in_leads' && status.messages !== null ? (status.messages ? 'Yes' : 'No') : 'Not known yet';
}

/** With 0159: the answer from the person's latest book sign-up with a mobile, with the number beside it. */
export function bookTextsCell(leads: MhpBookLeadStatuses, id: string): string {
  if (!leads.available) return 'Not checked';
  const book = leads.book?.get(id);
  if (!leads.book) return bookMessagesAnswer(leads.byProspect.get(id));
  if (!book) return 'No book sign-up found';
  return book.mobile ? `${book.texts} · ${book.mobile}` : book.texts;
}

/** The mobile shown for a book registrant: only a number given on a book sign-up (0159), never a webinar one. */
export function bookMobile(leads: MhpBookLeadStatuses | undefined, person: MhpRegistrantRecord): string {
  return leads?.book ? leads.book.get(person.id)?.mobile ?? '' : person.phone ?? '';
}

export function registrantsCsv(registrants: readonly MhpRegistrantRecord[], leads?: MhpBookLeadStatuses): string {
  const cell = (value: unknown): string => {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const head = ['Latest sign-up (UTC)', 'First name', 'Email', 'Mobile (unverified)', 'Signed up for', 'Tips emails', 'Unsubscribed', 'Applied', 'Level', 'First seen (UTC)',
    ...(leads ? ['Texts/WhatsApp offers'] : [])];
  const lines = registrants.map(r => [r.lastSignupAt, r.firstName ?? '', r.email, leads ? bookMobile(leads, r) : r.phone ?? '', r.signups.join('; '), r.marketingConsent && !r.unsubscribed ? 'Yes' : 'No',
    r.unsubscribed ? 'Yes' : 'No', r.applied ? 'Yes' : 'No', r.level ?? '', r.firstSeenAt, ...(leads ? [bookTextsCell(leads, r.id)] : [])].map(cell).join(','));
  return '﻿' + [head.map(cell).join(','), ...lines].join('\r\n') + '\r\n';
}

export function hqCoursePage(input: { csrf: string; course: MhpGrowthSummary['course']; loaded?: { modules: number; lessons: number } }): string {
  return frame('Course', `<span class="eyebrow">Owner HQ · Course</span><h1>Load the course.</h1><p class="intro">The lessons live in the database, not in the code, so paid content never sits in a public place. Upload a course bundle file to add or update modules. Member progress is kept.</p>${input.loaded ? `<div class="notice"><strong>Loaded.</strong> ${e(input.loaded.modules)} modules and ${e(input.loaded.lessons)} lessons are live in the training centre.</div>` : ''}<p>Live now: <strong>${e(input.course.modules)}</strong> modules, <strong>${e(input.course.lessons)}</strong> lessons${input.course.loadedAt ? `, loaded ${e(new Date(input.course.loadedAt).toLocaleString('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' }))} UK time` : ''}.</p><form class="panel" method="post" action="/hq/course" enctype="multipart/form-data"><input type="hidden" name="csrf" value="${e(input.csrf)}"><label for="bundle"><strong>Course bundle (.json, or a .zip of .json files)</strong></label><input id="bundle" type="file" name="bundle" accept="application/json,.json,application/zip,.zip" required><fieldset style="border:0;padding:0;margin:14px 0"><legend><strong>How to load it</strong></legend><label style="display:block;margin:6px 0"><input type="radio" name="mode" value="merge" checked> Add or update only the modules in this file, and keep every other module as it is</label><label style="display:block;margin:6px 0"><input type="radio" name="mode" value="replace"> Replace the whole course with this file (modules not in it are removed)</label></fieldset><button>Load the course</button><p class="small">A module in the file replaces the live module with the same number. If the file is wrong, nothing changes. Member progress is kept either way.</p></form>`);
}

function publicFrame(title: string, body: string): string {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${e(title)} · Martin Howard Property</title><style>${STYLE}main{max-width:620px}</style></head><body><header><strong>Martin Howard Property</strong></header><main>${body}</main></body></html>`;
}
export function publicMessagePage(title: string, message: string, back = 'https://martinhowardproperty.co.uk/'): string {
  return publicFrame(title, `<h1>${e(title)}</h1><p class="intro">${e(message)}</p><p><a href="${e(back)}">&larr; Back to Martin Howard Property</a></p>`);
}
export function unsubscribeConfirmPage(prospectId: string, token: string): string {
  return publicFrame('Unsubscribe', `<h1>Stop the emails?</h1><p class="intro">Press the button and you won't get any more emails from Martin Howard Property, including webinar reminders.</p><form method="post" action="/email/unsubscribe?p=${encodeURIComponent(prospectId)}&amp;t=${encodeURIComponent(token)}"><button>Unsubscribe me</button></form>`);
}
