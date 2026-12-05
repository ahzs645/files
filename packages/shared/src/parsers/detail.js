import * as cheerio from "cheerio";
import { dedupeStrings, extractProcessId, normalizeWhitespace, parseDateToIso, toAbsoluteUrl } from "./utils";
const REMOVABLE_TEXT_SELECTORS = [
    "script",
    "style",
    "select",
    "noscript",
    "[type='hidden']",
    ".iv-menu-container",
    ".menu",
    ".dropdown.icon",
    ".dropdown-clear",
    ".sr-only",
    ".tooltip-field",
    ".hidden",
    "[hidden]",
    "[aria-hidden='true']",
    "button"
].join(", ");
const FIELD_SELECTORS = ".iv-form-row, .iv-field-row, [data-iv-role='field'], .field.readonly";
/**
 * Extract clean visible text from a Cheerio element, stripping out script tags,
 * style tags, select/option dropdowns, hidden inputs, and grid-view JS noise
 * that BC Bid embeds inline in detail pages.
 */
function cleanText($, el) {
    const clone = el.clone();
    clone.find(REMOVABLE_TEXT_SELECTORS).remove();
    clone.find("[style]").filter((_, node) => hasHiddenStyle($(node))).remove();
    // Preserve word boundaries between rich-text paragraphs and line breaks.
    clone.find("br").replaceWith(" ");
    clone.find("p, div, li").append(" ");
    return normalizeWhitespace(clone.text());
}
/**
 * Returns true when a value looks like scraped noise rather than a real field value.
 * Typical noise: long runs of dropdown options, JS grid init code, or repeated timestamps.
 */
