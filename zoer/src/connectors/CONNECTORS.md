# BC sources beyond BC Bid: shared contract

Binding for the `feat/bc-municipal-sources` work. Change it only by agreement; record changes at the bottom.

## 1. Zoer host: `networkSession` (zoer repo)

Today `network.fetch` for a `local_write` action allows GET/HEAD only, drops array headers (so `set-cookie`),
accepts only `accept, content-type, user-agent, if-none-match, idempotency-key`, and does not follow redirects.
bids&tenders needs: GET the listing page (sets an HttpOnly anti-forgery cookie, page holds the form token),
then POST `application/x-www-form-urlencoded` to `/Module/Tenders/en/Tender/Search/<NodeId>?…` with that cookie.

New optional action field, validated in `integration-contracts.ts`:

```json
"networkSession": { "cookies": "run", "formPost": true }
```

- Only on actions that declare `network-egress`; `effect` must be `read` or `local_write`.
- `cookies: "run"`: the host keeps a cookie jar for the life of one run, keyed by exact hostname
  (allowlisted hosts only). It stores `Set-Cookie` from responses and sends matching cookies on later
  requests to the same host. Cookie values and `set-cookie` headers are never returned to the worker.
- `formPost: true`: POST is allowed for this action only with `content-type: application/x-www-form-urlencoded`
  (body ≤ 1 MiB, existing secret-leak check still applies). Every other rule is unchanged: allowlist,
  DNS pinning, size and request budgets, no redirects.
- The upgrade plan reports the field being added or changed, like `addedNetworkHosts`.
- Schedules keep working (local_write, approval not `always`).

## 2. Connector interface (files repo)

`zoer/src/connectors/types.ts`. One file per platform in `zoer/src/connectors/<id>.ts`, registered in
`zoer/src/connectors/index.ts` (`CONNECTORS: SourceConnector[]`). Portal lists that the UI also needs live in
`zoer/dashboard/procurement/` (bids&tenders: `portals.ts`). Connectors are pure apart from the `NetFetch` they
receive, and are tested with saved fixtures in `tests/fixtures/<id>/` (no live network in tests).

Every manifest `networkAllowlist` entry for a connector is listed in its portals' `host`. A test checks that
every connector host is in the manifest (the allowlist max is 64 hosts).

## 3. Opportunity record contract (all new sources)

Catalog row `{ id: 'opportunity:' + sourceKey, kind: 'opportunity', title: description, data }` where `data` has:

| field | meaning |
|---|---|
| `sourceId` | connector id, e.g. `bidsandtenders` |
| `sourceKey`, `processId`, `opportunityId` | `<sourceId>:<portalId>:<portal's own notice id>`; never changes |
| `portalId` | portal id |
| `externalId` | the notice number people see (e.g. `4318`), else the portal id of the notice |
| `description` | title as published |
| `descriptionText` / `sourceDescriptionText` | plain text from the source description (HTML → text, entities decoded) |
| `issuedBy` | the buyer (portal label unless the notice names another buyer) |
| `status` | source status text, e.g. `Open` |
| `type` | notice type if published |
| `closingDate` | source closing text exactly as shown (e.g. `Wed Oct 7, 2026 3:00 PM (PDT)`) |
| `closingAt` | ISO instant with offset when the source gives a time and zone we can verify; otherwise the closing **date** alone (`YYYY-MM-DD`, read as "time unverified" by the deadline logic) when the date is unambiguous; omitted when neither |
| `publishedAt` | ISO instant/date if published |
| `detailUrl` | https link a person can open; `sourceUrl` = the listing page |
| `region` | municipality, else regional district, else source region text |
| `place` | `Place` (types.ts) |
| `contacts` | `NoticeContact[]` when published |
| `sourceFields` | `[{label, value}]` of published fields worth showing |
| `documentsCount`, `addendaCount` | counts the listing reports (not downloaded files) |
| `sourceRetrievedAt` | when this run fetched the listing |
| `rawSourceData` | the source row (JSON-safe, ≤ 250 kB record limit overall) |
| `searchText` | joined searchable text |
| `attachments`, `addenda`, `detailFields`, `commodities` | `[]` unless captured |

Merging keeps `starred`, `attachments`, `addenda`, `detailFields`, `descriptionText` enrichment exactly like
`preserveCanadaBuysEnrichment`. A notice missing from a later listing is kept; missing is not proof of closure.

bids&tenders timing: the JSON `DateClosing` `/Date(ms)/` value is **not** a true UTC instant (Nanaimo 4318:
`1791399600000` = 19:00Z while the page says `Wed Oct 7, 2026 3:00 PM` with `TimeZoneLabel " (PDT)"`, i.e. 22:00Z).
Build `closingAt` from `DateClosingDisplay` + `TimeZoneLabel` (PDT → -07:00, PST → -08:00, MDT/MST for
Fort St. John if it shows them); if they cannot be parsed, keep `closingDate` text and omit `closingAt`.

