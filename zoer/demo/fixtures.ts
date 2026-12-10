/**
 * Fictional procurement data for the local demo (`bun run zoer:demo`). Every buyer, supplier, notice and document
 * here is invented: names say "Example", "Demo", "Sample" or "Fictional" so nobody mistakes them for real tenders.
 * Dates are offsets from the day the demo starts, so the lists always have notices closing today, this week, later
 * and in the past.
 */

export type DemoSource = 'bc-bid' | 'canadabuys' | 'bidsandtenders' | 'municipal-sites';

export interface DemoDocument {
  name: string;
  /** Extracted text. Lines shaped `Label: value` become facts and lines with "must"/"shall"/"should" become
   *  requirements when the demo pipeline runs (demo-model.ts). `{{close}}`-style tokens are replaced with dates. */
  text: string;
}

export interface DemoNotice {
  /** Short stable key; becomes part of the record id. */
  key: string;
  source: DemoSource;
  title: string;
  buyer: string;
  type: string;
  region: string;
  municipality?: string;
  regionalDistrict?: string;
  /** Days from today to the closing date; null when the notice has no fixed closing date. */
  closesIn: number | null;
  /** Local closing time (America/Vancouver), `HH:MM`. */
  closesAt?: string;
  /** Days from today the notice was published (negative = in the past). */
  publishedIn: number;
  status?: string;
  description: string;
  commodities?: string[];
  documents?: DemoDocument[];
  /** Documents listed on the notice that were not saved (shows the "missing files" state). */
  missingDocuments?: string[];
  contact?: { name: string; email: string; phone?: string };
  starred?: boolean;
  /** Run the demo extraction pipeline on this notice (needs documents). */
  extract?: boolean;
  /** Run the demo notice-only triage on this notice. */
  triage?: boolean;
}

export interface DemoAward {
  key: string;
  source: DemoSource;
  title: string;
  buyer: string;
  supplier: string;
  value: number;
  /** Days from today of the award date (negative). */
  awardedIn: number;
  type: string;
  region: string;
}

const PORTALS: Record<DemoSource, string> = {
  'bc-bid': 'https://bcbid.example.invalid',
  canadabuys: 'https://canadabuys.example.invalid',
  bidsandtenders: 'https://example-city.bidsandtenders.example.invalid',
  'municipal-sites': 'https://www.sample-valley-rd.example.invalid',
};
/** Links use the reserved `.invalid` top-level domain, so nothing in the demo can reach a real site. */
export const portalUrl = (source: DemoSource, path: string) => `${PORTALS[source]}/${path}`;

export const DEMO_COMPANY = 'Demo Facilities Co. (fictional)';