function isNoiseValue(value) {
    // Contains JS grid initialization patterns
    if (/__ivCtrl\[/.test(value))
        return true;
    // Contains long runs of AM/PM time options from time-picker dropdowns
    if (/(\d{1,2}:\d{2}:\d{2}\s*(AM|PM)\s*){4,}/i.test(value))
        return true;
    // Published scopes and submission instructions can be much longer than 2,000
    // characters. Length alone is not evidence of dropdown or script noise.
    // Contains "Delete the value." or "Delete all values." UI control text
    if (/Delete (the|all) value/i.test(value))
        return true;
    // Contains "See All" UI button text mixed in
    if (/See All(Delete|See all)/i.test(value))
        return true;
    return false;
}
function isBoilerplateDescription(value) {
    return /log in|register with bc bid|prepare a submission/i.test(value);
}
function hasHiddenStyle(el) {
    return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.attr("style") ?? "");
}
function isHiddenContext($, el) {
    if (!el.length) {
        return true;
    }
    if (el.is(".hidden, [hidden], [aria-hidden='true']") || hasHiddenStyle(el)) {
        return true;
    }
    return el
        .parents()
        .toArray()
        .some((ancestor) => {
        const parent = $(ancestor);
        return parent.is(".hidden, [hidden], [aria-hidden='true']") || hasHiddenStyle(parent);
    });
}
function getTableHeaders($, table) {
    return table
        .find("thead th, thead td, tr:first-child th")
        .map((_, header) => normalizeWhitespace($(header).text()))
        .get()
        .filter(Boolean);
}
function getTableRows(table) {
    const bodyRows = table.find("tbody tr");
    return bodyRows.length > 0 ? bodyRows : table.find("tr").slice(1);
}
function isAddendaTable(headers) {
    const firstHeader = headers[0] ?? "";
    const secondHeader = headers[1] ?? "";
    return /^(addend(?:a|um)?|amendments?)$/i.test(firstHeader) && /\bdate\b/i.test(secondHeader);
}
function isAmendmentHistoryTable(headers) {
    const firstHeader = headers[0] ?? "";
    const secondHeader = headers[1] ?? "";
    const thirdHeader = headers[2] ?? "";
    return /^(#|amendment\s*#?)$/i.test(firstHeader) && /\bamendment reason\b/i.test(secondHeader) && /\bdate\b/i.test(thirdHeader);
}
function attachmentSize(value) {
    const match = /^(?:file size\s*:?\s*)?(\d+(?:,\d{3})*(?:\.\d+)?)\s*(bytes?|[kmgt]i?b)$/i.exec(value);
    if (!match)
        return undefined;
    const unit = match[2].toLowerCase();
    const exponent = Math.max(0, "kmgt".indexOf(unit[0]) + 1);
    const bytes = Math.round(Number(match[1].replaceAll(",", "")) * (unit.includes("i") ? 1024 : 1000) ** exponent);
    return Number.isSafeInteger(bytes) ? bytes : undefined;
}
function isAttachmentMetadata(value) {
    if (!value || attachmentSize(value) !== undefined) {
        return true;
    }
    if (/^\d+$/.test(value)) {
        return true;
    }
    if (/^(yes|no|true|false)$/i.test(value)) {
        return true;
    }
    if (/^\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2}:\d{2}\s*(AM|PM)?)?$/i.test(value)) {
        return true;
    }
    if (/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},\s+\d{4}$/i.test(value)) {
        return true;
    }
    return false;
}
function fileNameFromUrl(url) {
    try {
        const parsed = new URL(url);
        const tail = parsed.pathname.split("/").at(-1);
        return tail ? decodeURIComponent(tail) : null;
    }
    catch {
        const tail = url.split("?")[0]?.split("/").at(-1);
        return tail ? decodeURIComponent(tail) : null;
    }
}
function extractFieldLabel($, el) {
    // Layout wrappers can also carry data-iv-role="field". A child's first label
    // belongs to that child; using it for the wrapper combines neighbouring values
    // and then the first-wins merge hides the correctly scoped field below it.
    const owned = (selector) => el.find(selector).filter((_, node) => $(node).closest(FIELD_SELECTORS)[0] === el[0]);
    const fieldLabels = owned(".label-field");
    const label = (fieldLabels.length ? fieldLabels.first() : owned("label").first()).clone();
    label.find(".tooltip-field, .sr-only").remove();
    return normalizeWhitespace(label.text().replace(/[:*]$/, "")) ||
        normalizeWhitespace(owned("[aria-label]").first().attr("aria-label") ?? "");
}
function extractFieldValue($, field) {
    const scopes = [
        field.find("[data-iv-role='controlWrapper']").first(),
        field.find(".control-wrapper").first(),
        field
    ].filter((scope) => scope.length > 0);
    for (const scope of scopes) {
        // CKEditor renders the same HTML as the hidden textarea. Read it once,
        // as text, instead of combining serialized markup with the rendered copy.
        const editor = scope.find(".cke_textarea_inline").filter((_, node) => !isHiddenContext($, $(node)));
        if (editor.length) {
            const value = cleanText($, editor);
            if (value && !isNoiseValue(value))
                return value;
        }
        const inputValues = scope
            .find("input, textarea")
            .map((_, element) => {
            const input = $(element);
            const type = (input.attr("type") ?? "").toLowerCase();
            if (type === "hidden" || type === "checkbox" || type === "radio" || isHiddenContext($, input)) {
                return "";
            }
            const value = input.val()?.toString() ?? input.attr("value") ?? input.text();
            return normalizeWhitespace(value);
        })
            .get()
            .filter((value) => value && !isNoiseValue(value));
        const clone = scope.clone();
        clone.find(".label-field, label, h1, h2, h3, h4, h5, h6, .default").remove();
        clone.find("input, textarea").remove();
        const textValue = cleanText($, clone);
        const value = normalizeWhitespace(dedupeStrings([...inputValues, textValue]).join(" "));
        if (value && !isNoiseValue(value)) {
            return value;
        }
    }
    return "";
}
function readFieldRows($) {
    const fields = new Map();
    let previousLabel = "";
    $(FIELD_SELECTORS).each((_, element) => {
        const el = $(element);
        if (isHiddenContext($, el)) {
            return;
        }
        let label = extractFieldLabel($, el);
        const value = extractFieldValue($, el);
        // The host removes hidden textarea controls, including their aria-label.
        // BC Bid places this visible, unlabelled rich-text continuation immediately
        // after the Delivery of Submissions field (with hidden alternatives between).
        const submissionContinuation = el.is(".no-label.iv-html-type, .iv-no-label.iv-html-type")
            && /^(Delivery of Submissions|Additional Delivery Method Details)$/i.test(previousLabel)
            && (!label || label === "Additional Delivery Method Details");
        if (submissionContinuation)
            label = "Delivery of Submissions";
        if (label)
            previousLabel = label;
        if (!label || !value || value === label) {
            return;
        }
        if (isNoiseValue(value)) {
            return;
        }
        if (submissionContinuation && fields.has(label)) {
            const previous = fields.get(label);
            if (!previous.includes(value))
                fields.set(label, [previous, value].join("\n\n"));
        }
        else if (!fields.has(label)) {
            fields.set(label, value);
        }
    });
    return [...fields.entries()].map(([label, value]) => ({ label, value }));
}
function readGridFields($) {
    const fields = new Map();
    $("table").each((_, element) => {
        const table = $(element);
        if (isHiddenContext($, table) || table.find("table").length > 0) {
            return;
        }
        const headers = getTableHeaders($, table);
        if (headers.length === 0 || isAddendaTable(headers) || isAmendmentHistoryTable(headers) || table.find("a[href*='download_public']").length > 0) {
            return;
        }
        const rows = getTableRows(table);
        if (rows.length === 0) {
            return;
        }
        if (headers.length === 1) {
            const label = headers[0] ?? "";
            const values = dedupeStrings(rows
                .map((__, row) => cleanText($, $(row).find("td").first()))
                .get()
                .filter((value) => value && value !== label && !isNoiseValue(value)));
            if (label && values.length > 0 && !fields.has(label)) {
                fields.set(label, values.join(", "));
            }
            return;
        }
        if (rows.length !== 1) {
            return;
        }
        const cells = rows.first().find("td");
        headers.slice(0, cells.length).forEach((label, index) => {
            const value = cleanText($, cells.eq(index));
            if (!label || !value || value === label || isNoiseValue(value) || fields.has(label)) {
                return;
            }
            fields.set(label, value);
        });
    });
    return [...fields.entries()].map(([label, value]) => ({ label, value }));
}
function readAddenda($, baseUrl) {
    const addenda = [];
    const seen = new Set();
    $("table").each((_, element) => {
        const table = $(element);
        const headers = getTableHeaders($, table);
        // BC Bid wraps the amendment history in layout tables; their headers and cells include the
        // nested table's text, which used to come back as one garbled addendum with a bogus date.
        if (table.find("table").length > 0 || (!isAddendaTable(headers) && !isAmendmentHistoryTable(headers))) {
            return;
        }
        getTableRows(table)
            .each((__, row) => {
            const cells = $(row).find("td");
            if (cells.length < 1) {
                return;
            }
            let title = "";
            let date = null;
            let link = null;
            if (isAmendmentHistoryTable(headers)) {
                const amendmentNumber = normalizeWhitespace($(cells[0]).text());
                const reason = normalizeWhitespace($(cells[1]).text());
                title = reason || (amendmentNumber ? `Amendment ${amendmentNumber}` : "");
                if (amendmentNumber && reason) {
                    title = `Amendment ${amendmentNumber}: ${reason}`;
                }
                date = parseDateToIso(normalizeWhitespace($(cells[2]).text())) ?? null;
                link = toAbsoluteUrl(baseUrl, $(row).find("a[href*='download_public']").first().attr("href"));
            }
            else {
                title = normalizeWhitespace($(cells[0]).text());
                date = parseDateToIso(normalizeWhitespace($(cells[1]).text())) ?? null;
                link = toAbsoluteUrl(baseUrl, $(cells[0]).find("a[href]").attr("href"));
            }
            if (!title || /title/i.test(title)) {
                return;
            }
            const key = `${title}::${date ?? ""}::${link ?? ""}`;
            if (seen.has(key)) {
                return;
            }
            seen.add(key);
            addenda.push({
                title,
                date,
                link
            });
        });
    });
    return addenda;
}
/** Grids nest inside layout tables; only the innermost table holds one row per record. */
function innermostTables($, matches) {
    return $("table")
        .toArray()
        .map((element) => $(element))
        .filter((table) => table.find("table").length === 0 && matches(getTableHeaders($, table)));
}
/**
 * Multi-use lists and newer notices post addenda as Q&A messages: title, message,
 * attached files and a "Created On" date. Their files stay in the attachment list.
 */