BC Bid and CanadaBuys records gain `place` and `contacts` (enrichment stream) without changing their keys.

## 4. Collection

`procurement.collect` input: `{ sourceId: 'all' | 'canadabuys' | <connector id>, mode?: 'resume' | 'restart', maxBatches?, portals?: string[] }`
(`portals` defaults to every portal of the connector; `maxBatches` is CanadaBuys only: that many batches in one step,
omitted = the whole daily file across steps). Since 0.34 it is a Zoer resumable action (one portal or CanadaBuys pass
per step, lock `sourceId` in group `collect`); see Changes, 2026-10-04 (shared services). Workspace state key per source:
`procurement:source:<sourceId>:collection`:

```ts
{ version: 1, sourceId, status: 'running' | 'complete' | 'incomplete' | 'failed' | 'paused',
  ownerRunId, leaseUntil, lastAttemptedAt, lastSuccessAt, error: { code, message, at } | null,
  portals: Record<portalId, { status: 'complete' | 'failed' | 'not-run', retrievedAt, recordCount, totalReported?,
    lastSuccessAt?, error?: { code, message } }> }
```

One portal failing marks that portal `failed` and the source `incomplete`; other portals still save. CanadaBuys
keeps its existing key/shape (`COLLECTION_KEY`) and gains nothing here.

## 5. Shared UI rules

- Phone first: works at 390×844 with no horizontal page scroll; touch targets ≥ 44px; filters and forms open as
  `Modal mobileSheet`; long tables become stacked cards or scroll inside `.rw-table-wrap`.
- Desktop ≥ 1024px: use width (split panes, multi-column cards) rather than stretching one column.
- Reuse `@zoer/plugin-ui/controls` (`Btn`, `Select`, `Modal`), existing `pc-*`/`rw-*` classes and CSS tokens.
- Honest states: loading, error and unknown are shown as such and never as zero.

## 6. Award sources (`awards.collect`, 0.46)

Award collectors are not `SourceConnector`s (those return opportunities). They live in `zoer/src/award-sources/<id>.ts`
(pure parsing over CSV text or `NetFetch` responses, tested with fixtures in `tests/fixtures/canadabuys-awards/` and
`tests/fixtures/bidsandtenders/*awarded*`), run by `zoer/src/award-collection.ts`, and save through
`saveCatalogDocument` with `scope: 'source-collection'` (shared identity `<sourceId>:award-v2:id:<sourceAwardId>`,
money parsing, buyer mapping, unchanged-record skip; no whole-inventory scan, since every row carries its own source ID).
They use hosts already in the allowlist: `canadabuys.canada.ca`, the bids&tenders portal hosts and (0.47) the municipal-sites
hosts of the regional districts that publish results.

Input `{ sourceId: 'all' | 'canadabuys' | 'bidsandtenders' | 'municipal-sites', mode?, fiscalYears?, datasets?, bcMatch?, portals?, since? }`;
options that do not apply to the source are refused (`portals` names bids&tenders portals or, for `municipal-sites`, the
sites `rdck`, `rdbn`, `tnrd`; `since` is bids&tenders only). `all` runs CanadaBuys, bids&tenders, then municipal-sites. Resumable, lock `sourceId` in group `awards`. State per source under
`procurement:awards:<sourceId>:collection`: `{ version: 1, sourceId, status, ownerRunId, leaseUntil, lastAttemptedAt,
lastSuccessAt, error, units: Record<fiscalYear | portalId, unit> }`. A unit's cursor is committed with its awards.

**CanadaBuys** (`sourceId` `canadabuys`; Open Government Licence – Canada):
- Only the published open-data files under `https://canadabuys.canada.ca/opendata/pub/` are read:
  `<FY>-awardNotice-avisAttribution.csv` (from 2022-2023) and `<FY>-contractHistory-contratsOctroyes.csv` (from
  2009-2010), the current fiscal year by default. Notice pages are never fetched (`sourceUrl` links a person to
  `/en/tender-opportunities/award-notice/<reference>` for reference shapes that resolve).
- **robots.txt:** since November 2026 `canadabuys.canada.ca/robots.txt` ends with `User-agent: *` / `Disallow: /`
  (only named search engines are allowed, and even they are disallowed from `/en/tender-opportunities/award-notice/*`).
  The plugin's `crawlPolicy` default is `robots: "off"` (2026-10-04 user decision), so the open-data files are still
  fetched, as the open-tender CSV import has been. Whether to keep that exception for this host is the maintainer's call.
- One HEAD and one download per file per run (`src/open-data-file.ts`). A file over 20 MiB (Zoer's
  `maxNetworkResponseBytes` ceiling) is read with `Range` requests of 8 MiB, up to 48 MiB. Every part must carry the
  same total and `ETag`; a file replaced between parts is retried later, never saved mixed. A larger file, or one on an
  older Zoer that does not send `Range`, is `too_large` and not read. On 2026-12-25 five files were over 20 MiB: the
  2026-2027 (21.7 MB), 2025-2026 and 2024-2025 award notices and the 2023-2024 and 2022-2023 contract histories.