export const NOTICES: DemoNotice[] = [
  {
    key: 'water-main-phase-2', source: 'bidsandtenders', title: 'Water main replacement, Phase 2 (Elm Street to Oak Avenue)',
    buyer: 'Example City', type: 'Invitation to Tender', region: 'Example City', municipality: 'Example City', regionalDistrict: 'Sample Valley Regional District',
    closesIn: 8, closesAt: '14:00', publishedIn: -12, status: 'Open', starred: true, extract: true, triage: true,
    description: 'Example City invites tenders for the replacement of about 640 metres of 150 mm cast iron water main with PVC pipe, including services, hydrants and road restoration. This is fictional demo data.',
    commodities: ['Water and sewer main construction'],
    contact: { name: 'Pat Example', email: 'purchasing@example-city.example.invalid', phone: '555-0100' },
    documents: [
      { name: 'Invitation to Tender - Water Main Phase 2.pdf', text: `INVITATION TO TENDER (FICTIONAL DEMO DOCUMENT)
Example City - Water main replacement, Phase 2

Closing date: {{close+1}} at 2:00 PM Pacific Time
Questions deadline: {{close-5}}
Site meeting: Optional site meeting at the Elm Street works yard
Budget: $1,250,000 excluding GST
Contract term: 6 months from award
Holdback: 10%
Bid security: 10% of the tendered price
Pricing basis: Unit price
Trade agreements: CFTA; NWPTA
Evaluation: Price 70%; Relevant experience 20%; Schedule 10%
Submission portal: Example City bidding site (bids&tenders)

1. Eligibility
- Bidders must hold a valid business licence in Example City before contract award.
- Bidders must provide a WorkSafeBC clearance letter with the tender.
- The contractor must hold a current Certificate of Recognition (COR) or equivalent safety program.

2. Experience
- Bidders must describe at least three similar water main projects completed in the last five years.
- The site superintendent must have at least five years of experience on municipal underground works.

3. Insurance
- The contractor must carry commercial general liability insurance of not less than $5,000,000 per occurrence.
- The contractor should carry pollution liability insurance of $2,000,000.

4. Schedule
- Work must be substantially complete within 90 days of the start date.
` },
      { name: 'Instructions to Bidders - Water Main Phase 2.pdf', text: `INSTRUCTIONS TO BIDDERS (FICTIONAL DEMO DOCUMENT)

Questions deadline: {{close-4}}
Commercial general liability: $5,000,000 per occurrence
Work location: Elm Street to Oak Avenue, Example City

- Tenders must be submitted through the City's bidding site; emailed tenders will not be accepted.
- Each tender must include a completed Form of Tender and a signed Schedule of Prices.
- Bidders should attend the optional site meeting.
` },
    ],
    missingDocuments: ['Drawings - Water Main Phase 2.pdf'],
  },
  {
    key: 'janitorial-2027', source: 'bc-bid', title: 'Janitorial services for three demo clinics',
    buyer: 'Demo Health Authority', type: 'Request for Proposals', region: 'Northern Demo Region', municipality: 'Exampleville',
    closesIn: 3, closesAt: '14:00', publishedIn: -20, status: 'Open', extract: true, triage: true,
    description: 'Demo Health Authority requests proposals for daily janitorial services at three fictional community clinics in Exampleville. Demo data only.',
    commodities: ['Janitorial services', 'Building cleaning'],
    contact: { name: 'Sam Demo', email: 'procurement@demo-health.example.invalid' },
    documents: [
      { name: 'RFP - Janitorial Services.pdf', text: `REQUEST FOR PROPOSALS (FICTIONAL DEMO DOCUMENT)
Demo Health Authority - Janitorial services for three clinics

Closing date: {{close}} at 2:00 PM Pacific Time
Questions deadline: {{close-6}}
Contract term: 3 years
Extension options: two additional 1-year periods
Price weight: 40%
Evaluation: Price 40%; Methodology 35%; Experience 25%
WorkSafeBC clearance: Required before contract award
Submission portal: BC Bid (demo)

- Proponents must have at least three years of experience cleaning health care facilities.
- Proponents must provide three references from clients of similar size.
- Cleaning staff must complete infection prevention training before starting work.
- Proponents must carry commercial general liability insurance of $3,000,000.
- Proponents should describe their approach to green cleaning products.
` },
    ],
  },
  {
    key: 'network-refresh', source: 'canadabuys', title: 'Network switching refresh for regional offices',
    buyer: 'Fictional Department of Demonstration Services', type: 'Request for Proposal', region: 'British Columbia',
    closesIn: 0, closesAt: '14:00', publishedIn: -30, status: 'Open', extract: true, triage: true,
    description: 'Supply, installation and three years of support for network switches at six fictional regional offices. Demo data, not a real requirement.',
    commodities: ['Network equipment', 'IT support services'],
    documents: [
      { name: 'Statement of Work - Network Refresh.pdf', text: `STATEMENT OF WORK (FICTIONAL DEMO DOCUMENT)

Closing date: {{close}} at 2:00 PM Pacific Time
Estimated value: $480,000 to $620,000 including taxes
Contract term: 3 years
Trade agreements: CFTA; CETA
Work location: Six regional offices in British Columbia

- The contractor must supply switches that support IEEE 802.3bt power over Ethernet.
- The contractor must provide on-site installation outside business hours.
- The contractor must hold a valid security clearance at the Designated Organization Screening level.
- Bidders should propose a migration plan with no more than four hours of downtime per office.
` },
    ],
  },
  { key: 'snow-removal', source: 'municipal-sites', title: 'Snow removal and sanding, rural roads (2026-2027 season)', buyer: 'Sample Valley Regional District', type: 'Request for Quotation', region: 'Sample Valley Regional District', regionalDistrict: 'Sample Valley Regional District', closesIn: 1, closesAt: '11:00', publishedIn: -9, status: 'Open', triage: true,
    description: 'Seasonal snow removal and sanding on 42 km of fictional rural roads. Demo data.', commodities: ['Snow removal'],
    documents: [{ name: 'RFQ - Snow Removal.pdf', text: 'REQUEST FOR QUOTATION (FICTIONAL DEMO DOCUMENT)\nSnow removal and sanding for the 2026-2027 season.\n\n- Contractors must have equipment available within two hours of a call-out.\n' }] },
  { key: 'library-roof', source: 'bidsandtenders', title: 'Library roof replacement', buyer: 'Example City', type: 'Invitation to Tender', region: 'Example City', municipality: 'Example City', closesIn: 5, closesAt: '14:00', publishedIn: -14, status: 'Open', triage: true,
    description: 'Removal and replacement of the low-slope roof on the fictional Example City Central Library.', commodities: ['Roofing'] },
  { key: 'transit-shelters', source: 'bc-bid', title: 'Bus shelter cleaning and minor repairs', buyer: 'Demo Transit Authority', type: 'Invitation to Quote', region: 'Lower Demo Mainland', closesIn: 6, closesAt: '14:00', publishedIn: -7, status: 'Open', starred: true,
    description: 'Weekly cleaning and minor repairs of 120 fictional bus shelters.', commodities: ['Cleaning services'] },
  { key: 'park-washrooms', source: 'municipal-sites', title: 'Park washroom building, design-build', buyer: 'Placeholder Parks Board', type: 'Request for Proposals', region: 'Sample Valley Regional District', regionalDistrict: 'Sample Valley Regional District', closesIn: 13, closesAt: '15:00', publishedIn: -4, status: 'Open',
    description: 'Design-build of a two-stall accessible washroom building at a fictional park.', commodities: ['Building construction'] },
  { key: 'school-hvac', source: 'bc-bid', title: 'HVAC controls upgrade at two elementary schools', buyer: 'Fictional School District No. 99', type: 'Invitation to Tender', region: 'Northern Demo Region', closesIn: 17, closesAt: '14:00', publishedIn: -3, status: 'Open', triage: true,
    description: 'Upgrade of building automation and HVAC controls at two fictional elementary schools.', commodities: ['HVAC services'] },
  { key: 'translation-services', source: 'canadabuys', title: 'Translation services standing offer (English-French)', buyer: 'Fictional Department of Demonstration Services', type: 'Request for Standing Offer', region: 'National', closesIn: 24, closesAt: '14:00', publishedIn: -2, status: 'Open',
    description: 'Standing offer for document translation between English and French. Demo data.', commodities: ['Translation services'] },
  { key: 'arena-ice-plant', source: 'bidsandtenders', title: 'Arena ice plant chiller replacement', buyer: 'Exampleville', type: 'Invitation to Tender', region: 'Exampleville', municipality: 'Exampleville', closesIn: 31, closesAt: '14:00', publishedIn: -1, status: 'Open',
    description: 'Replacement of the ammonia chiller at the fictional Exampleville arena.', commodities: ['Refrigeration equipment'] },
  { key: 'gis-consulting', source: 'bc-bid', title: 'GIS data migration consulting', buyer: 'Demo Ministry of Roads (fictional)', type: 'Request for Proposals', region: 'Province-wide', closesIn: 10, closesAt: '14:00', publishedIn: -8, status: 'Open',
    description: 'Consulting services to migrate a fictional road inventory into a new GIS platform.', commodities: ['IT consulting'] },
  { key: 'fleet-tires', source: 'canadabuys', title: 'Fleet tires and seasonal changeovers', buyer: 'Demo Harbour Authority', type: 'Request for Quotation', region: 'British Columbia', closesIn: 2, closesAt: '13:00', publishedIn: -10, status: 'Open',
    description: 'Supply of tires and seasonal changeovers for 35 fictional light-duty vehicles.', commodities: ['Tires'] },
  { key: 'trail-bridge', source: 'municipal-sites', title: 'Pedestrian trail bridge inspection', buyer: 'Sample Valley Regional District', type: 'Request for Quotation', region: 'Sample Valley Regional District', regionalDistrict: 'Sample Valley Regional District', closesIn: 4, closesAt: '16:00', publishedIn: -6, status: 'Open',
    description: 'Condition inspection of four fictional pedestrian trail bridges.', commodities: ['Engineering services'] },
  { key: 'community-garden', source: 'bidsandtenders', title: 'Community garden irrigation', buyer: 'Exampleville', type: 'Request for Quotation', region: 'Exampleville', municipality: 'Exampleville', closesIn: null, publishedIn: -5, status: 'Open',
    description: 'Drip irrigation for a fictional community garden. Closing date to be announced.', commodities: ['Irrigation'] },
  { key: 'office-furniture', source: 'bc-bid', title: 'Office furniture supply and installation', buyer: 'Demo Health Authority', type: 'Invitation to Quote', region: 'Northern Demo Region', closesIn: -2, closesAt: '14:00', publishedIn: -25, status: 'Closed',
    description: 'Supply and installation of desks and chairs for a fictional administration office.', commodities: ['Office furniture'] },
  { key: 'paving-2026', source: 'bidsandtenders', title: '2026 paving program', buyer: 'Example City', type: 'Invitation to Tender', region: 'Example City', municipality: 'Example City', closesIn: -40, closesAt: '14:00', publishedIn: -70, status: 'Awarded',
    description: 'Asphalt paving of nine fictional streets.', commodities: ['Paving'] },
  { key: 'wastewater-study', source: 'municipal-sites', title: 'Wastewater treatment capacity study', buyer: 'Sample Valley Regional District', type: 'Request for Proposals', region: 'Sample Valley Regional District', regionalDistrict: 'Sample Valley Regional District', closesIn: -12, closesAt: '14:00', publishedIn: -45, status: 'Closed',
    description: 'Engineering study of fictional wastewater plant capacity.', commodities: ['Engineering services'] },
  { key: 'security-guards', source: 'canadabuys', title: 'Security guard services, demo warehouse', buyer: 'Demo Harbour Authority', type: 'Request for Proposal', region: 'British Columbia', closesIn: -5, closesAt: '14:00', publishedIn: -35, status: 'Closed',
    description: 'Overnight security guard services at a fictional warehouse.', commodities: ['Security services'] },
  { key: 'playground', source: 'bc-bid', title: 'Playground equipment replacement', buyer: 'Placeholder Parks Board', type: 'Request for Proposals', region: 'Lower Demo Mainland', closesIn: 20, closesAt: '14:00', publishedIn: -2, status: 'Open',
    description: 'Removal of old play structures and supply of new equipment at a fictional park.', commodities: ['Playground equipment'] },
  { key: 'fire-hall-generator', source: 'bidsandtenders', title: 'Fire hall standby generator', buyer: 'Exampleville', type: 'Invitation to Tender', region: 'Exampleville', municipality: 'Exampleville', closesIn: 0, closesAt: '16:00', publishedIn: -18, status: 'Open',
    description: 'Supply and installation of a 150 kW standby generator at a fictional fire hall.', commodities: ['Generators'] },
  { key: 'it-helpdesk', source: 'canadabuys', title: 'IT help desk support services', buyer: 'Fictional Department of Demonstration Services', type: 'Request for Proposal', region: 'National', closesIn: 38, closesAt: '14:00', publishedIn: -1, status: 'Open',
    description: 'Tier 1 and tier 2 help desk services for a fictional department.', commodities: ['IT support services'] },
  { key: 'landfill-cover', source: 'municipal-sites', title: 'Landfill daily cover material', buyer: 'Sample Valley Regional District', type: 'Request for Quotation', region: 'Sample Valley Regional District', regionalDistrict: 'Sample Valley Regional District', closesIn: 9, closesAt: '14:00', publishedIn: -3, status: 'Open',
    description: 'Supply of daily cover material for a fictional landfill.', commodities: ['Aggregates'] },
  { key: 'lab-equipment', source: 'bc-bid', title: 'Laboratory refrigerators', buyer: 'Demo Health Authority', type: 'Invitation to Quote', region: 'Northern Demo Region', closesIn: 15, closesAt: '14:00', publishedIn: -4, status: 'Open',
    description: 'Supply of six laboratory refrigerators for fictional clinics.', commodities: ['Laboratory equipment'] },
  { key: 'street-lights', source: 'bidsandtenders', title: 'LED street light conversion', buyer: 'Example City', type: 'Request for Proposals', region: 'Example City', municipality: 'Example City', closesIn: -1, closesAt: '14:00', publishedIn: -28, status: 'Closed',
    description: 'Conversion of 900 fictional street lights to LED.', commodities: ['Lighting'] },
  { key: 'boat-launch', source: 'municipal-sites', title: 'Boat launch dredging', buyer: 'Placeholder Parks Board', type: 'Invitation to Tender', region: 'Sample Valley Regional District', closesIn: 27, closesAt: '14:00', publishedIn: -2, status: 'Open',
    description: 'Dredging at a fictional lakeside boat launch.', commodities: ['Dredging'] },
];

