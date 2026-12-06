import { describe, expect, test } from 'vitest';
import {
  DOC_ROLE_VERSION, SIEVE_VERSION, WORK_TYPE_VERSION, WORK_TYPES, WORK_TYPE_FIELD_GROUPS, FIELD_GROUPS, FIELD_REGISTRY_SEED,
  classifyDocumentRole, classifySourceDocument, classifyWorkType, extractionHint, looksLikeDrawing, looksLikeSpecifications,
  noticeAmendments, readPolicy, sieveText, sourceRank, workTypeInput,
} from '../../packages/procurement-core/src/index';

const SHEET = 'DRAWING NO. 1239-202-C2 SCALE 1:250 REVISION 5 SHEET 2 OF 9 DRAWN JS CHECKED KM DESIGNED AB APPROVED CD\nWATERMAIN PLAN AND PROFILE STA 0+120 INV 101.25\n';
const SPEC = 'Section 26 05 00 Common Work Requirements - Electrical\nPART 1 - GENERAL\n1.1 Related requirements.\nPART 2 - PRODUCTS\nPART 3 - EXECUTION\nSection 26 05 21 Wires and Cables\n';

describe('document roles (doc-role-v3)', () => {
  test('recognises a numbered amendment joined to its file name', () => {
    expect(classifyDocumentRole({ name: 'Amendment1_SURFQ_ENG261109' })).toMatchObject({ docRole: 'addendum', addendumNo: 1 });
  });

  test('file-name rules, in priority order, on the experiment tenders', () => {
    const role = (name: string) => classifyDocumentRole({ name }).docRole;
    expect(role('Addendum #3 - Q&A')).toBe('addendum');
    expect(role('Q&A 2')).toBe('qa');
    expect(role('1239-202 Issued for Tender Drawings - 1239-202-SR6.pdf')).toBe('drawing');
    // "Specimen … Schedule C - Project Specifications" is a specification, not contract terms.
    expect(role('EN27NAN619 Specimen Contract & Schedules - 02_EN27NAN619 Schedule C - Project Specifications.pdf')).toBe('specs');
    expect(role('EN27NAN619 Specimen Contract & Schedules - 06_EN27NAN619 Schedule G - Subcontracting.pdf')).toBe('contract_terms');
    // Underscores separate words: Specimen_Appendix_A_-_Standard_Contract is contract terms.
    expect(role('Specimen_Appendix_A_-_Standard_Contract_PO_Terms_and_Conditions_for_Goods_-_Aug 31')).toBe('contract_terms');
    expect(role('EN27NAN619 Specimen Contract & Schedules - 08_ EN27NAN619 - Appendix I - General Location Map.pdf')).toBe('drawing');
    expect(role('EN27NAN619 Tender Offer Form')).toBe('form');
    expect(role('Appendix 8 Pricing Form - APPENDIX 8 Pricing_Form.XLSX')).toBe('form');
    expect(role('Appendix 3 Website Functional Requirements - APPENDIX 3 Website_Functional_Requirements.XLSX')).toBe('appendix');
    expect(role('EN27NAN619 Conditions of Tender')).toBe('base');
    expect(role('1239-202 Tender - 1239-202-7th Avenue Emergency Booster Station and Watermain Looping-November 2026.pdf')).toBe('base');
    expect(role('Instructions for Supplier')).toBe('base');
    expect(classifyDocumentRole({ name: 'x', kind: 'notice' })).toMatchObject({ docRole: 'notice', addendumNo: null });
    expect(DOC_ROLE_VERSION).toBe('doc-role-v4');
  });

  test('media type and text cues only re-read generically named files', () => {
    expect(classifyDocumentRole({ name: 'site.png', mediaType: 'image/png' }).docRole).toBe('drawing');
    expect(classifyDocumentRole({ name: 'Appendix - 211-09410-00-C-213_000.pdf', text: SHEET.repeat(5) })).toMatchObject({ docRole: 'drawing', cues: ['name: appendix', 'text: drawing title blocks (upper-case sheets, few sentences)'] });
    expect(classifyDocumentRole({ name: 'Volume 2.pdf', text: SPEC.repeat(3) }).docRole).toBe('specs');
    // An explicitly named tender package stays the base document even when it bundles specifications.
    expect(classifyDocumentRole({ name: '1239-202 Tender - Booster Station.pdf', text: SPEC.repeat(3) }).docRole).toBe('base');
    // Addenda keep their role even when they attach revised drawing sheets.
    expect(classifyDocumentRole({ name: 'Addendum No.3', text: SHEET.repeat(5) }).docRole).toBe('addendum');
    expect(looksLikeDrawing('The Contractor shall supply insurance. '.repeat(20))).toBe(false);
    expect(looksLikeSpecifications('PART 1 of the RFP describes the process.')).toBe(false);
  });

  test('an addendum’s separately named site plan is a drawing and its Q&A stays an addendum', () => {
    expect(classifyDocumentRole({ name: 'Addendum 1 Attachment - Bruce Site Service Plan' })).toMatchObject({ docRole: 'drawing', addendumNo: 1 });
    expect(classifyDocumentRole({ name: 'Addendum 1 Attachment - Roberts Site Plan - G, ROB-031 - Addendum 1 Attachment - Roberts Site Plan - G_ROB-031.PDF' })).toMatchObject({ docRole: 'drawing', addendumNo: 1 });
    expect(classifyDocumentRole({ name: 'Addendum 1 - Questions and Answers' }).docRole).toBe('addendum');
    expect(classifyDocumentRole({ name: 'Addendum 1 Attachment - Site Plan Clarifications' }).docRole).toBe('addendum');
  });

  test('notice amendments give an undated addendum its issue date; the rank stays 1 + ordinal', () => {
    const data = { addenda: [
      { title: 'Amendment Amendment History', date: null, link: null },
      { title: 'Amendment #Amendment reasonDate & time (Pacific Time) 4Addendum 42026-11-25 11:53:29 AM3Addendum 32026-11-23 9:42:34 AM: #Amendment reasonDate & time (Pacific Time) 4Addendum 42026-11-25 11:53:29 AM', date: '2001-04-01', link: null },
      { title: 'Amendment 2: Q&A#2 - Additional Clarification to vendor questions', date: '2026-11-12', link: null },
    ] };
    const amendments = noticeAmendments(data);
    expect(amendments).toEqual([
      { number: 2, reason: 'Q&A#2 - Additional Clarification to vendor questions', issuedAt: '2026-11-12' },
      { number: 3, reason: 'Addendum 3', issuedAt: '2026-11-23' },
      { number: 4, reason: 'Addendum 4', issuedAt: '2026-11-25' },
    ]);
    const add4 = classifyDocumentRole({ name: 'Addendum 4 - RFP 2026-23PM Concession Services Addendum #004.pdf', amendments });
    expect(add4).toMatchObject({ docRole: 'addendum', addendumNo: 4, issuedAt: '2026-11-25' });
    expect(add4.cues).toContain('notice lists amendment 4 on 2026-11-25');
    // A date in the file name wins over the notice.
    expect(classifyDocumentRole({ name: '1239-202 Addendum No.3 - 1239-202-Addendum No.3-2026 11 24.pdf', amendments }).issuedAt).toBe('2026-11-24');
    expect(sourceRank(add4)).toBe(5);
    expect(noticeAmendments({})).toEqual([]);
    // The name-only wrapper is unchanged for existing callers.
    expect(classifySourceDocument('Addendum #3 - Q&A')).toEqual({ docRole: 'addendum', addendumNo: 3, issuedAt: null });
  });
});