function readMessageAddenda($, baseUrl) {
    const addenda = [];
    const seen = new Set();
    for (const table of innermostTables($, (headers) => headers.includes("Message") && headers.some((header) => /^created on\b/i.test(header)))) {
        // Column positions come from every header cell, including the blank title and file columns.
        const headers = table.find("thead tr").first().find("th, td").map((_, header) => normalizeWhitespace($(header).text())).get();
        const messageIndex = headers.indexOf("Message");
        const dateIndex = headers.findIndex((header) => /^created on\b/i.test(header));
        getTableRows(table).each((_, row) => {
            const cells = $(row).find("td");
            const title = normalizeWhitespace($(cells[Math.max(0, messageIndex - 1)]).text());
            if (!title) {
                return;
            }
            // Long messages show a truncated preview; the screen-reader copy holds the full text.
            const messageCell = $(cells[messageIndex]);
            const full = messageCell.find(".sr-only").first();
            const message = normalizeWhitespace(full.length ? full.text() : messageCell.text());
            const date = parseDateToIso(normalizeWhitespace($(cells[dateIndex]).text())) ?? null;
            const link = toAbsoluteUrl(baseUrl, $(row).find("a[href*='download_public']").first().attr("href"));
            const key = `${title}::${date ?? ""}`;
            if (seen.has(key)) {
                return;
            }
            seen.add(key);
            addenda.push({ title, date, link, ...(message && message !== title ? { message } : {}) });
        });
    }
    return addenda;
}
/** Multi-use lists publish the suppliers who qualified, unless the owner marks the list confidential. */
function readQualifiedSuppliers($) {
    const suppliers = [];
    for (const table of innermostTables($, (headers) => headers[0] === "Supplier Legal Name")) {
        getTableRows(table).each((_, row) => {
            const [legal, trading] = $(row).find("td").map((__, cell) => normalizeWhitespace($(cell).text())).get();
            if (legal) {
                suppliers.push(trading && trading.toLowerCase() !== legal.toLowerCase() ? `${legal} (${trading})` : legal);
            }
        });
    }
    const unique = dedupeStrings(suppliers);
    return unique.length ? [{ label: "Qualified Suppliers", value: unique.join("\n") }] : [];
}
function deriveAttachmentName($, anchor, url) {
    const anchorText = normalizeWhitespace(anchor.text());
    const row = anchor.closest("tr");
    if (row.length > 0) {
        const rowCandidates = dedupeStrings(row
            .find("td")
            .map((_, cell) => {
            const clone = $(cell).clone();
            clone.find("a[href], .default").remove();
            return cleanText($, clone);
        })
            .get()
            .filter((value) => value && !isAttachmentMetadata(value)));
        const rowTitle = rowCandidates.find((value) => value !== anchorText) ?? rowCandidates[0] ?? "";
        if (rowTitle && anchorText && rowTitle !== anchorText && !rowTitle.includes(anchorText) && !anchorText.includes(rowTitle)) {
            return `${rowTitle} - ${anchorText}`;
        }
        if (rowTitle) {
            return rowTitle;
        }
    }
    return anchorText || fileNameFromUrl(url) || "Attachment";
}
function readAttachments($, baseUrl, excludedUrls) {
    const attachments = new Map();
    $("a[href*='download_public']").each((_, element) => {
        const anchor = $(element);
        if (isHiddenContext($, anchor)) {
            return;
        }
        const url = toAbsoluteUrl(baseUrl, anchor.attr("href"));
        if (!url || excludedUrls.has(url)) {
            return;
        }
        if (!attachments.has(url)) {
            const row = anchor.closest("tr");
            const size = row.find("a[href*='download_public']").length === 1
                ? row.children("td").toArray().map(cell => attachmentSize(normalizeWhitespace($(cell).text()))).find(n => n !== undefined)
                : undefined;
            attachments.set(url, {
                ...(size !== undefined ? { size } : {}),
                url,
                name: deriveAttachmentName($, anchor, url)
            });
        }
    });
    return [...attachments.values()];
}
function mergeFields(...collections) {
    const fields = new Map();
    for (const collection of collections) {
        for (const field of collection) {
            if (!fields.has(field.label)) {
                fields.set(field.label, field.value);
            }
        }
    }
    return [...fields.entries()].map(([label, value]) => ({ label, value }));
}
export function parseDetailPage(html, baseUrl, pageUrl) {
    const $ = cheerio.load(html);
    const detailFields = mergeFields(readFieldRows($), readGridFields($), readQualifiedSuppliers($))
        // An email field without an address picked up neighbouring form text.
        .filter((field) => !/^e-?mail( address)?$/i.test(field.label) || field.value.includes("@"));
    const classicAddenda = readAddenda($, baseUrl);
    const attachments = readAttachments($, baseUrl, new Set(classicAddenda.flatMap((addendum) => (addendum.link ? [addendum.link] : []))));
    const addenda = [...classicAddenda, ...readMessageAddenda($, baseUrl)];
    let descriptionText = detailFields.find((field) => /^summary details$/i.test(field.label))?.value ?? "";
    const specificDescriptionEl = $("[data-testid='description'], [class*='description'], [id*='description']").first();
    if (!descriptionText && specificDescriptionEl.length > 0) {
        descriptionText = cleanText($, specificDescriptionEl);
    }
    if (!descriptionText || isNoiseValue(descriptionText) || isBoilerplateDescription(descriptionText)) {
        descriptionText =
            detailFields.find((field) => /summary details/i.test(field.label))?.value ||
                detailFields.find((field) => /^(opportunity )?description$/i.test(field.label))?.value ||
                "";
    }
    if (!descriptionText || isNoiseValue(descriptionText) || isBoilerplateDescription(descriptionText)) {
        const genericDescriptionEl = $(".iv-rich-text, .iv-html").first();
        descriptionText = genericDescriptionEl.length ? cleanText($, genericDescriptionEl) : "";
    }
    const processId = extractProcessId(pageUrl) ||
        extractProcessId($("a[href*='process_manage_extranet']")
            .map((_, element) => $(element).attr("href") ?? "")
            .get()
            .join(" "));
    const mainCommodities = [], otherCommodities = [];
    let commodityTablesCaptured = false;
    $('table').each((_, element) => {
        const table = $(element);
        if (isHiddenContext($, table))
            return;
        const header = getTableHeaders($, table)[0] || '';
        if (!/^(Main Commodity|Other Commodities)$/i.test(header))
            return;
        if (/^Main Commodity$/i.test(header))
            commodityTablesCaptured = true;
        getTableRows(table).each((_, row) => {
            const cell = $(row).children('td').first();
            if (!cell.length || isHiddenContext($, cell))
                return;
            const name = cleanText($, cell);
            if (!name || /^no (?:records|results|data)(?: found| available| to display)?[.!]?$/i.test(name))
                return;
            (/^Main Commodity$/i.test(header) ? mainCommodities : otherCommodities).push(name);
        });
    });
    const main = dedupeStrings(mainCommodities);
    return {
        processId,
        detailUrl: pageUrl,
        descriptionText,
        detailFields,
        addenda,
        attachments,
        ...(commodityTablesCaptured ? { commodityTablesCaptured: true, mainCommodity: main.length === 1 ? main[0] : null, commodities: dedupeStrings([...main, ...otherCommodities]) } : {}),
        sourceCapturedAt: new Date().toISOString()
    };
}