- All batches of a fiscal year are saved in the step that downloaded its files. If the step deadline comes first the year
  is `incomplete` (`time_budget`) and the next run continues from the same checksummed files (`receipt`, `offset`).
- One record per reference (award-notice and contract-history rows of one reference are combined; latest amendment wins
  for value and term). BC filter `bcMatch` (default all three): `delivery` (a region of delivery that is BC or a BC city
  in CanadaBuys' list), `buyer` (contracting entity or end-user address in BC), `supplier` (supplier province or V postal
  code). Each record keeps `bcMatch`. `*Canada` (nationwide) is not BC. Contact columns are never copied.
- Term: `contractStart`, `contractEnd` (`YYYY-MM-DD`); end years from 2090 are `contractEndPlaceholder` with
  `contractEndRaw`; `contractCancelled` (award status Cancelled), `contractTerminated` (latest amendment Termination).

**bids&tenders** (`sourceId` `bidsandtenders`, every portal in `portals.ts`):
- The open-notice session search with `status=Awarded` (newest closing first, 100 a page) lists awarded notices without
  awardee or value; the public notice page has `Bid Awarded Date`, `Duration in months` and the `Awarded` Ext.NET store
  (`CompanyName`, address, `Value`, and the vendor's `PrimaryContact`/`Email`, which are not saved). `Value` was blank on
  every notice checked on 2026-11-28. Plan takers are not saved.
- At most 60 requests per step; a step that stops mid-page saves `cursor: { start, skip }` with its awards. Notices whose
  award is already saved are not read again unless `mode: 'restart'` (a refresh pass). A page that cannot be read is
  retried on the next pass (`details_failed`). `since` skips notices that closed before a date.
- One award per awardee (`sourceAwardId` `<portal>:<notice id>:<n>`); a notice that names no awardee is saved once with
  no supplier (`awardeePublished: false`). `opportunityId` is the notice's opportunity `sourceKey`, so Zoer links the
  award to the saved notice's documents. No start or end date is published: `contractEndEstimate` = award date +
  duration months, shown as an estimate.

**Local government websites** (`sourceId` `municipal-sites`, `award-sources/municipal-sites.ts`; portals whose `SitePortal.awards`
is set): one GET of the site's bids page per run (the page `procurement.collect` also reads), every award on it saved, unchanged
awards skipped by the catalog. `sourceAwardId` `<site>:<notice id>`; `opportunityId` is the notice's opportunity sourceKey
(`municipal-sites:<site>:<notice id>`) where the site lists the notice, so award and notice are linked. No award dates are published.
- RDCK: the Builders Lien Act table (Project Name, Awarded to, Contract Amount (excl. GST), Board Resolution, Substantial Completion
  Date, notice PDF named `PRJ…`): `valueBasis: 'excluding GST'`, `contractEnd` = substantial completion date with
  `contractEndBasis: 'substantial-completion'`, `boardResolution`. A page without the table is `source_layout`, not zero awards.
- RDBN: rows whose Awarded cell names an awardee: `contractValueText` only for a whole amount (`$357,960 excluding tax` →
  `valueBasis: 'excluding tax'`); a unit price (`$192.90/MT`) stays in `sourceFields`. "Not Awarded", "Sold …" and "Not Applicable"
  are not awards.
- TNRD: notices of intent to award in the Open list, supplier from the title: `awardIntent: true`, `sourceStatus: 'Notice of intent
  to award'`, `challengeDeadlineAt`, `justification` = the "Rationale for Direct Award" paragraph, `bcBidProcessId`. Amounts in the
  notice prose are not parsed.

## Changes

- 2026-10-03: initial contract.
- 2026-10-03 (bids&tenders connector, `feat/bcsrc-bidsandtenders`):
  - `NetFetch` over Zoer: `zoer/src/connector-collection.ts#hostNetFetch` sends `{ url, method, headers, bodyBase64 }`;
    `form` becomes a `URLSearchParams` body with `content-type: application/x-www-form-urlencoded`; `user-agent` is
    `ZoerProcurement/0.32`; bodies are decoded as strict UTF-8 (`source_encoding` otherwise). Connectors never set headers.
  - Portal failures: throw `ConnectorError(code, message)` from `zoer/src/connectors/errors.ts` (`httpFailure()` maps
    403/429/other). Codes used: `source_http_error`, `source_forbidden`, `source_rate_limited`, `source_layout`,
    `source_schema`, `source_session`, `source_encoding`, `connector_invalid`; anything without a code is `portal_failed`.
    A pause error or an exhausted request budget must be rethrown, never turned into a warning.
  - §4 state additions: source `attempt: { startedAt, portals, open }`. `resume` continues an attempt that is still
    `open` (paused, crashed or stopped by the 7.5-minute soft time limit) for the same portal set within 6 hours and skips
    portals already saved in it; otherwise every selected portal is fetched. Source `error.code`: `time_budget`,
    `portals_failed`, `portals_incomplete`, or the run-level code. Portal entries add `attemptStartedAt`, `attemptedAt`,
    `warnings` (≤ 10) and `excluded`, and a fourth status `incomplete` (records saved, but fewer than `totalReported` or
    some over 250 kB). A failed portal keeps its previous `retrievedAt`, `recordCount` and `lastSuccessAt`.
  - Merge: `descriptionText` is kept from the saved record only when it differs from the saved `sourceDescriptionText`
    (i.e. it was enriched), so unenriched text follows the source. A saved `place` whose `method` is not `portal` is kept.
    `contacts` is never written by a listing connector that has none, so enrichment's contacts survive.
  - Records may carry `category`/`sourceCategory` (bids&tenders "Bid Classification") and `noticePageRetrievedAt`.
    `publishedAt` is a date (`YYYY-MM-DD`) when the source prints a published time without a zone.
  - bids&tenders notice pages (`/Module/Tenders/en/Tender/Detail/<Id>`) answer 200 to a fresh browser without the
    session (checked on six portals), so `detailUrl` is that page; unknown ids 302 to the module root.
  - bids&tenders sets its cookies with `domain=bidsandtenders.ca`; the host jar must store a parent-domain cookie
    host-only for the requesting host (the networkSession branch does).
  - `connectorCollectionKey(sourceId)` in `dashboard/procurement/source-adapters.ts` gives the §4 state key for the UI.
- 2026-10-03 (Sources page, schedules and Home "Today", `feat/bcsrc-sources-home`) — **proposal, UI side only**:
  - Zoer keeps **one schedule row per action** (`plugin-schedules.ts` replaces the row keyed by `pluginId`+`actionId`),
    so `procurement.collect` can be scheduled for CanadaBuys *or* bids&tenders, not both with different inputs. Proposed
    input `sourceId: 'all'` (owner: collection stream): one run collects CanadaBuys and then every connector in
    `CONNECTORS`, each under its own §4 state key and lease, in a fixed order; `mode` applies per source, with
    CanadaBuys using "resume if the checksum matches, else restart" (plain `resume` fails once the daily file changes,
    and any failed run turns the schedule off). A source that fails is recorded in its own state and does **not**
    fail the run (only pause errors, conflicts or an exhausted budget do), otherwise one bad source stops every
    scheduled collection. `maxNetworkRequests` must cover the sum (CanadaBuys 1 + connectors' `requestsPerPortal` ×
    portals) and the run keeps the existing soft time limit, leaving later sources `paused` for the next run.
  - Until then the UI schedules one source at a time: CanadaBuys with `{ sourceId: 'canadabuys', mode: 'restart',
    maxBatches: 20 }`, a connector with `{ sourceId }`. It says which source holds the schedule and that turning one
    on replaces the other. `COLLECT_ALL_SUPPORTED` in `dashboard/procurement/source-overview.ts` switches the UI to
    `sourceId: 'all'`.
  - Home "Today" counts a notice as new when every `record_history` row for its `sourceKey` belongs to collection runs
    after the reader's last visit. Collectors must keep writing one history row per saved record per run (as
    `connector-collection.ts` and CanadaBuys do) with `id = sourceKey`.
  - `link-sources.ts` (`LINK_SOURCES: LinkSource[]`, `{ id, label, url, region?, reason? }`) is read by the Sources
    page "Check these yourself" card; it ships empty here.