export const AWARDS: DemoAward[] = [
  { key: 'paving-2026', source: 'bidsandtenders', title: '2026 paving program', buyer: 'Example City', supplier: 'Sample Paving Ltd. (fictional)', value: 1840000, awardedIn: -30, type: 'Invitation to Tender', region: 'Example City' },
  { key: 'paving-2025', source: 'bidsandtenders', title: '2025 paving program', buyer: 'Example City', supplier: 'Sample Paving Ltd. (fictional)', value: 1650000, awardedIn: -390, type: 'Invitation to Tender', region: 'Example City' },
  { key: 'janitorial-2023', source: 'bc-bid', title: 'Janitorial services for demo clinics (2023)', buyer: 'Demo Health Authority', supplier: 'Placeholder Cleaning Inc. (fictional)', value: 412000, awardedIn: -1080, type: 'Request for Proposals', region: 'Northern Demo Region' },
  { key: 'network-2021', source: 'canadabuys', title: 'Network equipment and support (2021)', buyer: 'Fictional Department of Demonstration Services', supplier: 'Example Networks Corp. (fictional)', value: 530000, awardedIn: -1500, type: 'Request for Proposal', region: 'British Columbia' },
  { key: 'snow-2025', source: 'municipal-sites', title: 'Snow removal, rural roads (2025-2026 season)', buyer: 'Sample Valley Regional District', supplier: 'Demo Contracting (fictional)', value: 96000, awardedIn: -300, type: 'Request for Quotation', region: 'Sample Valley Regional District' },
  { key: 'roof-2024', source: 'bidsandtenders', title: 'Fire hall roof repair', buyer: 'Exampleville', supplier: 'Example Roofing Ltd. (fictional)', value: 148500, awardedIn: -520, type: 'Invitation to Tender', region: 'Exampleville' },
  { key: 'security-2024', source: 'canadabuys', title: 'Security guard services (2024)', buyer: 'Demo Harbour Authority', supplier: 'Placeholder Security Ltd. (fictional)', value: 275000, awardedIn: -700, type: 'Request for Proposal', region: 'British Columbia' },
  { key: 'gis-2022', source: 'bc-bid', title: 'Road inventory GIS support', buyer: 'Demo Ministry of Roads (fictional)', supplier: 'Sample Geomatics Inc. (fictional)', value: 210000, awardedIn: -1300, type: 'Request for Proposals', region: 'Province-wide' },
];
