import { escapeHtml as e } from './ui.js';

const STRATEGIES = {
  btl: 'Buy to let', brr: 'Buy, refurbish and refinance', hmo: 'HMO', flip: 'Buy and sell',
  r2r: 'Rent to rent', dev: 'Development or commercial',
} as const;
const FUNDING = {
  cash: 'Cash', aip: 'Mortgage agreed in principle', broker: 'Working with a broker',
  help: 'Need help arranging finance', unsure: 'Still deciding',
} as const;
const TIMING = {
  ready: 'Ready for the right deal', within_3_months: 'Within 3 months',
  three_to_six_months: 'In 3–6 months', later: 'In 6 months or more', research: 'Researching for now',
} as const;

export interface InvestorCriteria {
  strategies: (keyof typeof STRATEGIES)[];
  capitalGbp: number;
  areas: string[];
  funding: keyof typeof FUNDING;
  timing: keyof typeof TIMING;
  notes: string;
}

export function parseInvestorCriteria(field: (name: string) => string): InvestorCriteria {
  const strategies = (Object.keys(STRATEGIES) as InvestorCriteria['strategies']).filter(id => field(`strategy_${id}`) === 'yes');
  const capital = field('capital_gbp').trim().replaceAll(',', '');
  const capitalGbp = Number(capital);
  const areas = [...new Set(field('target_areas').split(/[,;\n]/).map(area => area.trim().replace(/\s+/gu, ' ')).filter(Boolean))];
  const funding = field('funding');
  const timing = field('purchase_timing');
  const notes = field('fit_notes').trim();
  if (!strategies.length) throw new Error('Choose at least one property strategy.');
  if (!/^\d{1,9}$/.test(capital) || capitalGbp > 100_000_000) throw new Error('Enter the available cash as a whole amount in pounds.');
  if (areas.length === 0 || areas.length > 15 || areas.some(area => area.length > 60 || /[\u0000-\u001f\u007f]/u.test(area))) {
    throw new Error('Enter up to 15 towns or postcode districts, separated by commas.');
  }
  if (!Object.hasOwn(FUNDING, funding) || !Object.hasOwn(TIMING, timing)) throw new Error('Choose a funding method and buying timescale.');
  if (notes.length > 1200 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(notes)) throw new Error('Keep the notes to 1,200 characters.');
  return { strategies, capitalGbp, areas, funding: funding as InvestorCriteria['funding'], timing: timing as InvestorCriteria['timing'], notes };
}

export function investorCriteriaSummary(criteria: InvestorCriteria) {
  return {
    capital: new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: 0 }).format(criteria.capitalGbp),
    locations: criteria.areas.join(', '), interests: criteria.strategies.map(id => STRATEGIES[id]).join(', '),
    timeframe: TIMING[criteria.timing], funding: FUNDING[criteria.funding], notes: criteria.notes,
  };
}

export function investorCriteriaFields(criteria?: InvestorCriteria | null, attempt?: URLSearchParams): string {
  const entered = (name: string, fallback = '') => attempt?.get(name) ?? fallback;
  const options = (labels: Record<string, string>, selected: string | undefined) => '<option value="">Choose one</option>'
    + Object.entries(labels).map(([id, label]) => `<option value="${id}"${id === selected ? ' selected' : ''}>${e(label)}</option>`).join('');
  return `<input type="hidden" name="criteria_version" value="1"><fieldset class="fit-strategies"><legend>Which properties fit?</legend>${Object.entries(STRATEGIES).map(([id, label]) => `<label class="fit-option"><input type="checkbox" name="strategy_${id}" value="yes"${entered(`strategy_${id}`, criteria?.strategies.some(value => value === id) ? 'yes' : '') === 'yes' ? ' checked' : ''}><span>${e(label)}</span></label>`).join('')}</fieldset>
    <div class="fit-row"><label class="iv-field">Available cash (£)<input name="capital_gbp" inputmode="numeric" maxlength="12" value="${e(entered('capital_gbp', String(criteria?.capitalGbp ?? '')).slice(0,12))}" required></label><label class="iv-field">How would you fund it?<select name="funding" required>${options(FUNDING, entered('funding', criteria?.funding))}</select></label></div>
    <label class="iv-field">Target towns or postcode districts<input name="target_areas" maxlength="1000" placeholder="e.g. Durham, DH1, DH7" value="${e(entered('target_areas', criteria?.areas.join(', ')).slice(0,1000))}" required></label>
    <label class="iv-field">When do you want to buy?<select name="purchase_timing" required>${options(TIMING, entered('purchase_timing', criteria?.timing))}</select></label>
    <label class="iv-field">Must-haves or deal-breakers (optional)<textarea name="fit_notes" rows="3" maxlength="1200">${e(entered('fit_notes', criteria?.notes).slice(0,1200))}</textarea></label>`;
}

export const INVESTOR_CRITERIA_STYLE = `
.fit-strategies{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;border:0;padding:0;margin:0 0 16px}
.fit-strategies legend{font-weight:750;margin-bottom:8px}.fit-option{display:flex;align-items:flex-start;gap:7px;padding:8px 9px;border:1px solid #ccd6cd;border-radius:8px;font-weight:600;line-height:1.35;margin:0}
.fit-option input{flex:none;width:16px;height:16px;margin-top:2px}.fit-row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:450px){.fit-row{grid-template-columns:1fr}.fit-option{font-size:.88rem}}
`;
