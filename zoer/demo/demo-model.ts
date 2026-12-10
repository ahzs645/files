/**
 * A deterministic stand-in for an AI model, used only while seeding the demo. It reads the fictional documents
 * (fixtures.ts), which are written in a fixed shape: `Label: value` lines become facts and `- ...` lines with
 * must/shall/should become requirements, each quoting its own line. Zoer's real pipeline code then anchors the
 * quotes, consolidates, resolves fields and records conflicts exactly as it would for a model's answer.
 * Nothing here calls a network service.
 */

type Fact = { fieldKey: string; value: unknown; quote: string; status: 'stated'; qualifier?: string | null; proposedKey?: string; label?: string; valueType?: string };

const list = (value: string) => value.split(/;\s*/).map(item => item.trim()).filter(Boolean);
/** Label (lower case) → how to report it. */
const FACTS: Record<string, (value: string) => Omit<Fact, 'quote' | 'status'>> = {
  'closing date': value => ({ fieldKey: 'closing_date', value }),
  'questions deadline': value => ({ fieldKey: 'questions_deadline', value }),
  'site meeting': value => ({ fieldKey: 'site_meeting', value: { option: /optional/i.test(value) ? 'optional' : /mandatory/i.test(value) ? 'mandatory' : null, raw: value } }),
  budget: value => ({ fieldKey: 'budget', value }),
  'estimated value': value => ({ fieldKey: 'estimated_value', value }),
  'contract term': value => ({ fieldKey: 'term.initial', value }),
  'extension options': value => ({ fieldKey: 'term.extensions', value }),
  holdback: value => ({ fieldKey: 'holdback', value }),
  'bid security': value => ({ fieldKey: 'security.bid_bond', value }),
  'pricing basis': value => ({ fieldKey: 'pricing_basis', value: { option: /unit/i.test(value) ? 'unit_price' : /lump/i.test(value) ? 'lump_sum' : null, raw: value } }),
  'trade agreements': value => ({ fieldKey: 'trade_agreements', value: list(value) }),
  evaluation: value => ({ fieldKey: 'evaluation.weights', value: { items: list(value).map(item => { const m = /^(.*?)\s+(\d+%)$/.exec(item); return { text: m ? m[1]! : item, qualifier: m ? m[2]! : null }; }) } }),
  'price weight': value => ({ fieldKey: 'evaluation.price_weight', value }),
  'commercial general liability': value => ({ fieldKey: 'insurance.cgl', value, qualifier: /per occurrence/i.test(value) ? 'per_occurrence' : null }),
  'worksafebc clearance': value => ({ fieldKey: 'wsbc_clearance', value: { answer: true, condition: value } }),
  'work location': value => ({ fieldKey: 'location', value }),
  'submission portal': value => ({ fieldKey: 'new', proposedKey: 'submission.portal', label: 'Submission portal', valueType: 'text', value }),
};

const CATEGORY: Array<[RegExp, string]> = [
  [/insurance|liability/i, 'insurance'],
  [/licen[cs]e|certificate|clearance|COR\b|security clearance/i, 'credential'],
  [/references?|experience|similar/i, 'experience'],
  [/superintendent|staff|personnel|training/i, 'personnel'],
  [/submitted|submit|form of tender|schedule of prices|tenders must/i, 'submission'],
  [/complete within|within \d+ days|substantially complete/i, 'schedule'],
  [/equipment available|switches|supply/i, 'equipment'],
];

function lines(text: string) { return text.split('\n').map(line => line.replace(/\s+$/, '')).filter(line => line.trim()); }

/** Extraction output for one chunk (the v2 schema the pipeline validates). */
export function demoExtraction(chunk: string) {
  const requirements = [], facts: Fact[] = [];
  for (const line of lines(chunk)) {
    const fact = /^([A-Za-z][A-Za-z ]+):\s*(.+)$/.exec(line.trim());
    const report = fact && FACTS[fact[1]!.toLowerCase()];
    if (report) { facts.push({ ...report(fact![2]!.trim()), quote: line.trim(), status: 'stated' }); continue; }
    const item = /^-\s+(.+)$/.exec(line.trim());
    if (!item) continue;
    const sentence = item[1]!;
    const strength = /\b(must|shall)\b/i.test(sentence) ? 'mandatory' : /\bshould\b/i.test(sentence) ? 'preferred' : null;
    if (!strength) continue;
    requirements.push({ text: sentence, strength, category: CATEGORY.find(([pattern]) => pattern.test(sentence))?.[1] ?? 'technical', actor: 'bidder', requiredBy: null, condition: null, lot: null, quote: sentence });
  }
  return { requirements, facts, coverage: { complete: true, note: null } };
}

/** Notice-only triage output. */
export function demoTriage(notice: string) {
  const first = lines(notice).find(line => line.length > 40) ?? lines(notice)[0] ?? '';
  return {
    classification: 'potentially_relevant', relevance: /clean|janitorial|water|network/i.test(notice) ? 'strong' : 'possible',
    workCategory: null, route: null,
    reasons: first ? [{ text: 'The notice describes work in the demo company\'s service lines.', quote: first }] : [],
    missingInformation: ['Budget is not stated in the notice.'],
    summary: 'Demo triage: generated from fictional data, not by an AI model.',
  };
}

/** The pipeline's `generate(profile, { system, prompt })`: the prompt is the JSON payload it built. */
export async function demoGenerate(prompt: string) {
  const payload = JSON.parse(prompt);
  const text = String(payload?.sources?.[0]?.text ?? '');
  return JSON.stringify(payload?.task === 'procurement.triage' ? demoTriage(text) : demoExtraction(text));
}