describe('work type (work-type-v1)', () => {
  // Notice fields of the six 2026-12-05 experiment tenders (public BC Bid data).
  const tenders = {
    '236016': { title: 'Req 69892 FY27 FOR 1 (ONE) FORKLIFT REVELSTOKE', data: { type: 'Invitation to Quote', commodities: ['Forklifts', 'Heavy construction machinery and equipment'], mainCommodity: 'Forklifts', commodityClassifications: [{ sourceLabel: 'Forklifts', code: '24101603', title: 'Forklifts' }], classificationCodes: ['20000000', '24101603'] } },
    '236187': { title: 'Concession Services at Pitt Meadows Athletic Park', data: { type: 'Request for Proposal (BPS)', commodities: ['Cafeteria services', 'Food and nutrition services'], classificationCodes: ['85150000', '90101700', '90101800', '95121503'] } },
    '236190': { title: '7th Avenue Emergency Booster Station and Watermain Looping', data: { type: 'Invitation to Tender (BPS)', commodities: ['Water and sewer utilities', 'Water main construction service'], classificationCodes: ['72141121', '72141125', '83100000', '83101500'] } },
    '236288': { title: 'Dam Safety Inspection and Engineering Services', data: { type: 'Request for Proposal (BPS)', commodities: ['Dam engineering'], classificationCodes: ['81101507'] } },
    '236290': { title: 'CNV WEBSITE REPLACEMENT', data: { type: 'Request for Proposal (BPS)', commodities: ['Web page creation and editing software'], classificationCodes: ['43232107'] } },
    // Mixed work (road maintenance plus bridge installation): maintenance only narrowly ahead of construction.
    '236295': { title: 'EN27NAN619 South Island Forest District Road & Bridge Maintenance', data: { type: 'Invitation to Tender', descriptionText: 'Invites qualified contractors to bid on a tender for Forest Service Road and bridge maintenance. General road maintenance activities such as grading, ditching, brushing and culvert replacement; also the installation of bridges and major structures.', commodities: ['Road bridge', 'Gravel or dirt road construction service'], mainCommodity: 'Road bridge', commodityClassifications: [{ sourceLabel: 'Road bridge', code: '95121625', title: 'Road bridge' }, { sourceLabel: 'Gravel or dirt road construction service', code: '72141106', title: 'Gravel or dirt road construction service' }], classificationCodes: ['72141106', '95121625'] } },
  };
  test('classifies the experiment tenders', () => {
    const got = Object.fromEntries(Object.entries(tenders).map(([id, r]) => { const w = classifyWorkType(workTypeInput(r)); return [id, [w.workType, w.confidence]]; }));
    expect(got).toEqual({
      '236016': ['goods', 'high'], '236187': ['services', 'high'], '236190': ['construction', 'high'],
      '236288': ['consulting', 'high'], '236290': ['it', 'high'], '236295': ['maintenance', 'medium'],
    });
    const maintenance = classifyWorkType(workTypeInput(tenders['236295']));
    expect(maintenance.reasons[0]).toBe('title mentions “Maintenance” (+5)');
    expect(maintenance.reasons.at(-1)).toMatch(/^Runner-up construction \(\d+\): /);
    expect(maintenance.version).toBe(WORK_TYPE_VERSION);
  });
  test('reads codes, CanadaBuys categories and document names; no signal is other/low', () => {
    expect(classifyWorkType({ title: 'Lot 4', procurementCategories: ['*CNST'] })).toMatchObject({ workType: 'construction', confidence: 'medium' });
    expect(classifyWorkType({ title: 'Lot 4', documentNames: ['Issued for Tender Drawings.pdf', 'Schedule of Quantities.xlsx'] }).workType).toBe('construction');
    expect(classifyWorkType({ title: 'Lot 4', codes: ['72101507'] }).workType).toBe('maintenance');
    expect(classifyWorkType({ title: 'Annual report' })).toMatchObject({ workType: 'other', confidence: 'low', reasons: ['No work-type cue in the notice title, description, commodities or documents.'] });
    // A tie is low confidence, never a confident guess.
    expect(classifyWorkType({ title: 'Software maintenance' }).confidence).toBe('low');
    const input = workTypeInput({ title: 'T', data: { unspsc: ['43232107'], procurementCategory: 'GD, SRV', issuedBy: 'Ministry of Citizens\' Services' } });
    expect(input).toMatchObject({ codes: ['43232107'], procurementCategories: ['GD', 'SRV'] });
  });
  test('hint: field groups for the work type, none when the classification is low confidence', () => {
    for (const t of WORK_TYPES) expect(WORK_TYPE_FIELD_GROUPS[t].every(g => (FIELD_GROUPS as readonly string[]).includes(g))).toBe(true);
    // The registry's work_type options are exactly the classifier's types.
    expect(FIELD_REGISTRY_SEED.find(d => d.key === 'work_type')!.config.options).toEqual([...WORK_TYPES]);
    const hint = extractionHint(classifyWorkType({ title: 'Watermain construction', noticeType: 'Invitation to Tender' }))!;
    expect(hint).toMatchObject({ workType: 'construction', classifier: WORK_TYPE_VERSION, fieldGroups: WORK_TYPE_FIELD_GROUPS.construction });
    expect(extractionHint(classifyWorkType({ title: 'Annual report' }))).toBeNull();
  });
});

