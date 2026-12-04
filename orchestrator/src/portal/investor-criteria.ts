import { escapeHtml as e } from './ui.js';

const STRATEGIES = {
  btl: 'Buy to let', hmo: 'Buy an HMO', brr: 'BRRR', flip: 'Buy, refurbish and sell', title_split: 'Title split',
  rent_to_sa: 'Rent to serviced accommodation', rent_to_hmo: 'Rent to HMO', r2r: 'Other rent to rent',
  land: 'Land', dev: 'Development or commercial', other: 'Other',
} as const;
const STRATEGY_GROUPS = [
  { title: 'Buy and improve', ids: ['btl', 'hmo', 'brr', 'flip', 'title_split'] },
  { title: 'Rent and operate', ids: ['rent_to_sa', 'rent_to_hmo', 'r2r'] },
  { title: 'Land and other deals', ids: ['land', 'dev', 'other'] },
] as const;
const FUNDING = {
  cash: 'Cash', mortgage: 'Mortgage', bridging: 'Bridging loan', development: 'Development finance', mixed: 'A mix of funding',
  aip: 'Mortgage agreed in principle', broker: 'Working with a broker', help: 'Need help arranging finance', unsure: 'Still deciding',
} as const;
const TIMING = {
  ready: 'Ready now', within_3_months: 'Within 3 months',
  three_to_six_months: 'In 3–6 months', later: 'In 6 months or more', research: 'Researching for now',
} as const;
const EXPERIENCE = { first: 'First investment', some: 'Has bought investment property', experienced: 'Experienced investor or operator' } as const;
const CAPITAL_AVAILABILITY = { available: 'Available now', release: 'Needs to be released', unsure: 'Still checking' } as const;
const FINANCE_READINESS = {
  exploring: 'Exploring options', broker: 'Speaking with a broker', aip: 'Agreement in principle', offer: 'Formal offer from a lender',
  cash: 'Using available cash',
} as const;
const FINANCE_SUPPORT = { asked: 'Would like a finance conversation', arranged: 'Has finance support already', later: 'May want help later', no: 'No help requested' } as const;

interface InvestorConsultation {
  goal: string;
  experience: keyof typeof EXPERIENCE | null;
  purchaseBudgetGbp: number | null;
  borrowingGbp: number | null;
  capitalAvailability: keyof typeof CAPITAL_AVAILABILITY | null;
  financeReadiness: keyof typeof FINANCE_READINESS | null;
  financeSupport: keyof typeof FINANCE_SUPPORT | null;
  nextStep: string;
  followUpOn: string | null;
  internalNotes: string;
}

export interface InvestorCriteria {
  strategies: (keyof typeof STRATEGIES)[];
  capitalGbp: number | null;
  areas: string[];
  funding: keyof typeof FUNDING | null;
  timing: keyof typeof TIMING | null;
  notes: string;
  consultation?: InvestorConsultation;
}

type ReadField = (name: string) => string;
const MAX_WHOLE_POUNDS = 100_000_000;
const pounds = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: 0 });
const formatPounds = (value: number | null | undefined) => value == null ? '' : pounds.format(value);

function wholePounds(value: string, label: string): number | null {
  const amount = value.trim();
  if (!amount) return null;
  const number = Number(amount.replaceAll(',', ''));
  if (!/^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})$/.test(amount) || number > MAX_WHOLE_POUNDS) {
    throw new Error(`Enter ${label} as a whole amount in pounds, from 0 to 100,000,000.`);
  }
  return number;
}

function choice<T extends Record<string, string>>(value: string, labels: T, label: string): keyof T | null {
  if (!value) return null;
  if (!Object.hasOwn(labels, value)) throw new Error(`Choose a valid option for ${label}.`);
  return value as keyof T;
}

function note(value: string, maximum: number, label: string): string {
  const clean = value.trim();
  if (clean.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(clean)) {
    throw new Error(`Keep ${label} to ${maximum.toLocaleString('en-GB')} characters and use plain text.`);
  }
  return clean;
}

function followUpDate(value: string): string | null {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error('Enter a valid follow-up date.');
  }
  return value;
}