- 2026-10-03 (coordinator, after `feat/bcsrc-other-sources`): `closingAt` may be a bare date (`YYYY-MM-DD`) when a source
  prints a closing time without a zone or only a date. `deadlineState` treats date precision as "time unverified", so
  such notices still sort and filter; an offset is never invented. Sources that print no status get `status` derived
  only from a verified `closingAt` (`statusDerivedFrom: 'closingAt'`), else `Unknown`.
- 2026-10-03 (`sourceId: 'all'`, `feat/bcsrc-polish`) — the proposal above, implemented in
  `connector-collection.ts#collectAllSources`:
  - Order: CanadaBuys, then `CONNECTORS` in registry order, each under its own state key and lease. Input
    `{ sourceId: 'all', mode?, maxBatches? }` (`portals` is rejected); `mode` applies to every source; CanadaBuys uses
    `maxBatches` (default 20) and "resume the same checksummed file, else restart" (`restartOnChange`).
  - Time: one 10-minute action timeout for everything. No CanadaBuys batch starts after 4 minutes (its cursor waits for
    the next run, status `paused`); no connector or portal starts after 7.5 minutes from the run start (a connector not
    reached is reported `not-run`; a connector stopped part-way is `incomplete`/`time_budget` and resumes). bids&tenders
    takes about 2 minutes for 25 portals. municipal-sites (12 sites, ≤31 plain GETs each, no delay between requests in
    the code as merged) runs after it; were a politeness delay added (2.5 s × 372 requests ≈ 15 min), the soft limit
    would stop it between sites (one site ≤ ~80 s, inside the 10-minute timeout) with its attempt open, and the next
    run within 6 hours continues the remaining sites. Order is fixed, so a connector late in the list is the one cut
    short when the run is long; reorder or shorten if that becomes routine.
  - Budget: manifest `maxNetworkRequests` ≥ 1 (CanadaBuys) + Σ `requestsPerPortal × portals` (1223 = 1 + 25×34 +
    12×31 with municipal-sites); a test enforces it, so
    a new connector must raise it. A spent budget (`network_limit`) now ends a connector run (source error code
    `network_budget`) instead of failing every remaining portal one by one; in `all` it ends the run.
  - Failure: a source that throws or whose every portal failed is `failed` in the output and in its own state, and the
    others still run. A pause or spent budget is rethrown. The run fails (and Zoer turns the schedule off) only when
    every source that ran failed; a source busy with another run is `busy`, not failed. Output:
    `{ sourceId: 'all', status, startedAt, finishedAt, summary: { total, complete, partial, paused, failedSources, busy,
    notRun }, sources: [{ sourceId, outcome, status?, error?, portals? }] }` — deliberately no top-level `failed`, which
    Zoer reads as failed records and would stop the schedule.
  - UI: `COLLECT_ALL_SUPPORTED = true`; every Schedule button on the Sources page schedules `{ sourceId: 'all' }`.
    Per-source manual Collect is unchanged.