describe('requirement sieve and read policy', () => {
  test('requirement topics pass; title blocks and technical percentages do not', () => {
    expect(sieveText('The Contractor shall carry Commercial General Liability insurance of $5,000,000.').topics).toEqual(['insurance', 'currency amount']);
    expect(sieveText('A holdback of 10% of the contract price is retained.').topics).toEqual(['holdback', 'commercial percentage']);
    expect(sieveText('A mandatory site meeting is held at 10:00.').topics).toEqual(['mandatory', 'site meeting']);
    expect(sieveText('Liquidated damages of $500 per day; warranty two years; WorkSafeBC clearance; COR certificate.').topics).toEqual(['warranty', 'liquidated damages', 'WorkSafeBC or COR', 'licence or certification', 'currency amount']);
    expect(sieveText('Proponents describe similar projects and provide three client references.').topics).toEqual(['experience or references']);
    expect(sieveText('Evaluation criteria and weighting: price 30 points available.').topics).toContain('evaluation or weight');
    expect(sieveText('Bid security: a bid bond of 10% of the bid price; closing date December 2.').topics).toEqual(['bond or security', 'closing or deadline', 'commercial percentage']);
    expect(sieveText('DRAWING NO. C-213 PROJECT REFERENCE 211-09410 SCALE 1:500').pass).toBe(false);
    expect(sieveText('Compact the subgrade to 95% Standard Proctor density at 2% slope.').pass).toBe(false);
    expect(SIEVE_VERSION).toBe('requirement-sieve-v1');
  });
  test('notices, base documents, addenda and Q&A are always read in full; drawings and specs are skimmed', () => {
    const goods = { workType: 'goods' as const, confidence: 'high' as const };
    expect(readPolicy({ docRole: 'base', codePoints: 600_000, chunks: 51 })).toEqual({ mode: 'full', reason: 'base: always read in full' });
    for (const docRole of ['notice', 'addendum', 'qa']) expect(readPolicy({ docRole, codePoints: 500_000, chunks: 40 }).mode).toBe('full');
    expect(readPolicy({ docRole: 'drawing', codePoints: 40_000, chunks: 4 })).toEqual({ mode: 'skim', reason: 'drawing: keyword sieve' });
    expect(readPolicy({ docRole: 'specs', codePoints: 60_000, chunks: 6 }).mode).toBe('skim');
    expect(readPolicy({ docRole: 'specs', codePoints: 60_000, chunks: 6, workType: goods }).mode).toBe('full');
    expect(readPolicy({ docRole: 'specs', codePoints: 60_000, chunks: 6, workType: { ...goods, confidence: 'low' } }).mode).toBe('skim');
    expect(readPolicy({ docRole: 'drawing', codePoints: 4_000, chunks: 1 }).mode).toBe('full');
    expect(readPolicy({ docRole: 'contract_terms', codePoints: 96_000, chunks: 10 }).mode).toBe('full');
    expect(readPolicy({ docRole: 'appendix', codePoints: 300_000, chunks: 26 })).toMatchObject({ mode: 'skim', reason: 'appendix: very large document (300000 code points), keyword sieve' });
  });
});