function coreCriteria(field: ReadField): InvestorCriteria {
  const strategies = (Object.keys(STRATEGIES) as InvestorCriteria['strategies']).filter(id => field(`strategy_${id}`) === 'yes');
  const areas = [...new Set(field('target_areas').split(/[,;\n]/).map(area => area.trim().replace(/\s+/gu, ' ')).filter(Boolean))];
  if (areas.length > 15 || areas.some(area => area.length > 60 || /[\u0000-\u001f\u007f]/u.test(area))) {
    throw new Error('Enter up to 15 towns or postcode districts, separated by commas.');
  }
  return {
    strategies, areas, capitalGbp: wholePounds(field('capital_gbp'), 'available capital'),
    funding: choice(field('funding'), FUNDING, 'funding'), timing: choice(field('purchase_timing'), TIMING, 'buying timing'),
    notes: note(field('fit_notes'), 1200, 'must-haves and deal-breakers'),
  };
}

export function parseInvestorCriteria(field: ReadField): InvestorCriteria {
  const criteria = coreCriteria(field);
  if (!criteria.strategies.length) throw new Error('Choose at least one property strategy.');
  if (criteria.capitalGbp === null) throw new Error('Enter the available capital in pounds.');
  if (!criteria.areas.length) throw new Error('Enter the target towns or postcode districts.');
  if (!criteria.funding || !criteria.timing) throw new Error('Choose a funding method and buying timescale.');
  return criteria;
}

export function parseInvestorConsultation(field: ReadField): InvestorCriteria {
  return {
    ...coreCriteria(field),
    consultation: {
      goal: note(field('investor_goal'), 500, 'the investor’s goal'), experience: choice(field('investor_experience'), EXPERIENCE, 'experience'),
      purchaseBudgetGbp: wholePounds(field('purchase_budget_gbp'), 'the target purchase budget'),
      borrowingGbp: wholePounds(field('borrowing_gbp'), 'the expected borrowing'),
      capitalAvailability: choice(field('capital_availability'), CAPITAL_AVAILABILITY, 'capital availability'),
      financeReadiness: choice(field('finance_readiness'), FINANCE_READINESS, 'finance progress'),
      financeSupport: choice(field('finance_support'), FINANCE_SUPPORT, 'finance support'),
      nextStep: note(field('agreed_next_step'), 240, 'the agreed next step'), followUpOn: followUpDate(field('follow_up_on')),
      internalNotes: note(field('internal_notes'), 2000, 'internal notes'),
    },
  };
}

export function investorCriteriaSummary(criteria: InvestorCriteria) {
  return {
    capital: formatPounds(criteria.capitalGbp), locations: criteria.areas.join(', '),
    interests: criteria.strategies.map(id => STRATEGIES[id]).join(', '),
    timeframe: criteria.timing ? TIMING[criteria.timing] : '', funding: criteria.funding ? FUNDING[criteria.funding] : '', notes: criteria.notes,
  };
}

export function investorConsultationDetails({ consultation }: InvestorCriteria): [string, string][] {
  if (!consultation) return [];
  const { goal, experience, purchaseBudgetGbp, borrowingGbp, capitalAvailability, financeReadiness, financeSupport, nextStep, followUpOn, internalNotes } = consultation;
  return [
    ['Goal', goal], ['Experience', experience ? EXPERIENCE[experience] : ''],
    ['Target purchase budget', formatPounds(purchaseBudgetGbp)], ['Expected borrowing', formatPounds(borrowingGbp)],
    ['Capital availability', capitalAvailability ? CAPITAL_AVAILABILITY[capitalAvailability] : ''],
    ['Finance progress', financeReadiness ? FINANCE_READINESS[financeReadiness] : ''],
    ['Finance support', financeSupport ? FINANCE_SUPPORT[financeSupport] : ''],
    ['Agreed next step', nextStep], ['Follow-up date', followUpOn ?? ''], ['Internal notes and guidance', internalNotes],
  ];
}

export function investorCriteriaStatus(criteria: InvestorCriteria): 'recorded' | 'partial' | 'needed' {
  const essentials = [criteria.capitalGbp != null, !!criteria.strategies.length, !!criteria.areas.length, !!criteria.funding, !!criteria.timing];
  if (essentials.every(Boolean)) return 'recorded';
  return essentials.some(Boolean) || !!criteria.notes || Object.values(criteria.consultation ?? {}).some(value => value != null && value !== '')
    ? 'partial' : 'needed';
}