- 2026-10-03 (browser-collected sites, `feat/bcsrc-browser-sources`):
  - New source `browser-sites` (sourceKey `browser-sites:<siteId>:<notice id>`), collected by its own action
    `procurement.collect.browser` (`browser-session`, `local_write`, input `{ sourceId: 'browser-sites', sites?: string[] }`)
    through the person's Zoer browser profile, for sites that block plain HTTP (CivicInfo BC, Kelowna, West Vancouver,
    RDKB, YVR, Port of Vancouver, Cranbrook) or ask for slow pacing (Chilliwack, Whistler, BC Ferries). It is **not** in
    `CONNECTORS`, so `sourceId: 'all'` (plain HTTP) never runs it; `procurement.collect` rejects `browser-sites`.
  - §4 state under `procurement:source:browser-sites:collection` (same shape, written by `collectConnectorSource` with
    `options.connector`). **Portal status `waiting`** (new): a person must act first (a browser check, or Zoer's browser
    under the person's control); earlier counts and `lastSuccessAt` are kept as for `failed`. A site skipped on purpose is
    `not-run` with `error.code: 'outside_visit_window'` (robots Visit-time). Source `error.code` adds `waiting_for_user`
    and `portals_skipped`; `time_budget` now counts only portals the attempt never reached. `ConnectorError` takes an
    optional third argument `portalStatus` (`'waiting' | 'not-run'`). The state also carries
    `browser: { pacing: Record<host, ISO>, robots: Record<host, { checkedAt, status: 'ok' | 'missing', text? }> }`.
  - robots.txt is read through the browser per host (kept 24 h) and obeyed: a disallowed listing is never loaded
    (`robots_disallowed`), unreadable robots means not collected (`robots_unreadable`), a check on robots.txt is `waiting`.
    Page loads per host are spaced by max(site floor, Crawl-delay, Request-rate) across runs; Visit-time is checked
    before any load and again after a pacing wait. Group selection: `ZoerProcurement`, else `*`.
  - A check page (title/markup/short text), an access-denied page or an empty page makes the site `waiting` with a
    plain instruction; nothing on it is clicked or answered. Captures use Zoer's `browser.capture-url` with
    `settle: true` (zoer `feat/procurement-browser-sources`): the page may finish on its own (bounded 15 s, no input),
    `<time datetime>` is kept and the HTTP status is reported when the browser exposes it.
  - One listing page per site, no notice pages. Layouts are unverified (no page was captured through Zoer yet): a table
    with title and closing columns (municipal-sites `parseTable`), else labelled blocks; anything else is
    `source_layout`, never "0 notices". An aggregator (CivicInfo) leaves `issuedBy` empty unless the notice names a buyer.
  - Output has no top-level `failed`, so a waiting site never turns a Zoer schedule off. Schedules are set in Zoer's
    plugin settings (they need a browser); the dashboard's `schedules.save` cannot attach one.
- 2026-10-04 (coordinator): bids&tenders `closingAt` keeps the portal's printed zone label (`PST` → -08:00, `PDT` →
  -07:00) even if BC's legal offset changes (tz databases disagree about BC after Nov 2026: Node's tz 2026a says
  -08:00, Bun's says -07:00). The label is the portal's own clock, i.e. when it actually stops accepting
  submissions; `closingDate` keeps the printed text. Zone-less local times (municipal-sites) resolve with
  `America/Vancouver` in the runtime's tz data.