function investorFields(criteria: InvestorCriteria | null | undefined, attempt: URLSearchParams | undefined, required: boolean) {
  const entered = (name: string, fallback: string | number | null | undefined) => attempt?.get(name) ?? String(fallback ?? '');
  const requiredAttr = required ? ' required' : '';
  const number = (label: string, name: string, value: number | null | undefined, needed = '') => {
    // Redisplay old grouped amounts in the native numeric control without changing their value.
    const saved = entered(name, value).trim();
    const shown = /^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})$/.test(saved) ? saved.replaceAll(',', '') : '';
    return `<label class="iv-field">${e(label)}<input name="${name}" type="number" inputmode="numeric" min="0" max="${MAX_WHOLE_POUNDS}" step="1" value="${e(shown)}"${needed}></label>`;
  };
  const select = (label: string, name: string, options: Record<string, string>, value: string | null | undefined, needed = '') => {
    const active = entered(name, value);
    return `<label class="iv-field">${e(label)}<select name="${name}"${needed}><option value="">${needed ? 'Choose one' : 'Not yet discussed'}</option>${Object.entries(options).map(([id, text]) => `<option value="${id}"${id === active ? ' selected' : ''}>${e(text)}</option>`).join('')}</select></label>`;
  };
  const area = (label: string, name: string, value: string | undefined, maximum: number, rows: number) => `<label class="iv-field">${e(label)}<textarea name="${name}" rows="${rows}" maxlength="${maximum}">${e(entered(name, value).slice(0, maximum))}</textarea></label>`;
  const strategies = STRATEGY_GROUPS.map(({ title, ids }) => `<fieldset class="fit-options"><legend>${title}</legend><div class="fit-strategies">${ids.map(id => `<label class="fit-option"><input type="checkbox" name="strategy_${id}" value="yes"${(attempt ? attempt.get(`strategy_${id}`) === 'yes' : criteria?.strategies.includes(id)) ? ' checked' : ''}><span>${STRATEGIES[id]}</span></label>`).join('')}</div></fieldset>`).join('');
  const timing = select(required ? 'When do you want to buy?' : 'When are they looking to buy?', 'purchase_timing', TIMING, criteria?.timing, requiredAttr);
  const timingOptions = `<fieldset class="fit-options"><legend>When are they looking to buy?</legend><div class="fit-strategies">${Object.entries(TIMING).map(([id, text]) => `<label class="fit-option"><input type="radio" name="purchase_timing" value="${id}"${id === entered('purchase_timing', criteria?.timing) ? ' checked' : ''}><span>${text}</span></label>`).join('')}<label class="fit-option"><input type="radio" name="purchase_timing" value=""${entered('purchase_timing', criteria?.timing) === '' ? ' checked' : ''}><span>Not yet discussed</span></label></div></fieldset>`;
  const locations = `<label class="iv-field">Preferred towns or postcode districts<input name="target_areas" maxlength="1000" placeholder="e.g. Durham, DH1, DH7" value="${e(entered('target_areas', criteria?.areas.join(', ')).slice(0, 1000))}"${requiredAttr}></label>`;
  return {
    entered, number, select, area, strategies, timing, timingOptions, locations,
    capital: number('Available capital (£)', 'capital_gbp', criteria?.capitalGbp, requiredAttr),
    funding: select(required ? 'How would you fund it?' : 'How would they fund it?', 'funding', FUNDING, criteria?.funding, requiredAttr),
    dealBreakers: area('Must-haves or deal-breakers', 'fit_notes', criteria?.notes, 1200, 3),
  };
}

export function investorCriteriaFields(criteria?: InvestorCriteria | null, attempt?: URLSearchParams): string {
  const f = investorFields(criteria, attempt, true);
  return `<input type="hidden" name="criteria_version" value="1">${f.strategies}<div class="fit-row">${f.capital}${f.funding}</div>${f.locations}${f.timing}${f.dealBreakers}`;
}

export function investorConsultationFields(criteria?: InvestorCriteria | null, attempt?: URLSearchParams): string {
  const f = investorFields(criteria, attempt, false);
  const c = criteria?.consultation;
  const step = (id: string, heading: string, content: string) => `<section id="consult-${id}" class="fit-consult-step" aria-labelledby="consult-${id}-title"><h3 id="consult-${id}-title">${heading}</h3>${content}</section>`;
  return `<input type="hidden" name="criteria_version" value="2"><nav class="fit-consult-nav" aria-label="Consultation sections"><a href="#consult-goals">Goals</a><a href="#consult-fit">Deal fit</a><a href="#consult-funding">Funding</a><a href="#consult-next">Timing and follow-up</a></nav>
    ${step('goals', 'What are they looking to achieve?', f.area('What would a good investment do for them?', 'investor_goal', c?.goal, 500, 2)
      + f.select('Property investment experience', 'investor_experience', EXPERIENCE, c?.experience))}
    ${step('fit', 'What kind of deal suits them?', f.strategies + f.locations + f.dealBreakers)}
    ${step('funding', 'How would they fund a deal?', `<p>Record the amounts and finance status they report.</p><div class="fit-row">${f.capital}${f.number('Target purchase budget (£)', 'purchase_budget_gbp', c?.purchaseBudgetGbp)}
      ${f.select('When is their capital available?', 'capital_availability', CAPITAL_AVAILABILITY, c?.capitalAvailability)}${f.number('Expected borrowing (£)', 'borrowing_gbp', c?.borrowingGbp)}
      ${f.funding}${f.select('How far along is their finance?', 'finance_readiness', FINANCE_READINESS, c?.financeReadiness)}</div>
      ${f.select('Would they like help with finance?', 'finance_support', FINANCE_SUPPORT, c?.financeSupport)}`)}
    ${step('next', 'What happens next?', f.timingOptions + `<div class="fit-row"><label class="iv-field">Agreed next step<input name="agreed_next_step" maxlength="240" value="${e(f.entered('agreed_next_step', c?.nextStep).slice(0, 240))}"></label><label class="iv-field">Follow-up date<input name="follow_up_on" type="date" value="${e(f.entered('follow_up_on', c?.followUpOn))}"></label></div>`
      + f.area('Internal notes and guidance', 'internal_notes', c?.internalNotes, 2000, 5))}`;
}

export const INVESTOR_CRITERIA_STYLE = `
.fit-options{min-width:0;border:0;padding:0;margin:0 0 14px}.fit-options legend{font-weight:750;margin-bottom:7px}
.fit-strategies{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,155px),1fr));gap:8px}
.fit-option{display:flex;align-items:flex-start;gap:8px;padding:9px;border:1px solid var(--line-strong,#ccd6cd);border-radius:9px;font-weight:600;line-height:1.35;margin:0;cursor:pointer}
.fit-option:has(input:checked){background:var(--accent-soft,#f3e9df);border-color:var(--accent,#a55636)}
.fit-option input{flex:none;width:17px;height:17px;margin:1px 0 0;accent-color:var(--accent-deep,#a55636)}
.fit-row{display:grid;grid-template-columns:1fr 1fr;column-gap:14px;align-items:end}.fit-row > *{min-width:0}
.fit-consult-nav{display:flex;gap:6px 14px;flex-wrap:wrap;margin:14px 0 20px}.fit-consult-nav a{display:inline-block;background:var(--panel-subtle);border-radius:18px;padding:6px 12px;color:var(--ink);text-decoration:none;font-weight:650}.fit-consult-nav a:hover{text-decoration:underline}
.fit-consult-step{scroll-margin-top:84px;border:1px solid var(--line);border-radius:12px;padding:18px;margin:0 0 14px;min-width:0}
#consultation{scroll-margin-top:84px}.fit-consult-message{background:var(--panel-subtle);border-radius:8px;padding:10px 14px;font-weight:650}.fit-consult-message[role=alert]{background:#fff0ed;color:#783022}
.fit-consult-actions{position:sticky;bottom:0;display:flex;gap:12px;align-items:center;padding:12px 0;background:var(--panel);border-top:1px solid var(--line);z-index:1}
.fit-consult-summary{display:grid;grid-template-columns:minmax(130px,1fr) 2fr;gap:8px 14px;margin:12px 0}.fit-consult-summary dt{font-weight:650}.fit-consult-summary dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
@media(max-width:580px){.fit-row,.fit-consult-summary{grid-template-columns:1fr}.fit-consult-summary{gap:3px}.fit-consult-summary dd{margin-bottom:8px}.fit-consult-step{padding:14px}}
`;