- 2026-10-04 (shared services, `feat/shared-services-procurement`, plugin 0.34.0; needs Zoer with S1/S2/S4/S6,
  docs/plugin-shared-services.md §15.1). State keys, record kinds, history rows and the run output contract are unchanged.
  - **Resumable collection (S1).** `procurement.collect` and `procurement.collect.browser` declare
    `resumable: { stepTimeoutMs: 600000 | 300000, maxSteps: 2000 | 200, maxRunHours: 24, retry: { delaysMs: [5000, 30000, 120000],
    maxConsecutive: 6 }, lock: { input: 'sourceId', group: 'collect' }, autoResume: 'after-restart', cleanup: true }`.
    One step = one portal of a connector, one browser site, or one CanadaBuys pass (download + import batches for at
    most 4 minutes). `src/collection-run.ts` holds the step logic; `connector-collection.ts` keeps the per-portal pieces
    (`beginConnectorAttempt`, `claimConnectorSource`, `collectConnectorPortal`, `finishConnectorAttempt`).
    Checkpoint `{ v: 1, action, sourceId, startedAt, sources, index, attemptStartedAt, portalIndex, cbSlices, results }`
    (< 1 KiB for one source, a few KiB for `all`); the real cursors stay in the §4 state and the CanadaBuys `receipt`,
    committed with the records, so a replayed step skips portals already saved in its attempt. A checkpoint this
    version cannot read starts the run over (the state keeps the progress).
  - **Removed:** the 7.5/15-minute soft deadlines, `stopAt`/time shares in `all`, the lease *acquisition and stealing*
    as the concurrency guard (Zoer's lock does it), `browser-collection.ts`, `connectors/robots.ts`, `connectors/pacing.ts`,
    the plugin's robots.txt reads through `browser.capture-url`, and every worker `user-agent` header.
    **Kept for older readers:** `status`, `ownerRunId`, `leaseUntil` (= the step deadline; on a retry, until the retry is due
    plus 10 minutes), `attempt`; `collection_busy` is still raised for one release when a run under another lock key
    (`all` beside a single source) holds a live lease. `browser.robots`/`browser.pacing` are no longer written (readers
    ignore missing fields); `browser.layoutSamples` stays.
  - **Retries.** HTTP 429 (with the host's `retryAfterMs`), 408/5xx, a dropped connection, `crawl_wait` and
    `crawl_rate_limited` return `{ resumable: 'retry', retryAfterMs }` without touching the portal, at most
    `PORTAL_RETRIES = 3` times per portal (below `maxConsecutive` 6, so the plugin, not the host, decides); after that the
    portal is recorded as failed and the run goes on, so one busy site never fails a scheduled run. Notice-page fetches
    end the portal on `crawl_wait`/`crawl_rate_limited` (retried) instead of becoming warnings. A pause or a spent
    budget still ends the step; budgets are per step now (`maxNetworkRequests` 64 ≥ the largest `requestsPerPortal`;
    `maxBrowserPages` 2 = listing + one robots.txt page behind a bot wall). The cleanup step after a cancel marks the
    source `paused` with error `cancelled`; the attempt stays open for the next run.
  - **CanadaBuys.** Without `maxBatches` (per-source schedules, `all`): pass after pass until the file is in; the first
    pass uses the input `mode`, later passes continue the same checksummed file and start over on a new one. With
    `maxBatches` (the Sources page's manual Collect): exactly that many batches in one step, `paused` if unfinished.
  - **Crawl policy (S4, Q1 decided).** `crawlPolicy: { product: 'ZoerProcurement', robots: 'respect-ai', minDelaySeconds: 5,
    maxWaitSeconds: 60, hosts: { chilliwack/whistler: 10 s, www.bcferries.com: 10 s + 0900-1200 UTC,
    canadabuys.canada.ca: { robots: 'off', minDelaySeconds: 0 } } }`; a test keeps the hosts equal to `BROWSER_SITES`
    floors and refuses any other relaxation. Mapping (`connectors/errors.ts#crawlRefusal`): `crawl_robots_disallowed` →
    portal `not-run`, code `robots_disallowed` (shown as "robots.txt disallows collection", not a problem to retry; source
    error code `robots_disallowed` when that is the only problem); `crawl_robots_unreadable` → `failed` `robots_unreadable`,
    or for browser sites `waiting` `browser_check` (the host read robots.txt through the browser and got a check page);
    `crawl_outside_window` → `not-run` `outside_visit_window` (message carries `nextWindowAt`); `crawl_wait` /
    `crawl_rate_limited` after the retries → `failed` `crawl_wait` / `source_rate_limited`. Browser sites disallowed by
    robots.txt are now `not-run` (were `failed`); the UI reads both. The worker keeps host error codes on refused host
    calls (`pause.ts#failure`).
  - **Ambiguity, safest reading:** `bcbid.gov.bc.ca` is not named in Q1 and has no override, so BC Bid captures
    (`scrape.*`, `awards.history`, `listing/detail.capture` excluded: they read the open page) get the policy defaults:
    its robots.txt with AI rules, 5 s between page loads. A full scrape (≤ 3,200 pages) still fits its 6-hour limit but
    is slower; if bcbid.gov.bc.ca's robots.txt disallows the pages for AI crawlers, BC Bid scraping stops with
    `crawl_robots_disallowed` (nothing is collected around it). `scrape.sample` gets one more page (5) for a robots.txt
    read behind a bot wall; `scrape.full`/`awards.history` are at the host's 8,192-page cap with ample slack.
    `scrape.targeted`/`awards.history` stay ordinary actions: §15.1 does not list them (the validator only
    refuses `execution.kind: 'browser-session'`, so they could opt in later). `scrape.full` opted in with 0.48.0
    (`full-scrape.ts`, `full-pass.ts`): 15-minute steps of at most 15 captures, its own `bcbid-full` lock.
  - **Pacing cost.** bids&tenders and municipal sites are paced 5 s per host: a portal with 30 notice pages takes about
    3 minutes, 25 portals roughly an hour (they used to take about 2 minutes). Steps of 10 minutes fit the largest portal.
  - **Presets and schedules (S6).** `presets: { max: 20 }` on `procurement.collect` (10 on the browser action). Each source
    has a preset `{ name: 'Collect <label>', input: { sourceId }, externalRef: 'source:<id>' }` created on first use and
    its own schedule bound by `presetId` (`dashboard/procurement/source-schedules.ts`). "Retry problem portals" saves or
    updates `externalRef: 'retry:<id>'` with `{ sourceId, portals }` and runs it by `presetId`. The 0.33 `{ sourceId: 'all' }`
    schedule still works if turned on in Zoer's settings; Sources offers "Schedule each source …" at the same interval
    and turns the old row off. An upgrade disables every schedule ("Plugin or settings changed"); Sources shows a notice
    with "Turn them on again" for collection and alert schedules and points browser schedules (BC Bid, browser sites)
    to Zoer's plugin settings. Run status comes from `runs.recent` (Collection runs: progress, waiting to retry,
    paused, resume needed; Pause/Resume/Cancel via `run.pause`/`run.resume`/`cancel`); collect buttons start the run and
    return at once.
  - **Archives (S2).** Permission `workspace:filesets` (for `archive.create`). "Download all documents" (a notice's
    documents tab, the Documents page selection, the notices list selection; ≤ 200 notices, ≤ 48 MiB of files, under
    the 50 MiB catalog-file cap) zips each saved file under `<sourceKey>/<name>` plus `opportunities.csv` and
    `opportunities.manifest.json` into a temporary catalog file, downloads it, and deletes the temporary files.
- 2026-10-04 (user decision): `bcbid.gov.bc.ca` is exempt from robots.txt (`robots: "off"`, 2 s between page loads).
  BC Bid's robots.txt is `User-agent: * / Disallow: /`; the user chose to keep scraping BC Bid, the government
  portal they bid through, regardless. Every other crawled host still respects robots.txt with the AI-crawler groups.
- 2026-10-04 (user decision, supersedes the BC Bid-only exemption): robots.txt is opt-in. The plugin's `crawlPolicy`
  default is `robots: "off"` for every host; a host respects robots.txt only when it is listed with
  `robots: "respect"` or `"respect-ai"` (none are listed today). Pacing (`minDelaySeconds`) and the BC Ferries visiting
  window are set in the manifest and still apply. Sources kept link-only for other reasons (sign-in walls, layouts)
  are unchanged.
- 2026-10-04 (user decision): `bcbid.gov.bc.ca` page loads are spaced 10 s apart (was 2 s). BC Bid attachment
  downloads keep Zoer's separate 30 s spacing.
- 2026-11-13 (data gaps round 2, `feat/data-connectors`):
  - **Document links.** Every collector saves `data.attachments: [{ name, url, size?, access? }]` (no `access` = public)
    and `data.attachmentsAccess` (`public` | `login` | `mixed`), helpers in `connectors/attachments.ts`. bids&tenders:
    the notice page's Documents and Addenda grids (`DownloadBidDocument?Id=…&DocumentId=…`, anonymous requests 302 to
    Login → `access: 'login'`). CanadaBuys: `attachment-piecesJointes-eng` (comma-separated URLs; canadabuys.canada.ca
    public, sscp2pspc.ssc-spc.gc.ca `login`). Municipal sites: notice-page document links (bid-platform links such as
    Bonfire are `login`; share buttons and other off-site pages are dropped). Browser sites: a title that links to a file.
    Merging: a non-empty fresh list replaces the saved one (fields saved on the same URL are kept); an empty list keeps it.
  - **Placeholder closing dates.** A closing date after 2035 (CanadaBuys 2074/2100 supply arrangements) is saved as
    `closingDate: null`, `closingDateRaw: <source text>`, `closingDatePlaceholder: true`, no `closingAt`.
  - **Stale instants.** A connector record that states a `closingDate` without `closingAt` drops a saved `closingAt`.
    bids&tenders prints `(YST)` since November 2026 (BC on UTC−07 all year) → `-07:00`.
  - **CanadaBuys identity.** One record per reference number: a later amendment updates the reference's earliest saved
    record (lowest amendment under `canadabuys:tender:<ref>:<amendment>`, else its own key) and is listed in
    `amendmentHistory: [{ amendmentNumber, amendmentDate?, closingDate?, publishedAt?, seenAt, sourceFileSha256? }]`;
    `amendmentNumber`, `amendments` (number, like BC Bid's count), `amendmentDate`, `publishedAt` are set. Superseded
    rows are left for the catalog clean-up (QUALITY). `maxBatches` now caps each CanadaBuys pass; a manual Collect
    continues until the file is in. DNS/connection errors (also message-only `getaddrinfo EAI_AGAIN`) are temporary:
    the download is retried twice in the step (2 s, 8 s), then the step is retried by Zoer.
  - **Portals.** bids&tenders adds portcoquitlam, newwestcity, sd43, tol, fraserhealth, interiorhealth, northernhealth,
    bctransit. RDN moved to www.rdn.ca (`list` layout, notice keys now the path slug), Dawson Creek to
    `/business-development/bidding-opportunities/`. Posted dates: list labels "Post Date", notice-page "Posted Date"
    and GovStack's `gs-news-details-date`. State entries of portals no longer in a connector move to `retiredPortals`.
- 2026-11-18 (municipal attachment links). Surrey's email-protection links are excluded from attachments.
  Comox file media pages are read through the existing crawl-policy-aware network service, up to 25 distinct
  pages per portal pass. A media page with a unique same-origin file in its file article contributes the
  file URL. Unresolved pages retain their source links and produce a warning. The maximum is 56 requests
  for the portal, within the action's existing 64-request limit.
- 2026-11-28 (award collectors, `feat/awards-collectors`, plugin 0.46.0): §6. New action `awards.collect`; no new network
  host and no change to `crawlPolicy`, `procurement.collect` or the allowlist. `searchUrl` takes an optional sort order and
  `noticeStoreRows` (was `noticeFileRows`) is exported for the `Awarded` store.
- 2026-11-28 (regional districts, `feat/regional-districts`, plugin 0.47.0): municipal-sites gains RDCK (`www.rdck.ca`), RDBN
  (`www.rdbn.bc.ca`) and TNRD (`www.tnrd.ca`), 15 sites; allowlist 54 → 57 of 64. Each host is in `crawlPolicy.hosts` with
  `robots: "respect-ai"` (robots.txt checked 2026-11-28: RDCK `Disallow:` empty, RDBN disallows only `/application/*` and
  `/ccm/system/captcha/picture`, TNRD serves an empty file), so the opt-in robots.txt check applies to them; pacing is the 5 s default.
  - New `SitePortal.layout` values, all read from the listing alone (`details: false`, one request per site; the record carries
    the listing's notice as `row.inline`, so no `noticePageRetrievedAt`): `info-cards` (RDCK: status badge, `Type: Title – Closes
    <time> (<zone>), <date>`, documents, contact block; keyed by `PRJ…` number, else title), `deadline-table` (RDBN: every
    Opportunities/Deadlines/Awarded table on the page, the current year and earlier years; keyed by the `RDBN-…-YY-NN` document name,
    else title), `posts` (TNRD: the Open section's full posts only; the Closed section has titles alone and is not read; keyed by the
    post path).
  - Times: RDBN "4:00 pm (local time)" → instant in `America/Vancouver` (runtime tz data; BC is UTC−07 all year under the 2026
    rules); its 2025 "PST" labels on October dates disagree and stay dates. TNRD prints no zone → `closingAt` is the date only; its
    notices of intent state "4:00 p.m. Pacific Time on <date>" → instant. RDCK prints "(MST)" in winter and "(PDT)" in summer for BC
    time; `ownZoneLabels: true` lets a label also count when it states the buyer's own zone's offset (`readMoment(..., ownLabels)`),
    since Alberta's MST region is UTC−06 from November 2026. Other sites keep the stricter rule.
  - Records add `addendaCount` (document names containing "addend") and, where the site links BC Bid, `bcBidProcessId` and `bcBidUrl`
    (normalised to `https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/<id>`, shown as "Also on BC Bid").
  - BC Bid copies: `catalog.normalize` marks a municipal-sites/bids&tenders/browser-sites record `duplicateOf` the saved BC Bid
    record whose `processId` equals its `bcBidProcessId` (score 1) before trying the title/buyer/closing-day match, so TNRD copies
    are linked even when TNRD's title or date differs from BC Bid's. Both records are kept; totals and all-source lists count one.
  - `awards.collect` gains source `municipal-sites` (§6). No change to `procurement.collect`'s inputs or request budget.
